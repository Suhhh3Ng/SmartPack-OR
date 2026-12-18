"""Urgent-order local re-optimization engine with locked sealed cartons.

Simulates real warehouse disruption: partway through packing, sealed cartons are
locked (cannot be reopened), while urgent items arrive and/or out-of-stock items
are cancelled. Maximizes stability (minimizes reworked cartons) while keeping
100% physical & business feasibility.
"""

from __future__ import annotations

import time
from typing import Dict, List, Literal, Sequence, Set, Tuple

from app.core.geometry import build_packed_bin, build_solution_summary
from app.core.lower_bound import compute_lower_bound
from app.schemas import (
    BinType,
    ItemInstance,
    ItemSpec,
    PackedBin,
    PackingConstraints,
    PackingSolution,
    Placement,
    ReoptimizeResponse,
    expand_items,
)
from app.solvers.beam_setcover import solve_beam_setcover
from app.solvers.ep_kernel import (
    FastBox,
    build_packing_units,
    rebalance_cog_floor_items,
    try_place_unit_in_bin,
)
from app.solvers.greedy_ffd import solve_greedy_ffd


def _placement_to_instance(p: Placement) -> ItemInstance:
    return ItemInstance(
        instance_id=p.instance_id,
        sku_id=p.sku_id,
        name=p.name,
        length=p.placed_l,
        width=p.placed_w,
        height=p.placed_h,
        weight_kg=p.weight_kg,
        fragile=p.fragile,
        up_only=p.up_only,
        max_load_above_kg=p.max_load_above_kg,
        must_link_group=p.must_link_group,
        conflict_tag=p.conflict_tag,
        color=p.color,
        children_summary=p.children_summary,
    )


def _placement_to_fastbox(p: Placement) -> FastBox:
    inst = _placement_to_instance(p)
    return FastBox(
        item=inst,
        x=p.x,
        y=p.y,
        z=p.z,
        dl=p.placed_l,
        dw=p.placed_w,
        dh=p.placed_h,
        orientation=0,  # dimensions already reflect placed orientation
        support_ratio=p.support_ratio,
    )


def _lookup_bin_type(pb: PackedBin, bt_map: Dict[str, BinType]) -> BinType:
    if pb.bin_type_id in bt_map:
        return bt_map[pb.bin_type_id]
    return BinType(
        bin_type_id=pb.bin_type_id,
        name=pb.bin_name,
        length=pb.length,
        width=pb.width,
        height=pb.height,
        max_weight_kg=pb.max_weight_kg,
        cost=pb.cost,
        level="any" if pb.level == "single" else pb.level,
        max_count=30,
    )


def _solve_pool(
    instances: Sequence[ItemInstance],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
    solver: Literal["greedy_ffd", "beam_setcover"],
) -> PackingSolution:
    if not instances:
        lb = compute_lower_bound([], bin_types, constraints)
        summary = build_solution_summary([], [], constraints, 0.0, lb)
        return PackingSolution(
            solver_name=solver,
            solver_label="局部重优化",
            status="optimal",
            mode="single",
            bins=[],
            summary=summary,
            lower_bound=lb,
        )
    if solver == "greedy_ffd":
        return solve_greedy_ffd(instances, bin_types, constraints)
    return solve_beam_setcover(instances, bin_types, constraints, time_limit_sec=2.0)


def _next_bin_id(used_ids: Set[str], prefix: str = "BIN") -> str:
    idx = 1
    while True:
        cand = f"{prefix}-{idx:02d}"
        if cand not in used_ids:
            used_ids.add(cand)
            return cand
        idx += 1


