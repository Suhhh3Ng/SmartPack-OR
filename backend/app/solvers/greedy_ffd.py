"""Engine 1: Greedy First-Fit Decreasing (FFD) baseline solver."""

from __future__ import annotations

import time
from typing import Dict, List, Sequence, Tuple

from app.core.geometry import build_packed_bin, build_solution_summary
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
    build_packing_units,
    rebalance_cog_floor_items,
    try_place_unit_in_bin,
)


def solve_greedy_ffd(
    instances: Sequence[ItemInstance],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
    lower_bound: LowerBoundReport | None = None,
) -> PackingSolution:
    """Classic rule-based First-Fit Decreasing baseline (mimics manual rule packing).

    Sorts packing units by volume descending (fragile deferred within same tier),
    packs into the first open carton that fits using classic Extreme-Point first-fit,
    and opens the largest available carton whenever a new box is needed (naive rule).
    """
    t0 = time.perf_counter()
    lb = lower_bound or compute_lower_bound(instances, bin_types, constraints)

    units = build_packing_units(instances, constraints)
    # Traditional FFD: non-fragile before fragile, descending volume
    units.sort(
        key=lambda u: (
            1 if u.has_fragile else 0,
            -u.total_vol,
            -u.total_weight,
            u.unit_id,
        )
    )

    # Naive manual rule: always open the largest available carton type when starting a new bin
    bin_types_desc = sorted(bin_types, key=lambda b: (-b.volume_mm3, b.cost))
    used_counts: Dict[str, int] = {bt.bin_type_id: 0 for bt in bin_types}
    open_bins: List[Tuple[BinType, List[FastBox]]] = []

    for unit in units:
        placed_ok = False
        # First-fit into already open bins
        for idx, (bt, boxes) in enumerate(open_bins):
            trial = try_place_unit_in_bin(
                unit, bt, boxes, constraints, strategy="first_fit", use_cog_anchors=False
            )
            if trial is not None:
                open_bins[idx] = (bt, trial)
                placed_ok = True
                break

        if not placed_ok:
            # Open the first (largest) available carton type that fits this unit
            for bt in bin_types_desc:
                if used_counts[bt.bin_type_id] >= bt.max_count:
                    continue
                trial = try_place_unit_in_bin(
                    unit, bt, [], constraints, strategy="first_fit", use_cog_anchors=False
                )
                if trial is not None:
                    open_bins.append((bt, trial))
                    used_counts[bt.bin_type_id] += 1
                    placed_ok = True
                    break

    packed_bins: List[PackedBin] = []
    for idx, (bt, boxes) in enumerate(open_bins, start=1):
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
    status = "feasible" if summary.all_feasible else (
        "partial" if summary.unpacked_item_ids else "feasible"
    )

    return PackingSolution(
        solver_name="greedy_ffd",
        solver_label="规则贪心基线 (Greedy FFD)",
        status=status,
        mode="single",
        bins=packed_bins,
        summary=summary,
        lower_bound=lb,
        metadata={"strategy": "Extreme-Point First-Fit Decreasing (largest bin first)"},
    )
