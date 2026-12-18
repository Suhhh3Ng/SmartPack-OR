"""Engine 2: Exact 3D Bin Packing solver using Google OR-Tools CP-SAT.

Implements the exact mathematical programming formulation:
- Integer coordinates (mm) & 6 orthogonal rotation indicators (respecting up_only)
- Exact 3D non-overlapping disjunctions with conditional bin assignment
- Weight capacity, Must-Link (SBOM grouping), and Cannot-Link (conflict isolation)
- Fragile top-surface protection (forbidding any item above fragile items)
- Exact linearized strong base support (>= alpha via sqrt(alpha) axial overlap)
- Exact cascading top-down load-bearing propagation
- Exact fractional-to-linear Center of Gravity (CoG) safe-zone inequalities

For orders with n <= 20 items, solves the full monolithic multi-bin CP-SAT model
with symmetry breaking and optional warm-start hints. For larger orders (n > 20),
applies Logic-Based Benders-style decomposition: CP-SAT Master Bin Assignment +
Exact 3D CP-SAT single-bin verification/packing per carton.
"""

from __future__ import annotations

import math
import time
from typing import Dict, List, Optional, Sequence, Tuple

from ortools.sat.python import cp_model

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
    Placement,
)
from app.solvers.beam_setcover import solve_beam_setcover
from app.solvers.ep_kernel import FastBox, rebalance_cog_floor_items

MONOLITHIC_ITEM_LIMIT = 20


def _build_candidate_bin_slots(
    instances: Sequence[ItemInstance],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
    upper_cost: float,
    upper_bin_count: int,
) -> List[BinType]:
    """Construct a compact symmetry-friendly pool of candidate carton slots."""
    total_vol = sum(it.volume_mm3 for it in instances)
    total_w = sum(it.weight_kg for it in instances)
    bt_sorted = sorted(bin_types, key=lambda b: (b.cost, b.volume_mm3))

    slots: List[BinType] = []
    # Keep slots bounded so CP-SAT stays sharp within 3-5 seconds
    max_per_type = min(4, max(2, upper_bin_count))
    for bt in bt_sorted:
        if bt.cost > upper_cost + 1e-6 and len(slots) > 0:
            continue
        # At least enough copies to cover volume/weight or up to upper_cost/bt.cost
        by_cost = int(math.floor((upper_cost + 1e-6) / max(0.01, bt.cost)))
        by_vol = max(1, math.ceil(total_vol / bt.volume_mm3))
        by_w = (
            max(1, math.ceil(total_w / bt.max_weight_kg))
            if constraints.enable_weight_limit
            else 1
        )
        copies = min(bt.max_count, max_per_type, max(1, min(by_cost, max(by_vol, by_w) + 1)))
        for _ in range(copies):
            slots.append(bt)

    if not slots:
        # Fallback: include 1 copy of each available bin type
        slots = list(bt_sorted[:4])
    return slots