def solve_local_reoptimization(
    current_bins: Sequence[PackedBin],
    locked_bin_ids: Sequence[str],
    added_items: Sequence[ItemSpec],
    removed_instance_ids: Sequence[str],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
    solver: Literal["greedy_ffd", "beam_setcover"] = "beam_setcover",
) -> ReoptimizeResponse:
    """Re-optimize an in-progress packing plan while keeping locked cartons sealed.

    Strategy:
    1. Keep locked cartons completely untouched (unless they contain an explicitly
       removed out-of-stock item, in which case auto-unlock with an explicit notice).
    2. Deduplicate instance IDs for newly added urgent items (prefixing URG- on clash
       or marking them clearly).
    3. Candidate A (Minimal-Rework In-Place Insertion): retain surviving layouts of
       unlocked cartons whenever still valid, insert urgent units directly into open
       residual space, and pack only leftover urgent units into minimal new carton(s).
    4. Candidate B (Unlocked Pool Repack): pool surviving items of all unlocked cartons
       plus urgent items and re-solve them together while keeping locked cartons sealed.
    5. Choose Candidate A whenever it avoids extra cartons/cost penalty (strongly
       favoring low rework), otherwise pick Candidate B if it saves carton cost
       without sacrificing feasibility.
    """
    t0 = time.perf_counter()
    bt_map = {bt.bin_type_id: bt for bt in bin_types}
    removed_set = set(removed_instance_ids)
    locked_set = set(locked_bin_ids)
    auto_unlocked: List[str] = []

    # 1. Partition current bins into sealed locked vs unlocked
    locked_bins: List[PackedBin] = []
    unlocked_bins: List[PackedBin] = []
    existing_ids: Set[str] = set()
    original_item_sets: Dict[str, Set[str]] = {}

    for pb in current_bins:
        ids_in_bin = {p.instance_id for p in pb.placements}
        original_item_sets[pb.bin_id] = ids_in_bin
        existing_ids.update(ids_in_bin)

        if pb.bin_id in locked_set:
            if ids_in_bin & removed_set:
                auto_unlocked.append(pb.bin_id)
                unlocked_bins.append(pb.model_copy(update={"locked": False}))
            else:
                locked_bins.append(pb.model_copy(update={"locked": True}))
        else:
            unlocked_bins.append(pb.model_copy(update={"locked": False}))

    # 2. Expand urgent added items with collision-free instance IDs
    raw_added = expand_items(list(added_items))
    added_instances: List[ItemInstance] = []
    for inst in raw_added:
        cid = inst.instance_id
        if not cid.startswith("URG-"):
            cid = f"URG-{cid}"
        suffix = 2
        while cid in existing_ids:
            cid = f"URG-{inst.instance_id}-{suffix}"
            suffix += 1
        existing_ids.add(cid)
        added_instances.append(inst.model_copy(update={"instance_id": cid}))

    # Collect Must-Link groups present in added items so we don't split them across untouched bins
    urgent_ml_groups = {
        it.must_link_group
        for it in added_instances
        if constraints.enable_must_link and it.must_link_group
    }
    # If an urgent item shares a Must-Link group with a locked bin, auto-unlock it
    if urgent_ml_groups:
        still_locked: List[PackedBin] = []
        for lb_bin in locked_bins:
            bin_groups = {p.must_link_group for p in lb_bin.placements if p.must_link_group}
            if bin_groups & urgent_ml_groups:
                auto_unlocked.append(lb_bin.bin_id)
                unlocked_bins.append(lb_bin.model_copy(update={"locked": False}))
            else:
                still_locked.append(lb_bin)
        locked_bins = still_locked

    # Compute remaining carton inventory after subtracting final locked cartons
    locked_counts: Dict[str, int] = {}
    for lb_bin in locked_bins:
        locked_counts[lb_bin.bin_type_id] = locked_counts.get(lb_bin.bin_type_id, 0) + 1
    remaining_bin_types: List[BinType] = []
    for bt in bin_types:
        rem = bt.max_count - locked_counts.get(bt.bin_type_id, 0)
        if rem > 0:
            remaining_bin_types.append(bt.model_copy(update={"max_count": rem}))
    if not remaining_bin_types:
        remaining_bin_types = [bt.model_copy() for bt in bin_types]

    # 3. Candidate A: Minimal-Rework In-Place Insertion into unlocked bins
    preserved_unlocked: List[Tuple[PackedBin, BinType, List[FastBox], bool]] = []
    spill_items: List[ItemInstance] = []

    for ub in unlocked_bins:
        bt = _lookup_bin_type(ub, bt_map)
        surviving_placements = [p for p in ub.placements if p.instance_id not in removed_set]
        if not surviving_placements:
            # Whole bin emptied by removals -> dissolves
            continue
        had_removal = len(surviving_placements) < len(ub.placements)
        shares_urgent_ml = any(
            p.must_link_group in urgent_ml_groups for p in surviving_placements if p.must_link_group
        )
        if shares_urgent_ml:
            spill_items.extend(_placement_to_instance(p) for p in surviving_placements)
            continue

        if had_removal:
            # Verify whether remaining layout is still physically supported without removed items
            checked = build_packed_bin(ub.bin_id, bt, surviving_placements, constraints)
            if checked.validation.is_feasible:
                preserved_unlocked.append(
                    (ub, bt, [_placement_to_fastbox(p) for p in checked.placements], True)
                )
            else:
                spill_items.extend(_placement_to_instance(p) for p in surviving_placements)
        else:
            preserved_unlocked.append(
                (ub, bt, [_placement_to_fastbox(p) for p in surviving_placements], False)
            )

    urgent_pool = list(added_instances) + spill_items
    urgent_units = build_packing_units(urgent_pool, constraints)
    urgent_units.sort(key=lambda u: (1 if u.has_fragile else 0, -u.total_vol, -u.total_weight))

    unplaced_after_inplace: List[ItemInstance] = []
    # Sort unlocked bins: prefer already-modified bins first (to avoid touching untouched bins!),
    # then bins with the most residual volume
    for unit in urgent_units:
        placed = False
        cand_indices = sorted(
            range(len(preserved_unlocked)),
            key=lambda i: (
                0 if preserved_unlocked[i][3] else 1,
                -(
                    preserved_unlocked[i][1].volume_mm3
                    - sum(b.dl * b.dw * b.dh for b in preserved_unlocked[i][2])
                ),
            ),
        )
        for idx in cand_indices:
            ub, bt, fboxes, _ = preserved_unlocked[idx]
            trial = try_place_unit_in_bin(
                unit, bt, fboxes, constraints, strategy="compact", use_cog_anchors=True
            )
            if trial is not None:
                balanced = rebalance_cog_floor_items(trial, bt, constraints)
                test_bin = build_packed_bin(
                    ub.bin_id, bt, [b.to_placement() for b in balanced], constraints
                )
                if test_bin.validation.is_feasible:
                    preserved_unlocked[idx] = (ub, bt, balanced, True)
                    placed = True
                    break
        if not placed:
            unplaced_after_inplace.extend(unit.items)

    # Subtract bin types already occupied by preserved_unlocked for new-bin inventory
    rem_bt_a_counts = {bt.bin_type_id: bt.max_count for bt in remaining_bin_types}
    for _, bt, _, _ in preserved_unlocked:
        if bt.bin_type_id in rem_bt_a_counts:
            rem_bt_a_counts[bt.bin_type_id] = max(0, rem_bt_a_counts[bt.bin_type_id] - 1)
    rem_bt_a = [
        bt.model_copy(update={"max_count": rem_bt_a_counts[bt.bin_type_id]})
        for bt in remaining_bin_types
        if rem_bt_a_counts.get(bt.bin_type_id, 0) > 0
    ] or remaining_bin_types

    extra_sol_a = _solve_pool(unplaced_after_inplace, rem_bt_a, constraints, solver=solver)

    used_bin_ids_a = {b.bin_id for b in locked_bins} | {ub.bin_id for ub, _, _, _ in preserved_unlocked}
    cand_a_bins: List[PackedBin] = [b.model_copy(update={"locked": True}) for b in locked_bins]
    for ub, bt, fboxes, modified in preserved_unlocked:
        if modified:
            cand_a_bins.append(
                build_packed_bin(
                    ub.bin_id,
                    bt,
                    [b.to_placement() for b in fboxes],
                    constraints,
                    level=ub.level,
                    locked=False,
                )
            )
        else:
            cand_a_bins.append(ub.model_copy(update={"locked": False}))
    for nb in extra_sol_a.bins:
        new_id = _next_bin_id(used_bin_ids_a, prefix="URG-BIN")
        cand_a_bins.append(nb.model_copy(update={"bin_id": new_id, "locked": False}))

    # Expected global surviving + added instances
    expected_instances: List[ItemInstance] = []
    for lb_bin in locked_bins:
        expected_instances.extend(_placement_to_instance(p) for p in lb_bin.placements)
    for ub in unlocked_bins:
        for p in ub.placements:
            if p.instance_id not in removed_set:
                expected_instances.append(_placement_to_instance(p))
    expected_instances.extend(added_instances)

    lb_global = compute_lower_bound(expected_instances, bin_types, constraints)
    sum_a = build_solution_summary(cand_a_bins, expected_instances, constraints, 0.0, lb_global)

    # 4. Candidate B: Repack all unlocked surviving items + urgent items together
    chosen_bins = cand_a_bins
    strategy_used = "in_place_insertion"
    if unlocked_bins and unplaced_after_inplace:
        unlocked_pool: List[ItemInstance] = []
        for ub in unlocked_bins:
            for p in ub.placements:
                if p.instance_id not in removed_set:
                    unlocked_pool.append(_placement_to_instance(p))
        unlocked_pool.extend(added_instances)
        sol_b = _solve_pool(unlocked_pool, remaining_bin_types, constraints, solver=solver)

        used_bin_ids_b = {b.bin_id for b in locked_bins}
        cand_b_bins: List[PackedBin] = [b.model_copy(update={"locked": True}) for b in locked_bins]
        for nb in sol_b.bins:
            new_id = _next_bin_id(used_bin_ids_b, prefix="BIN")
            cand_b_bins.append(nb.model_copy(update={"bin_id": new_id, "locked": False}))
        sum_b = build_solution_summary(cand_b_bins, expected_instances, constraints, 0.0, lb_global)

        # Prefer Candidate B only if it restores feasibility or strictly saves meaningful carton cost/bins
        if (sum_b.all_feasible and not sum_a.all_feasible) or (
            sum_b.all_feasible
            and (
                sum_b.total_bins < sum_a.total_bins
                or sum_b.total_cost + 2.0 < sum_a.total_cost
            )
        ):
            chosen_bins = cand_b_bins
            strategy_used = "unlocked_pool_repack"

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    final_summary = build_solution_summary(
        chosen_bins, expected_instances, constraints, elapsed_ms, lb_global
    )

    # 5. Compute rework stability metrics vs naive full repack
    new_item_sets_by_id = {b.bin_id: {p.instance_id for p in b.placements} for b in chosen_bins}
    unchanged_existing = 0
    reworked_existing = 0
    for orig_id, orig_items in original_item_sets.items():
        if orig_id in new_item_sets_by_id and new_item_sets_by_id[orig_id] == orig_items:
            unchanged_existing += 1
        else:
            reworked_existing += 1

    orig_ids_set = set(original_item_sets.keys())
    new_bins_opened = sum(1 for b in chosen_bins if b.bin_id not in orig_ids_set)
    baseline_full = len(current_bins)
    saved_rework = max(0, baseline_full - reworked_existing)

    note_parts = [
        f"锁定保留 {len(locked_bins)} 个已封箱体（免拆箱）",
        f"共 {unchanged_existing} 箱保持原样未动",
        f"返工/改箱 {reworked_existing} 箱，新开 {new_bins_opened} 箱",
        f"相比全量重排（需拆开全部 {baseline_full} 箱）减少 {saved_rework} 箱返工",
    ]
    if auto_unlocked:
        note_parts.append(
            f"注：{', '.join(sorted(set(auto_unlocked)))} 因含缺货移除件或关联急单主配件，已自动解锁"
        )
    notes = "；".join(note_parts) + "。"

    solution = PackingSolution(
        solver_name="reoptimize",
        solver_label=f"急单局部重优化 ({'原位插箱' if strategy_used == 'in_place_insertion' else '未锁池重排'})",
        status="feasible" if final_summary.all_feasible else (
            "partial" if final_summary.unpacked_item_ids else "feasible"
        ),
        mode="single",
        bins=chosen_bins,
        summary=final_summary,
        lower_bound=lb_global,
        metadata={
            "strategy": strategy_used,
            "added_items_count": len(added_instances),
            "removed_items_count": len(removed_set),
            "locked_bins_preserved": len(locked_bins),
            "reworked_bins_count": reworked_existing,
            "new_bins_opened": new_bins_opened,
            "auto_unlocked_bins": sorted(set(auto_unlocked)),
        },
    )

    return ReoptimizeResponse(
        reoptimized_solution=solution,
        locked_bins_preserved=len(locked_bins),
        reworked_bins_count=reworked_existing,
        new_bins_opened=new_bins_opened,
        baseline_full_repack_reworked_bins=baseline_full,
        notes=notes,
    )
