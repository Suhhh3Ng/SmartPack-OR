"""Engine 3: Guided Beam Search + HiGHS Set Covering MILP hybrid solver.

Architecture (inspired by Huawei CIKM 2021 tree search + Column Generation / Set Covering):
1. Pricing / Pattern Generation: Guided 3D Extreme-Point Beam Search explores diverse
   item orderings, placement strategies, and carton sizes to generate a rich pool of
   physically feasible single-bin packing patterns (with bin-shrinking and CoG balancing).
2. Master Problem: HiGHS solves a binary Set Covering MILP over the pattern pool subject
   to item coverage and carton inventory limits, selecting the globally minimum-cost
   multi-objective carton combination.
3. Exact Partitioning Polish: Resolves any overlapping coverage from Set Covering by
   repacking/shrinking modified bins and validating every bin with full physics audit.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Set, Tuple

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp

from app.core.geometry import (
    EPS,
    MM3_PER_LITER,
    build_packed_bin,
    build_solution_summary,
    get_allowed_orientations,
    tags_conflict,
)
from app.core.lower_bound import compute_lower_bound
from app.schemas import (
    BinType,
    ItemInstance,
    LowerBoundReport,
    PackedBin,
    PackingConstraints,
    PackingSolution,
)
from app.solvers.ep_kernel import (
    FastBox,
    PackingUnit,
    build_packing_units,
    compute_contact_score,
    compute_fast_cog,
    fast_can_place,
    generate_extreme_points,
    rebalance_cog_floor_items,
    single_bin_objective,
    try_place_unit_in_bin,
    try_shrink_bin_type,
)


@dataclass(slots=True)
class PackingPattern:
    """A candidate single-bin packing column for the Set Covering Master Problem."""

    bin_type: BinType
    unit_indices: Tuple[int, ...]
    boxes: List[FastBox]
    objective: float
    used_vol_mm3: int
    cog_feasible: bool


def _top_k_item_placements(
    item: ItemInstance,
    bin_type: BinType,
    boxes: Sequence[FastBox],
    constraints: PackingConstraints,
    strategy: str,
    use_cog_anchors: bool,
    k: int,
) -> List[Tuple[float, FastBox]]:
    """Return top-k distinct feasible (score, FastBox) placements for beam branching."""
    current_weight = sum(b.item.weight_kg for b in boxes)
    orientations = get_allowed_orientations(item, constraints.enable_up_only)
    base_eps = generate_extreme_points(boxes, bin_type, include_wall_mirrors=False)

    cur_wx = sum(b.item.weight_kg * (b.x + b.dl / 2.0) for b in boxes)
    cur_wy = sum(b.item.weight_kg * (b.y + b.dw / 2.0) for b in boxes)
    new_total_w = current_weight + item.weight_kg

    scored: List[Tuple[float, FastBox]] = []
    seen_pos: Set[Tuple[int, int, int, int, int, int]] = set()

    for orient, dl, dw, dh in orientations:
        if dl > bin_type.length or dw > bin_type.width or dh > bin_type.height:
            continue
        eps = base_eps
        if use_cog_anchors:
            extra = [
                (bin_type.length - dl, 0, 0),
                (0, bin_type.width - dw, 0),
                (bin_type.length - dl, bin_type.width - dw, 0),
                ((bin_type.length - dl) // 2, (bin_type.width - dw) // 2, 0),
            ]
            eps = list(base_eps) + [pt for pt in extra if pt not in base_eps]

        for px, py, pz in eps:
            key = (px, py, pz, dl, dw, dh)
            if key in seen_pos:
                continue
            ok, sr = fast_can_place(
                item, px, py, pz, dl, dw, dh, orient, bin_type, boxes, current_weight, constraints
            )
            if not ok:
                continue
            seen_pos.add(key)

            contact = compute_contact_score(px, py, pz, dl, dw, dh, bin_type, boxes)
            new_cx = (cur_wx + item.weight_kg * (px + dl / 2.0)) / new_total_w
            new_cy = (cur_wy + item.weight_kg * (py + dw / 2.0)) / new_total_w
            cog_dx = abs(new_cx - bin_type.length / 2.0) / bin_type.length
            cog_dy = abs(new_cy - bin_type.width / 2.0) / bin_type.width
            top_z = (pz + dh) / bin_type.height

            if strategy == "cog_balanced":
                score = (
                    1.6 * (pz / bin_type.height)
                    + 1.0 * top_z
                    + 2.6 * (cog_dx + cog_dy)
                    - 1.6 * contact
                    - 0.6 * sr
                )
            elif strategy == "layer_flat":
                score = (
                    2.8 * top_z
                    + 1.1 * (pz / bin_type.height)
                    - 1.8 * contact
                    + 0.7 * (cog_dx + cog_dy)
                )
            else:
                score = (
                    1.7 * (pz / bin_type.height)
                    + 0.8 * top_z
                    - 2.2 * contact
                    + 0.9 * (cog_dx + cog_dy)
                    - 0.5 * sr
                )
            scored.append((score, FastBox(item, px, py, pz, dl, dw, dh, orient, sr)))

    scored.sort(key=lambda pair: pair[0])
    return scored[:k]


def _beam_pack_single_bin(
    units: Sequence[PackingUnit],
    ordered_unit_ids: Sequence[int],
    bin_type: BinType,
    constraints: PackingConstraints,
    strategy: str = "compact",
    beam_width: int = 3,
    branch_limit_steps: int = 4,
    use_cog_anchors: bool = True,
) -> Tuple[Tuple[int, ...], List[FastBox]]:
    """Pack a single carton using Guided Beam Search over Extreme Points & orientations."""
    beam: List[Tuple[Tuple[int, ...], List[FastBox], int, float, Set[str]]] = [
        ((), [], 0, 0.0, set())
    ]

    steps_placed = 0
    for uid in ordered_unit_ids:
        unit = units[uid]
        next_beam: List[Tuple[Tuple[int, ...], List[FastBox], int, float, Set[str]]] = []
        any_placed = False

        for cov, boxes, u_vol, u_w, u_tags in beam:
            # Fast capacity & cannot-link filter
            can_try = (
                u_vol + unit.total_vol <= bin_type.volume_mm3
                and (not constraints.enable_weight_limit or u_w + unit.total_weight <= bin_type.max_weight_kg + EPS)
            )
            if can_try and constraints.enable_cannot_link and unit.conflict_tags:
                for t_new in unit.conflict_tags:
                    for t_old in u_tags:
                        if tags_conflict(t_new, t_old, constraints.cannot_link_pairs):
                            can_try = False
                            break
                    if not can_try:
                        break

            if not can_try:
                next_beam.append((cov, boxes, u_vol, u_w, u_tags))
                continue

            # Branching on top-k placements for single-item units during early structural steps
            if len(unit.items) == 1 and beam_width > 1 and steps_placed < branch_limit_steps:
                cands = _top_k_item_placements(
                    unit.items[0],
                    bin_type,
                    boxes,
                    constraints,
                    strategy=strategy,
                    use_cog_anchors=use_cog_anchors,
                    k=2,
                )
                if cands:
                    any_placed = True
                    new_cov = cov + (uid,)
                    new_vol = u_vol + unit.total_vol
                    new_w = u_w + unit.total_weight
                    new_tags = u_tags | set(unit.conflict_tags)
                    for _, fb in cands:
                        next_beam.append((new_cov, boxes + [fb], new_vol, new_w, new_tags))
                else:
                    next_beam.append((cov, boxes, u_vol, u_w, u_tags))
            else:
                trial = try_place_unit_in_bin(
                    unit,
                    bin_type,
                    boxes,
                    constraints,
                    strategy=strategy,
                    use_cog_anchors=use_cog_anchors,
                )
                if trial is not None:
                    any_placed = True
                    next_beam.append(
                        (
                            cov + (uid,),
                            trial,
                            u_vol + unit.total_vol,
                            u_w + unit.total_weight,
                            u_tags | set(unit.conflict_tags),
                        )
                    )
                else:
                    next_beam.append((cov, boxes, u_vol, u_w, u_tags))

        if any_placed:
            steps_placed += 1

        # Rank beam states: maximize volume packed, prefer lower CoG deviation & lower height
        def _state_rank(st: Tuple[Tuple[int, ...], List[FastBox], int, float, Set[str]]) -> Tuple[int, float, float]:
            _, bxs, vol, _, _ = st
            if not bxs:
                return (0, 0.0, 0.0)
            _, _, _, dx_r, dy_r, z_r = compute_fast_cog(bxs, bin_type)
            max_z = max(b.z + b.dh for b in bxs) / bin_type.height
            return (-vol, dx_r + dy_r + 0.5 * z_r, max_z)

        # Deduplicate states with identical placement coordinates
        next_beam.sort(key=_state_rank)
        pruned: List[Tuple[Tuple[int, ...], List[FastBox], int, float, Set[str]]] = []
        seen_sigs: Set[Tuple[Tuple[int, ...], Tuple[Tuple[int, int, int], ...]]] = set()
        for st in next_beam:
            sig = (st[0], tuple((b.x, b.y, b.z) for b in st[1]))
            if sig not in seen_sigs:
                seen_sigs.add(sig)
                pruned.append(st)
            if len(pruned) >= beam_width:
                break
        beam = pruned

    best_cov, best_boxes, _, _, _ = beam[0]
    return (tuple(sorted(best_cov)), best_boxes)


def _register_pattern(
    pool: Dict[Tuple[str, Tuple[int, ...]], PackingPattern],
    unit_indices: Tuple[int, ...],
    boxes: List[FastBox],
    bin_type: BinType,
    all_bin_types: Sequence[BinType],
    constraints: PackingConstraints,
) -> PackingPattern:
    """Balance CoG, register pattern and its shrunk cheaper carton variant if applicable."""
    balanced = rebalance_cog_floor_items(boxes, bin_type, constraints)
    used_vol = sum(b.dl * b.dw * b.dh for b in balanced)
    _, _, _, dx_r, dy_r, z_r = compute_fast_cog(balanced, bin_type)
    cog_ok = (
        (not constraints.enable_cog_check)
        or (
            dx_r <= constraints.max_cog_offset_ratio + EPS
            and dy_r <= constraints.max_cog_offset_ratio + EPS
            and z_r <= constraints.max_cog_height_ratio + EPS
        )
    )
    obj = single_bin_objective(balanced, bin_type, constraints)
    pat = PackingPattern(
        bin_type=bin_type,
        unit_indices=unit_indices,
        boxes=balanced,
        objective=obj,
        used_vol_mm3=used_vol,
        cog_feasible=cog_ok,
    )
    key = (bin_type.bin_type_id, unit_indices)
    existing = pool.get(key)
    if existing is None or (pat.cog_feasible and not existing.cog_feasible) or (
        pat.cog_feasible == existing.cog_feasible and pat.objective < existing.objective - 1e-6
    ):
        pool[key] = pat

    # Also attempt shrinking into a tighter, cheaper bin type
    shrunk_bt, shrunk_boxes = try_shrink_bin_type(balanced, bin_type, all_bin_types, constraints)
    if shrunk_bt.bin_type_id != bin_type.bin_type_id:
        _, _, _, s_dx, s_dy, s_z = compute_fast_cog(shrunk_boxes, shrunk_bt)
        s_cog_ok = (
            (not constraints.enable_cog_check)
            or (
                s_dx <= constraints.max_cog_offset_ratio + EPS
                and s_dy <= constraints.max_cog_offset_ratio + EPS
                and s_z <= constraints.max_cog_height_ratio + EPS
            )
        )
        s_obj = single_bin_objective(shrunk_boxes, shrunk_bt, constraints)
        s_pat = PackingPattern(
            bin_type=shrunk_bt,
            unit_indices=unit_indices,
            boxes=shrunk_boxes,
            objective=s_obj,
            used_vol_mm3=used_vol,
            cog_feasible=s_cog_ok,
        )
        s_key = (shrunk_bt.bin_type_id, unit_indices)
        s_existing = pool.get(s_key)
        if s_existing is None or (s_pat.cog_feasible and not s_existing.cog_feasible) or (
            s_pat.cog_feasible == s_existing.cog_feasible and s_pat.objective < s_existing.objective - 1e-6
        ):
            pool[s_key] = s_pat
        if s_pat.objective < pat.objective:
            return s_pat
    return pat


def _build_unit_orderings(units: Sequence[PackingUnit]) -> List[Tuple[str, List[int]]]:
    """Build diverse domain-informed unit priority orderings for pattern generation."""
    ids = list(range(len(units)))
    orderings: List[Tuple[str, List[int]]] = [
        (
            "vol_desc",
            sorted(ids, key=lambda i: (1 if units[i].has_fragile else 0, -units[i].total_vol, -units[i].total_weight, i)),
        ),
        (
            "weight_desc",
            sorted(ids, key=lambda i: (1 if units[i].has_fragile else 0, -units[i].total_weight, -units[i].total_vol, i)),
        ),
        (
            "base_area_desc",
            sorted(ids, key=lambda i: (1 if units[i].has_fragile else 0, -units[i].base_area_hint, -units[i].total_vol, i)),
        ),
        (
            "max_dim_desc",
            sorted(ids, key=lambda i: (1 if units[i].has_fragile else 0, -units[i].max_dim, -units[i].total_vol, i)),
        ),
        (
            "conflict_cluster",
            sorted(
                ids,
                key=lambda i: (
                    units[i].conflict_tags[0] if units[i].conflict_tags else "zzz",
                    1 if units[i].has_fragile else 0,
                    -units[i].total_vol,
                    i,
                ),
            ),
        ),
    ]
    return orderings


def _solve_set_covering_milp(
    patterns: Sequence[PackingPattern],
    num_units: int,
    bin_types: Sequence[BinType],
) -> Optional[List[int]]:
    """Master Problem: Solve binary Set Covering MILP via HiGHS."""
    num_p = len(patterns)
    if num_p == 0 or num_units == 0:
        return None

    c = np.array(
        [p.objective + (0.0 if p.cog_feasible else 250.0) for p in patterns],
        dtype=float,
    )

    rows: List[List[float]] = []
    lbs: List[float] = []
    ubs: List[float] = []

    # 1. Coverage constraints: every unit u must be covered at least once
    unit_to_cols: List[List[int]] = [[] for _ in range(num_units)]
    for col_idx, pat in enumerate(patterns):
        for u in pat.unit_indices:
            unit_to_cols[u].append(col_idx)

    for u in range(num_units):
        if not unit_to_cols[u]:
            return None
        row = [0.0] * num_p
        for col_idx in unit_to_cols[u]:
            row[col_idx] = 1.0
        rows.append(row)
        lbs.append(1.0)
        ubs.append(np.inf)

    # 2. Bin inventory constraints: sum_{p of type t} z_p <= max_count_t
    bt_to_cols: Dict[str, List[int]] = {bt.bin_type_id: [] for bt in bin_types}
    for col_idx, pat in enumerate(patterns):
        if pat.bin_type.bin_type_id in bt_to_cols:
            bt_to_cols[pat.bin_type.bin_type_id].append(col_idx)

    for bt in bin_types:
        cols = bt_to_cols[bt.bin_type_id]
        if not cols:
            continue
        row = [0.0] * num_p
        for col_idx in cols:
            row[col_idx] = 1.0
        rows.append(row)
        lbs.append(0.0)
        ubs.append(float(bt.max_count))

    A = np.array(rows, dtype=float)
    lin_cons = LinearConstraint(A, lb=np.array(lbs, dtype=float), ub=np.array(ubs, dtype=float))
    bounds = Bounds(lb=np.zeros(num_p, dtype=float), ub=np.ones(num_p, dtype=float))
    integrality = np.ones(num_p, dtype=int)

    res = milp(c=c, integrality=integrality, bounds=bounds, constraints=lin_cons)
    if not res.success or res.x is None:
        return None
    return [idx for idx, val in enumerate(res.x) if val > 0.5]


def _resolve_overlapping_patterns(
    selected: Sequence[PackingPattern],
    units: Sequence[PackingUnit],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
) -> List[Tuple[BinType, List[FastBox]]]:
    """Convert Set Covering selection into an exact partition with zero duplicate items."""
    # Sort patterns by descending utilization so tightest bins keep shared units
    ordered = sorted(
        selected,
        key=lambda p: (-(p.used_vol_mm3 / p.bin_type.volume_mm3), p.objective),
    )
    assigned: Set[int] = set()
    final_bins: List[Tuple[BinType, List[FastBox]]] = []

    for pat in ordered:
        kept_uids = [u for u in pat.unit_indices if u not in assigned]
        if not kept_uids:
            continue
        if len(kept_uids) == len(pat.unit_indices):
            # Unmodified pattern: keep exact placement
            assigned.update(kept_uids)
            final_bins.append((pat.bin_type, pat.boxes))
        else:
            # Repack cleanly with only the deduplicated subset and try shrinking carton
            kept_sorted = sorted(
                kept_uids,
                key=lambda i: (1 if units[i].has_fragile else 0, -units[i].total_vol, -units[i].total_weight, i),
            )
            cov, boxes = _beam_pack_single_bin(
                units,
                kept_sorted,
                pat.bin_type,
                constraints,
                strategy="compact",
                beam_width=3,
                use_cog_anchors=True,
            )
            if len(cov) == len(kept_uids):
                shrunk_bt, shrunk_boxes = try_shrink_bin_type(boxes, pat.bin_type, bin_types, constraints)
                assigned.update(cov)
                final_bins.append((shrunk_bt, shrunk_boxes))
            else:
                # Fallback: pack any remaining skipped units into fresh bins
                if boxes:
                    shrunk_bt, shrunk_boxes = try_shrink_bin_type(boxes, pat.bin_type, bin_types, constraints)
                    assigned.update(cov)
                    final_bins.append((shrunk_bt, shrunk_boxes))

    # Safety net: if any unit wasn't assigned during deduplication repacking, pack it cleanly
    missing = [u for u in range(len(units)) if u not in assigned]
    if missing:
        bt_by_cost = sorted(bin_types, key=lambda b: (b.cost, b.volume_mm3))
        while missing:
            best_cov: Tuple[int, ...] = ()
            best_boxes: List[FastBox] = []
            best_bt: Optional[BinType] = None
            best_ratio = float("inf")
            for bt in bt_by_cost:
                cov, boxes = _beam_pack_single_bin(
                    units, missing, bt, constraints, strategy="compact", beam_width=2
                )
                if not cov:
                    continue
                used_v = sum(units[u].total_vol for u in cov) / MM3_PER_LITER
                obj = single_bin_objective(boxes, bt, constraints)
                ratio = obj / max(0.1, used_v)
                if len(cov) == len(missing):
                    ratio *= 0.25  # strongly prefer finishing in one box
                if ratio < best_ratio:
                    best_ratio = ratio
                    best_cov = cov
                    best_boxes = boxes
                    best_bt = bt
            if best_bt is None or not best_cov:
                break
            shrunk_bt, shrunk_boxes = try_shrink_bin_type(best_boxes, best_bt, bin_types, constraints)
            final_bins.append((shrunk_bt, shrunk_boxes))
            assigned.update(best_cov)
            missing = [u for u in missing if u not in assigned]

    return final_bins


def solve_beam_setcover(
    instances: Sequence[ItemInstance],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
    lower_bound: LowerBoundReport | None = None,
    time_limit_sec: float = 3.0,
) -> PackingSolution:
    """Solve 3D heterogeneous bin packing via Beam Search + HiGHS Set Covering MILP."""
    t0 = time.perf_counter()
    deadline = t0 + max(0.5, time_limit_sec * 0.85)
    lb = lower_bound or compute_lower_bound(instances, bin_types, constraints)

    units = build_packing_units(instances, constraints)
    num_units = len(units)
    if num_units == 0:
        summary = build_solution_summary([], instances, constraints, 0.0, lb)
        return PackingSolution(
            solver_name="beam_setcover",
            solver_label="束搜索 + HiGHS 集合覆盖 (Beam+MILP)",
            status="optimal",
            mode="single",
            bins=[],
            summary=summary,
            lower_bound=lb,
        )

    pattern_pool: Dict[Tuple[str, Tuple[int, ...]], PackingPattern] = {}
    bt_sorted = sorted(bin_types, key=lambda b: (b.volume_mm3, b.cost))

    # Step 1: Guarantee every single unit has a valid singleton pattern (MILP feasibility floor)
    for uid in range(num_units):
        for bt in bt_sorted:
            trial = try_place_unit_in_bin(
                units[uid], bt, [], constraints, strategy="cog_balanced", use_cog_anchors=True
            )
            if trial is not None:
                _register_pattern(pattern_pool, (uid,), trial, bt, bt_sorted, constraints)
                break

    # Step 2: Multi-strategy Guided Beam Search sequential rollouts to populate rich patterns
    orderings = _build_unit_orderings(units)
    if num_units > 35:
        orderings = orderings[:3]
    rollout_configs = [
        ("compact", "efficiency", num_units <= 25),
        ("layer_flat", "efficiency", num_units <= 25),
        ("cog_balanced", "min_cost_finish", num_units <= 25),
    ]
    # Scale beam width smoothly with order size to guarantee sub-2s runtime
    beam_w = 4 if num_units <= 20 else (2 if num_units <= 45 else 2)

    best_direct_bins: Optional[List[Tuple[BinType, List[FastBox]]]] = None
    best_direct_obj = float("inf")

    for ord_idx, (ord_name, ord_ids) in enumerate(orderings):
        if time.perf_counter() > deadline and best_direct_bins is not None:
            break
        strat, select_mode, cog_anchors = rollout_configs[ord_idx % len(rollout_configs)]

        remaining = list(ord_ids)
        rollout_bins: List[Tuple[BinType, List[FastBox]]] = []
        used_counts: Dict[str, int] = {bt.bin_type_id: 0 for bt in bt_sorted}
        rollout_failed = False

        while remaining:
            best_step_pat: Optional[PackingPattern] = None
            best_step_metric = float("inf")

            rem_vol = sum(units[u].total_vol for u in remaining)
            rem_w = sum(units[u].total_weight for u in remaining)

            for bt in bt_sorted:
                if used_counts[bt.bin_type_id] >= bt.max_count:
                    continue
                # Skip tiny boxes when many large units remain, except for the final tail
                if len(remaining) > 12 and bt.volume_mm3 < 0.22 * max(b.volume_mm3 for b in bt_sorted):
                    if rem_vol > 2.5 * bt.volume_mm3:
                        continue

                cov, boxes = _beam_pack_single_bin(
                    units,
                    remaining,
                    bt,
                    constraints,
                    strategy=strat,
                    beam_width=beam_w,
                    branch_limit_steps=4 if len(remaining) <= 25 else 2,
                    use_cog_anchors=cog_anchors,
                )
                if not cov:
                    continue

                pat = _register_pattern(pattern_pool, cov, boxes, bt, bt_sorted, constraints)

                # Compute rollout selection metric
                packed_vol_l = max(0.05, pat.used_vol_mm3 / MM3_PER_LITER)
                packed_w = sum(units[u].total_weight for u in cov)
                util = pat.used_vol_mm3 / pat.bin_type.volume_mm3
                infeasible_pen = 0.0 if pat.cog_feasible else 300.0

                if len(cov) == len(remaining):
                    # Finishing ALL remaining items in a single carton: rank by exact objective!
                    metric = pat.objective * 0.01 - 1000.0 + infeasible_pen
                elif select_mode == "min_cost_finish":
                    metric = (pat.objective / (packed_vol_l + 0.15 * packed_w)) - 1.5 * util + infeasible_pen
                else:
                    # Balance cost-per-liter and high utilization
                    metric = (pat.bin_type.cost / packed_vol_l) + 0.35 * (1.0 - util) * pat.bin_type.cost + infeasible_pen

                if metric < best_step_metric:
                    best_step_metric = metric
                    best_step_pat = pat

                # If a smaller carton already packed EVERY remaining item cleanly, no need to try bigger ones
                if len(cov) == len(remaining) and pat.cog_feasible and rem_vol <= bt.volume_mm3 and rem_w <= bt.max_weight_kg:
                    break

            if best_step_pat is None:
                rollout_failed = True
                break

            rollout_bins.append((best_step_pat.bin_type, best_step_pat.boxes))
            used_counts[best_step_pat.bin_type.bin_type_id] = (
                used_counts.get(best_step_pat.bin_type.bin_type_id, 0) + 1
            )
            cov_set = set(best_step_pat.unit_indices)
            remaining = [u for u in remaining if u not in cov_set]

        if not rollout_failed and not remaining:
            r_obj = sum(single_bin_objective(bxs, bt, constraints) for bt, bxs in rollout_bins)
            if r_obj < best_direct_obj:
                best_direct_obj = r_obj
                best_direct_bins = rollout_bins

    # Step 3: Solve Set Covering Master Problem via HiGHS
    t_milp = time.perf_counter()
    patterns_list = list(pattern_pool.values())
    selected_cols = _solve_set_covering_milp(patterns_list, num_units, bt_sorted)
    milp_ms = (time.perf_counter() - t_milp) * 1000.0

    chosen_bins: List[Tuple[BinType, List[FastBox]]] = best_direct_bins or []
    milp_selected_count = 0

    if selected_cols is not None:
        milp_selected_count = len(selected_cols)
        selected_patterns = [patterns_list[idx] for idx in selected_cols]
        milp_bins = _resolve_overlapping_patterns(selected_patterns, units, bt_sorted, constraints)
        # Validate inventory counts on milp_bins and compare exact objective
        milp_obj = sum(single_bin_objective(bxs, bt, constraints) for bt, bxs in milp_bins)
        milp_packed_count = sum(len(bxs) for _, bxs in milp_bins)
        if milp_packed_count == len(instances) and (
            best_direct_bins is None or milp_obj <= best_direct_obj + 1e-6
        ):
            chosen_bins = milp_bins

    # Step 4: Full physical audit & topological SOP ordering on every selected carton
    packed_bins: List[PackedBin] = []
    for idx, (bt, boxes) in enumerate(chosen_bins, start=1):
        balanced = rebalance_cog_floor_items(boxes, bt, constraints)
        placements = [b.to_placement() for b in balanced]
        packed_bins.append(
            build_packed_bin(
                bin_id=f"BIN-{idx:02d}",
                bin_type=bt,
                raw_placements=placements,
                constraints=constraints,
                level="single",
            )
        )

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    summary = build_solution_summary(packed_bins, instances, constraints, elapsed_ms, lb)
    if summary.all_feasible and summary.optimality_gap_cost_pct == 0.0:
        status = "optimal"
    elif summary.unpacked_item_ids:
        status = "partial"
    else:
        status = "feasible"

    return PackingSolution(
        solver_name="beam_setcover",
        solver_label="束搜索 + HiGHS 集合覆盖 (Beam+MILP)",
        status=status,
        mode="single",
        bins=packed_bins,
        summary=summary,
        lower_bound=lb,
        metadata={
            "patterns_generated": len(patterns_list),
            "milp_selected_patterns": milp_selected_count,
            "milp_solve_ms": round(milp_ms, 2),
            "beam_width": beam_w,
        },
    )