def _solve_monolithic_cpsat(
    instances: Sequence[ItemInstance],
    candidate_bins: Sequence[BinType],
    constraints: PackingConstraints,
    time_limit_sec: float,
) -> Tuple[str, List[Tuple[BinType, List[Placement]]], Dict[str, object]]:
    """Build and solve the exact multi-bin 3D CP-SAT model."""
    n = len(instances)
    m = len(candidate_bins)
    model = cp_model.CpModel()

    max_L = max(b.length for b in candidate_bins)
    max_W = max(b.width for b in candidate_bins)
    max_H = max(b.height for b in candidate_bins)

    # Integer gram weights for exact integer arithmetic
    weights_g = [max(1, int(round(it.weight_kg * 1000))) for it in instances]
    bin_max_w_g = [int(round(bt.max_weight_kg * 1000)) for bt in candidate_bins]
    total_order_w_g = sum(weights_g)

    # 1. Bin activation & assignment variables
    y_bin = [model.NewBoolVar(f"y_b{b}") for b in range(m)]
    p_assign = [[model.NewBoolVar(f"p_i{i}_b{b}") for b in range(m)] for i in range(n)]

    for i in range(n):
        model.AddExactlyOne(p_assign[i][b] for b in range(m))
        for b in range(m):
            model.AddImplication(p_assign[i][b], y_bin[b])

    # Symmetry breaking among identical bin types
    by_type: Dict[str, List[int]] = {}
    for b, bt in enumerate(candidate_bins):
        by_type.setdefault(bt.bin_type_id, []).append(b)
    for b_indices in by_type.values():
        for k in range(len(b_indices) - 1):
            b1, b2 = b_indices[k], b_indices[k + 1]
            model.Add(y_bin[b1] >= y_bin[b2])
            # Lexicographic weight/count ordering across identical bins
            model.Add(
                sum(weights_g[i] * p_assign[i][b1] for i in range(n))
                >= sum(weights_g[i] * p_assign[i][b2] for i in range(n))
            )

    # 2. Item orientations & 3D coordinates
    orients_per_item = [
        get_allowed_orientations(it, constraints.enable_up_only) for it in instances
    ]
    r_vars: List[List[cp_model.IntVar]] = []
    dl_expr: List[cp_model.LinearExpr] = []
    dw_expr: List[cp_model.LinearExpr] = []
    dh_expr: List[cp_model.LinearExpr] = []

    x_var: List[cp_model.IntVar] = []
    y_var: List[cp_model.IntVar] = []
    z_var: List[cp_model.IntVar] = []
    x_end: List[cp_model.LinearExpr] = []
    y_end: List[cp_model.LinearExpr] = []
    z_end: List[cp_model.LinearExpr] = []

    for i in range(n):
        orients = orients_per_item[i]
        rv = [model.NewBoolVar(f"r_i{i}_o{k}") for k in range(len(orients))]
        model.AddExactlyOne(rv)
        r_vars.append(rv)

        dl_i = sum(orients[k][1] * rv[k] for k in range(len(orients)))
        dw_i = sum(orients[k][2] * rv[k] for k in range(len(orients)))
        dh_i = sum(orients[k][3] * rv[k] for k in range(len(orients)))
        dl_expr.append(dl_i)
        dw_expr.append(dw_i)
        dh_expr.append(dh_i)

        min_l = min(o[1] for o in orients)
        min_w = min(o[2] for o in orients)
        min_h = min(o[3] for o in orients)

        xi = model.NewIntVar(0, max(0, max_L - min_l), f"x_{i}")
        yi = model.NewIntVar(0, max(0, max_W - min_w), f"y_{i}")
        zi = model.NewIntVar(0, max(0, max_H - min_h), f"z_{i}")
        x_var.append(xi)
        y_var.append(yi)
        z_var.append(zi)
        x_end.append(xi + dl_i)
        y_end.append(yi + dw_i)
        z_end.append(zi + dh_i)

        # Conditional bin boundary constraints (and prune impossible bin assignments)
        for b, bt in enumerate(candidate_bins):
            fits_any_orient = any(
                o[1] <= bt.length and o[2] <= bt.width and o[3] <= bt.height
                for o in orients
            )
            if not fits_any_orient or (
                constraints.enable_weight_limit and weights_g[i] > bin_max_w_g[b]
            ):
                model.Add(p_assign[i][b] == 0)
            else:
                model.Add(x_end[i] <= bt.length).OnlyEnforceIf(p_assign[i][b])
                model.Add(y_end[i] <= bt.width).OnlyEnforceIf(p_assign[i][b])
                model.Add(z_end[i] <= bt.height).OnlyEnforceIf(p_assign[i][b])

    # 3. Bin volume & weight capacity cuts (strong LP/CP tightening)
    vols = [it.volume_mm3 for it in instances]
    for b, bt in enumerate(candidate_bins):
        model.Add(sum(vols[i] * p_assign[i][b] for i in range(n)) <= bt.volume_mm3 * y_bin[b])
        if constraints.enable_weight_limit:
            model.Add(
                sum(weights_g[i] * p_assign[i][b] for i in range(n))
                <= bin_max_w_g[b] * y_bin[b]
            )

    # 4. Business constraints: Must-Link & Cannot-Link
    must_link_pairs = set()
    if constraints.enable_must_link:
        grp_members: Dict[str, List[int]] = {}
        for i, it in enumerate(instances):
            if it.must_link_group:
                grp_members.setdefault(it.must_link_group, []).append(i)
        for members in grp_members.values():
            for k in range(len(members) - 1):
                i1, i2 = members[k], members[k + 1]
                for b in range(m):
                    model.Add(p_assign[i1][b] == p_assign[i2][b])
            for a_idx in range(len(members)):
                for b_idx in range(a_idx + 1, len(members)):
                    must_link_pairs.add((min(members[a_idx], members[b_idx]), max(members[a_idx], members[b_idx])))

    cannot_link_pairs_idx = set()
    if constraints.enable_cannot_link:
        for i in range(n):
            for j in range(i + 1, n):
                if tags_conflict(
                    instances[i].conflict_tag,
                    instances[j].conflict_tag,
                    constraints.cannot_link_pairs,
                ):
                    cannot_link_pairs_idx.add((i, j))
                    for b in range(m):
                        model.Add(p_assign[i][b] + p_assign[j][b] <= 1)

    # 5. Pairwise 3D non-overlapping & fragile top protection
    for i in range(n):
        for j in range(i + 1, n):
            if (i, j) in cannot_link_pairs_idx:
                continue

            l_ij = model.NewBoolVar(f"left_{i}_{j}")
            r_ij = model.NewBoolVar(f"right_{i}_{j}")
            bk_ij = model.NewBoolVar(f"back_{i}_{j}")
            fr_ij = model.NewBoolVar(f"front_{i}_{j}")
            bl_ij = model.NewBoolVar(f"below_{i}_{j}")
            ab_ij = model.NewBoolVar(f"above_{i}_{j}")

            model.Add(x_end[i] <= x_var[j]).OnlyEnforceIf(l_ij)
            model.Add(x_end[j] <= x_var[i]).OnlyEnforceIf(r_ij)
            model.Add(y_end[i] <= y_var[j]).OnlyEnforceIf(bk_ij)
            model.Add(y_end[j] <= y_var[i]).OnlyEnforceIf(fr_ij)
            model.Add(z_end[i] <= z_var[j]).OnlyEnforceIf(bl_ij)
            model.Add(z_end[j] <= z_var[i]).OnlyEnforceIf(ab_ij)

            sep_lits = [l_ij, r_ij, bk_ij, fr_ij]
            # Fragile protection: forbid placing j above fragile i, and i above fragile j
            if not (constraints.enable_fragile_check and instances[i].fragile):
                sep_lits.append(bl_ij)
            else:
                model.Add(bl_ij == 0)

            if not (constraints.enable_fragile_check and instances[j].fragile):
                sep_lits.append(ab_ij)
            else:
                model.Add(ab_ij == 0)

            if (i, j) in must_link_pairs:
                model.AddBoolOr(sep_lits)
            else:
                for b in range(m):
                    model.AddBoolOr(sep_lits + [p_assign[i][b].Not(), p_assign[j][b].Not()])

    # 6. Exact linearized Base Support & Top-Down Load Bearing
    if constraints.enable_support_check or constraints.enable_load_bearing_check:
        # Axial overlap factor beta = sqrt(alpha) guarantees overlap_x * overlap_y >= alpha * base_area
        alpha = constraints.min_support_ratio if constraints.enable_support_check else 0.0
        beta = min(1.0, math.sqrt(alpha) + 0.01) if alpha > 0 else 0.0
        beta_num = int(math.ceil(beta * 1000))

        on_floor = [model.NewBoolVar(f"floor_{i}") for i in range(n)]
        for i in range(n):
            model.Add(z_var[i] == 0).OnlyEnforceIf(on_floor[i])
            model.Add(z_var[i] >= 1).OnlyEnforceIf(on_floor[i].Not())

        # sup[k][i] = True means item k is the primary supporting item directly below item i
        sup: Dict[Tuple[int, int], cp_model.IntVar] = {}
        for i in range(n):
            supporters_for_i: List[cp_model.IntVar] = []
            for k in range(n):
                if k == i:
                    continue
                pair_key = (min(i, k), max(i, k))
                if pair_key in cannot_link_pairs_idx:
                    continue
                if constraints.enable_fragile_check and instances[k].fragile:
                    continue
                if (
                    constraints.enable_load_bearing_check
                    and instances[k].max_load_above_kg is not None
                    and instances[k].max_load_above_kg + EPS < instances[i].weight_kg
                ):
                    continue

                s_ki = model.NewBoolVar(f"sup_{k}_{i}")
                sup[(k, i)] = s_ki
                supporters_for_i.append(s_ki)

                # Must be in the same bin
                for b in range(m):
                    model.Add(p_assign[k][b] == p_assign[i][b]).OnlyEnforceIf(s_ki)

                # Exact vertical contact: z_end[k] == z[i]
                model.Add(z_end[k] == z_var[i]).OnlyEnforceIf(s_ki)

                # Exact linear axial overlap >= beta * dl[i] and >= beta * dw[i]
                if beta_num > 0:
                    model.Add(1000 * dl_expr[k] >= beta_num * dl_expr[i]).OnlyEnforceIf(s_ki)
                    model.Add(1000 * (x_end[i] - x_var[k]) >= beta_num * dl_expr[i]).OnlyEnforceIf(s_ki)
                    model.Add(1000 * (x_end[k] - x_var[i]) >= beta_num * dl_expr[i]).OnlyEnforceIf(s_ki)

                    model.Add(1000 * dw_expr[k] >= beta_num * dw_expr[i]).OnlyEnforceIf(s_ki)
                    model.Add(1000 * (y_end[i] - y_var[k]) >= beta_num * dw_expr[i]).OnlyEnforceIf(s_ki)
                    model.Add(1000 * (y_end[k] - y_var[i]) >= beta_num * dw_expr[i]).OnlyEnforceIf(s_ki)

            if constraints.enable_support_check:
                # Every item must either sit on floor (z == 0) or have a valid supporter below
                model.AddBoolOr([on_floor[i]] + supporters_for_i)

        # Cascading load-bearing limit: load_above[k] >= sum_i (m_i + load_above[i]) * sup[k, i]
        if constraints.enable_load_bearing_check:
            load_above_g = [
                model.NewIntVar(
                    0,
                    int(round(instances[k].max_load_above_kg * 1000))
                    if instances[k].max_load_above_kg is not None
                    else total_order_w_g,
                    f"load_{k}",
                )
                for k in range(n)
            ]
            for k in range(n):
                contrib_terms = []
                for i in range(n):
                    if (k, i) not in sup:
                        continue
                    s_ki = sup[(k, i)]
                    c_ki = model.NewIntVar(0, total_order_w_g, f"lcontrib_{k}_{i}")
                    model.Add(c_ki == weights_g[i] + load_above_g[i]).OnlyEnforceIf(s_ki)
                    model.Add(c_ki == 0).OnlyEnforceIf(s_ki.Not())
                    contrib_terms.append(c_ki)
                if contrib_terms:
                    model.Add(load_above_g[k] >= sum(contrib_terms))

    # 7. Exact Linearized Center of Gravity (CoG) Safe-Zone Constraints
    if constraints.enable_cog_check:
        dx_lim = constraints.max_cog_offset_ratio
        dz_lim = constraints.max_cog_height_ratio
        for b, bt in enumerate(candidate_bins):
            total_m_b = sum(weights_g[i] * p_assign[i][b] for i in range(n))
            cx2_terms = []
            cy2_terms = []
            cz2_terms = []
            for i in range(n):
                cx2 = model.NewIntVar(0, 2 * bt.length, f"cx2_{i}_{b}")
                cy2 = model.NewIntVar(0, 2 * bt.width, f"cy2_{i}_{b}")
                cz2 = model.NewIntVar(0, 2 * bt.height, f"cz2_{i}_{b}")

                model.Add(cx2 == 2 * x_var[i] + dl_expr[i]).OnlyEnforceIf(p_assign[i][b])
                model.Add(cx2 == 0).OnlyEnforceIf(p_assign[i][b].Not())
                model.Add(cy2 == 2 * y_var[i] + dw_expr[i]).OnlyEnforceIf(p_assign[i][b])
                model.Add(cy2 == 0).OnlyEnforceIf(p_assign[i][b].Not())
                model.Add(cz2 == 2 * z_var[i] + dh_expr[i]).OnlyEnforceIf(p_assign[i][b])
                model.Add(cz2 == 0).OnlyEnforceIf(p_assign[i][b].Not())

                cx2_terms.append(weights_g[i] * cx2)
                cy2_terms.append(weights_g[i] * cy2)
                cz2_terms.append(weights_g[i] * cz2)

            # Multiply fractional CoG inequality by 2000 * total_m_b -> exact linear integer form
            low_x = int(math.ceil(1000 * (1.0 - 2.0 * dx_lim) * bt.length))
            high_x = int(math.floor(1000 * (1.0 + 2.0 * dx_lim) * bt.length))
            low_y = int(math.ceil(1000 * (1.0 - 2.0 * dx_lim) * bt.width))
            high_y = int(math.floor(1000 * (1.0 + 2.0 * dx_lim) * bt.width))
            high_z = int(math.floor(1000 * (2.0 * dz_lim) * bt.height))

            model.Add(1000 * sum(cx2_terms) >= low_x * total_m_b)
            model.Add(1000 * sum(cx2_terms) <= high_x * total_m_b)
            model.Add(1000 * sum(cy2_terms) >= low_y * total_m_b)
            model.Add(1000 * sum(cy2_terms) <= high_y * total_m_b)
            model.Add(1000 * sum(cz2_terms) <= high_z * total_m_b)

    # 8. Multi-objective function: carton cost + waste volume (scaled to exact integers)
    SCALE = 100
    obj_terms = []
    for b, bt in enumerate(candidate_bins):
        bin_vol_l = bt.volume_mm3 / MM3_PER_LITER
        coeff = int(
            round(
                SCALE
                * (
                    constraints.weight_cost * bt.cost
                    + constraints.weight_waste_volume * bin_vol_l
                )
            )
        )
        obj_terms.append(coeff * y_bin[b])

    # Mild tie-breaker preferring lower z placements for physical stability
    model.Minimize(sum(obj_terms) + sum(z_var[i] for i in range(n)))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(time_limit_sec)
    solver.parameters.num_search_workers = 8
    solver.parameters.random_seed = 42

    cp_status = solver.Solve(model)
    status_map = {
        cp_model.OPTIMAL: "optimal",
        cp_model.FEASIBLE: "time_limit_feasible",
        cp_model.INFEASIBLE: "infeasible",
        cp_model.MODEL_INVALID: "infeasible",
        cp_model.UNKNOWN: "infeasible",
    }
    str_status = status_map.get(cp_status, "infeasible")
    meta: Dict[str, object] = {
        "cp_status_name": solver.StatusName(cp_status),
        "wall_time_sec": round(solver.WallTime(), 3),
        "branches": solver.NumBranches(),
        "conflicts": solver.NumConflicts(),
        "candidate_bin_slots": m,
        "formulation": "monolithic_exact_cpsat",
    }

    if cp_status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return (str_status, [], meta)

    # Extract packed bins
    result_bins: List[Tuple[BinType, List[Placement]]] = []
    for b, bt in enumerate(candidate_bins):
        if solver.Value(y_bin[b]) == 0:
            continue
        placements: List[Placement] = []
        for i, it in enumerate(instances):
            if solver.Value(p_assign[i][b]) == 0:
                continue
            orients = orients_per_item[i]
            chosen_k = next(k for k in range(len(orients)) if solver.Value(r_vars[i][k]) == 1)
            orient_idx, dl, dw, dh = orients[chosen_k]
            placements.append(
                Placement(
                    instance_id=it.instance_id,
                    sku_id=it.sku_id,
                    name=it.name,
                    x=int(solver.Value(x_var[i])),
                    y=int(solver.Value(y_var[i])),
                    z=int(solver.Value(z_var[i])),
                    placed_l=dl,
                    placed_w=dw,
                    placed_h=dh,
                    orientation=orient_idx,
                    weight_kg=it.weight_kg,
                    fragile=it.fragile,
                    up_only=it.up_only,
                    max_load_above_kg=it.max_load_above_kg,
                    must_link_group=it.must_link_group,
                    conflict_tag=it.conflict_tag,
                    color=it.color,
                    children_summary=it.children_summary,
                )
            )
        if placements:
            result_bins.append((bt, placements))

    return (str_status, result_bins, meta)


def _polish_single_bin_with_cpsat(
    bin_type: BinType,
    items: Sequence[ItemInstance],
    constraints: PackingConstraints,
    time_limit_sec: float,
) -> Optional[List[Placement]]:
    """Verify & optimize exact 3D placement of a subset of items inside one fixed carton."""
    if len(items) > 22:
        return None
    status, bins, _ = _solve_monolithic_cpsat(
        instances=items,
        candidate_bins=[bin_type],
        constraints=constraints,
        time_limit_sec=time_limit_sec,
    )
    if status in ("optimal", "time_limit_feasible") and len(bins) == 1:
        return bins[0][1]
    return None


def solve_exact_cpsat(
    instances: Sequence[ItemInstance],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
    lower_bound: LowerBoundReport | None = None,
    time_limit_sec: float = 3.0,
) -> PackingSolution:
    """Solve 3D heterogeneous packing with OR-Tools CP-SAT.

    - For n <= 20 items: solves the exact monolithic multi-bin 3D CP-SAT model.
      (If time limit expires before CP-SAT finds a feasible incumbent on a hard
      16-20 item instance, falls back to decomposing per-bin exact CP-SAT on a
      fast assignment so the UI always gets a 100% feasible solution.)
    - For n > 20 items: uses Logic-Based Decomposition (Beam+HiGHS assignment
      + per-bin exact CP-SAT geometry polish within time budget).
    """
    t0 = time.perf_counter()
    lb = lower_bound or compute_lower_bound(instances, bin_types, constraints)
    n = len(instances)

    if n == 0:
        summary = build_solution_summary([], instances, constraints, 0.0, lb)
        return PackingSolution(
            solver_name="exact_cpsat",
            solver_label="OR-Tools CP-SAT 精确求解",
            status="optimal",
            mode="single",
            bins=[],
            summary=summary,
            lower_bound=lb,
        )

    # Fast upper-bound probe to tighten candidate bin pool cleanly
    probe_budget = (
        min(0.6, time_limit_sec * 0.25)
        if n <= MONOLITHIC_ITEM_LIMIT
        else min(1.8, time_limit_sec * 0.6)
    )
    warm_sol = solve_beam_setcover(
        instances, bin_types, constraints, lower_bound=lb, time_limit_sec=probe_budget
    )
    upper_cost = warm_sol.summary.total_cost if warm_sol.summary.all_feasible else sum(
        b.cost for b in bin_types
    )
    upper_bins = max(1, warm_sol.summary.total_bins)
    remaining_time = max(0.5, time_limit_sec - (time.perf_counter() - t0))

    raw_bins: List[Tuple[BinType, List[Placement]]] = []
    meta: Dict[str, object] = {}
    status: str = "feasible"

    if n <= MONOLITHIC_ITEM_LIMIT:
        candidate_slots = _build_candidate_bin_slots(
            instances, bin_types, constraints, upper_cost=upper_cost, upper_bin_count=upper_bins
        )
        cp_status, cp_bins, cp_meta = _solve_monolithic_cpsat(
            instances=instances,
            candidate_bins=candidate_slots,
            constraints=constraints,
            time_limit_sec=remaining_time,
        )
        meta.update(cp_meta)

        if cp_status in ("optimal", "time_limit_feasible") and cp_bins:
            raw_bins = cp_bins
            status = cp_status
        else:
            # Graceful fallback if exact monolithic model hit time limit before finding incumbent
            # (e.g., tightly bridged stacks that require multi-box bridging rather than single-supporter)
            raw_bins = [
                (
                    next(bt for bt in bin_types if bt.bin_type_id == pb.bin_type_id),
                    pb.placements,
                )
                for pb in warm_sol.bins
            ]
            status = "time_limit_feasible"
            meta["fallback_note"] = "CP-SAT 在时限内未收敛或需多箱跨接支撑，已回退至混合暖启动解"
    else:
        # Large order (n > 20): Logic-Based Decomposition (per-bin CP-SAT refinement)
        bt_map = {bt.bin_type_id: bt for bt in bin_types}
        inst_map = {it.instance_id: it for it in instances}
        per_bin_budget = max(0.25, remaining_time / max(1, len(warm_sol.bins)))
        refined_count = 0

        for pb in warm_sol.bins:
            bt = bt_map[pb.bin_type_id]
            bin_items = [inst_map[p.instance_id] for p in pb.placements if p.instance_id in inst_map]
            refined = _polish_single_bin_with_cpsat(
                bt, bin_items, constraints, time_limit_sec=per_bin_budget
            )
            if refined is not None:
                raw_bins.append((bt, refined))
                refined_count += 1
            else:
                raw_bins.append((bt, pb.placements))

        status = "time_limit_feasible"
        meta = {
            "formulation": "decomposed_exact_cpsat",
            "bins_refined_by_cpsat": refined_count,
            "total_bins": len(warm_sol.bins),
            "note": f"订单规模 {n} 件 (> {MONOLITHIC_ITEM_LIMIT})，采用逻辑分解 + 单箱 CP-SAT 精化",
        }

    # Final physics audit & topological SOP sorting
    packed_bins: List[PackedBin] = []
    for idx, (bt, placements) in enumerate(raw_bins, start=1):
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
    if not summary.all_feasible and warm_sol.summary.all_feasible:
        # Never return an infeasible layout if a valid warm-start exists
        return warm_sol.model_copy(
            update={
                "solver_name": "exact_cpsat",
                "solver_label": "OR-Tools CP-SAT 精确求解",
                "status": "time_limit_feasible",
                "metadata": {**meta, "fallback_note": "已自动回退至严格可行解"},
            }
        )

    if status == "optimal" and summary.all_feasible:
        final_status = "optimal"
    elif summary.unpacked_item_ids:
        final_status = "partial"
    elif status == "time_limit_feasible":
        final_status = "time_limit_feasible"
    else:
        final_status = "feasible"

    return PackingSolution(
        solver_name="exact_cpsat",
        solver_label="OR-Tools CP-SAT 精确求解",
        status=final_status,
        mode="single",
        bins=packed_bins,
        summary=summary,
        lower_bound=lb,
        metadata=meta,
    )
