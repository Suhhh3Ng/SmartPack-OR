"""Two-Level Industrial Packing Orchestrator (Order -> SKU Inner Boxes -> SPU Master Cartons).

Faithfully mirrors Huawei's multi-level auto-cartonization pipeline:
  Stage 1 (SKU 小箱包装): Groups raw order items by sku_box_group / SBOM kit and packs
    each group into compact SKU inner cartons (XS / S / M) using the selected OR solver.
  Stage 2 (SPU 大箱聚合): Treats each sealed SKU inner carton as a rigid cuboid (with tare
    weight, inherited up_only / fragile / conflict attributes, and children manifest) and
    packs all SKU inner cartons into SPU master cartons (L / XL) using the same 3D engine.
"""

from __future__ import annotations

import time
from typing import Dict, List, Literal, Sequence

from app.core.geometry import build_packed_bin, build_solution_summary
from app.core.lower_bound import compute_lower_bound
from app.schemas import (
    BinType,
    ItemInstance,
    PackedBin,
    PackingConstraints,
    PackingSolution,
)
from app.solvers.beam_setcover import solve_beam_setcover
from app.solvers.exact_cpsat import solve_exact_cpsat
from app.solvers.greedy_ffd import solve_greedy_ffd

SKU_TARE_WEIGHT_KG = 0.35
SKU_PALETTE = [
    "#2563eb",
    "#7c3aed",
    "#0d9488",
    "#d97706",
    "#0284c7",
    "#e11d48",
    "#16a34a",
]


def _dispatch_single_stage(
    instances: Sequence[ItemInstance],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
    solver: Literal["greedy_ffd", "beam_setcover", "exact_cpsat"],
    time_limit_sec: float,
) -> PackingSolution:
    if solver == "greedy_ffd":
        return solve_greedy_ffd(instances, bin_types, constraints)
    if solver == "exact_cpsat":
        return solve_exact_cpsat(instances, bin_types, constraints, time_limit_sec=time_limit_sec)
    return solve_beam_setcover(instances, bin_types, constraints, time_limit_sec=time_limit_sec)


def _select_sku_bin_types(bin_types: Sequence[BinType]) -> List[BinType]:
    sku_bins = [b for b in bin_types if b.level in ("sku", "any")]
    if sku_bins:
        return sorted(sku_bins, key=lambda b: (b.volume_mm3, b.cost))
    return sorted(bin_types, key=lambda b: (b.volume_mm3, b.cost))


def _select_spu_bin_types(
    bin_types: Sequence[BinType], sku_items: Sequence[ItemInstance]
) -> List[BinType]:
    spu_bins = [b for b in bin_types if b.level in ("spu", "any")]
    candidates = spu_bins if spu_bins else list(bin_types)

    # Ensure every sealed SKU carton can fit inside at least one SPU master carton
    max_sku_l = max((it.length for it in sku_items), default=0)
    max_sku_w = max((it.width for it in sku_items), default=0)
    max_sku_h = max((it.height for it in sku_items), default=0)
    max_sku_wt = max((it.weight_kg for it in sku_items), default=0.0)

    valid_spu = [
        b
        for b in candidates
        if max(b.length, b.width) >= max(max_sku_l, max_sku_w)
        and min(b.length, b.width) >= min(max_sku_l, max_sku_w)
        and b.height >= max_sku_h
        and b.max_weight_kg >= max_sku_wt
    ]
    if valid_spu:
        return sorted(valid_spu, key=lambda b: (b.volume_mm3, b.cost))

    # Defensive fallback: synthesize a standard export pallet master carton if catalog has only small boxes
    pallet = BinType(
        bin_type_id="SPU-PALLET",
        name="SPU 标准出口托盘大箱",
        length=max(840, max_sku_l * 2 + 40),
        width=max(620, max_sku_w * 2 + 40),
        height=max(540, max_sku_h * 2 + 40),
        max_weight_kg=max(95.0, sum(it.weight_kg for it in sku_items) + 10.0),
        cost=48.0,
        level="spu",
        max_count=15,
    )
    return sorted(list(candidates) + [pallet], key=lambda b: (b.volume_mm3, b.cost))


def solve_two_level(
    instances: Sequence[ItemInstance],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
    solver: Literal["greedy_ffd", "beam_setcover", "exact_cpsat"] = "beam_setcover",
    time_limit_sec: float = 3.0,
) -> PackingSolution:
    """Execute Huawei-style two-level packing: Stage 1 (SKU) -> Stage 2 (SPU)."""
    t0 = time.perf_counter()

    # ------------------------------------------------------------------
    # Stage 1: Group raw items by SKU/SBOM kit and pack into SKU inner boxes
    # ------------------------------------------------------------------
    sku_groups: Dict[str, List[ItemInstance]] = {}
    group_order: List[str] = []
    for inst in instances:
        grp = inst.sku_box_group or inst.must_link_group or inst.sku_id
        if grp not in sku_groups:
            sku_groups[grp] = []
            group_order.append(grp)
        sku_groups[grp].append(inst)

    sku_catalog = _select_sku_bin_types(bin_types)
    per_group_budget = max(0.4, (time_limit_sec * 0.5) / max(1, len(group_order)))

    stage1_sku_bins: List[PackedBin] = []
    stage1_violations: List[str] = []
    stage1_feasible = True
    sku_counter = 1

    for grp_name in group_order:
        grp_items = sku_groups[grp_name]
        # Allow any carton from full catalog if group exceeds small SKU boxes
        bt_for_grp = sku_catalog
        if sum(it.volume_mm3 for it in grp_items) > max(b.volume_mm3 for b in sku_catalog):
            bt_for_grp = sorted(bin_types, key=lambda b: (b.volume_mm3, b.cost))

        sol_g = _dispatch_single_stage(
            grp_items, bt_for_grp, constraints, solver=solver, time_limit_sec=per_group_budget
        )
        if not sol_g.summary.all_feasible:
            stage1_feasible = False
            stage1_violations.extend(sol_g.summary.global_violations)

        for pb in sol_g.bins:
            relabelled = pb.model_copy(
                update={
                    "bin_id": f"SKU-{sku_counter:02d}",
                    "bin_name": f"{pb.bin_name} [{grp_name}]",
                    "level": "sku",
                }
            )
            stage1_sku_bins.append(relabelled)
            sku_counter += 1

    # ------------------------------------------------------------------
    # Stage 2: Convert sealed SKU boxes into rigid cuboids & pack into SPU master cartons
    # ------------------------------------------------------------------
    spu_input_items: List[ItemInstance] = []
    for idx, sku_bin in enumerate(stage1_sku_bins):
        has_fragile = any(p.fragile for p in sku_bin.placements)
        has_up_only = any(p.up_only for p in sku_bin.placements)
        tags = sorted({p.conflict_tag for p in sku_bin.placements if p.conflict_tag})
        manifest = [
            f"{p.name} ({p.instance_id}, {p.placed_l}×{p.placed_w}×{p.placed_h}mm, {p.weight_kg}kg)"
            for p in sku_bin.placements
        ]
        spu_input_items.append(
            ItemInstance(
                instance_id=sku_bin.bin_id,
                sku_id=sku_bin.bin_type_id,
                name=f"小箱 {sku_bin.bin_id} ({sku_bin.bin_name})",
                length=sku_bin.length,
                width=sku_bin.width,
                height=sku_bin.height,
                weight_kg=round(sku_bin.total_weight_kg + SKU_TARE_WEIGHT_KG, 3),
                fragile=has_fragile,
                up_only=True if has_up_only else True,  # Sealed inner cartons kept upright
                max_load_above_kg=0.0 if has_fragile else 24.0,
                must_link_group=None,
                conflict_tag=tags[0] if tags else None,
                color=SKU_PALETTE[idx % len(SKU_PALETTE)],
                children_summary=manifest,
            )
        )

    spu_catalog = _select_spu_bin_types(bin_types, spu_input_items)
    spu_constraints = constraints.model_copy(
        update={
            "enable_must_link": False,  # Already enforced inside Stage 1 SKU kits
            # Allow slightly looser bridged support & CoG height on rigid corrugated boxes if needed
            "max_cog_height_ratio": max(constraints.max_cog_height_ratio, 0.68),
        }
    )
    stage2_lb = compute_lower_bound(spu_input_items, spu_catalog, spu_constraints)
    stage2_budget = max(0.5, time_limit_sec - (time.perf_counter() - t0))

    sol_spu = _dispatch_single_stage(
        spu_input_items, spu_catalog, spu_constraints, solver=solver, time_limit_sec=stage2_budget
    )

    stage2_spu_bins: List[PackedBin] = []
    for idx, pb in enumerate(sol_spu.bins, start=1):
        stage2_spu_bins.append(
            pb.model_copy(
                update={
                    "bin_id": f"SPU-{idx:02d}",
                    "level": "spu",
                }
            )
        )

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    summary = build_solution_summary(
        stage2_spu_bins, spu_input_items, spu_constraints, elapsed_ms, stage2_lb
    )

    stage1_cost = round(sum(b.cost for b in stage1_sku_bins), 2)
    stage2_cost = round(sum(b.cost for b in stage2_spu_bins), 2)
    summary.all_feasible = summary.all_feasible and stage1_feasible
    if stage1_violations:
        summary.global_violations.extend(stage1_violations)

    solver_labels = {
        "greedy_ffd": "两级分箱 (SKU→SPU) · 贪心 FFD",
        "beam_setcover": "两级分箱 (SKU→SPU) · 束搜索 + HiGHS",
        "exact_cpsat": "两级分箱 (SKU→SPU) · CP-SAT 精确求解",
    }

    return PackingSolution(
        solver_name=solver,
        solver_label=solver_labels[solver],
        status=sol_spu.status if summary.all_feasible else "partial",
        mode="two_level",
        bins=stage2_spu_bins,
        stage1_sku_bins=stage1_sku_bins,
        summary=summary,
        lower_bound=stage2_lb,
        metadata={
            "pipeline": "Order -> SKU Inner Cartons -> SPU Master Cartons",
            "original_items_count": len(instances),
            "stage1_sku_bins_count": len(stage1_sku_bins),
            "stage1_sku_cost": stage1_cost,
            "stage2_spu_bins_count": len(stage2_spu_bins),
            "stage2_spu_cost": stage2_cost,
            "total_two_level_cost": round(stage1_cost + stage2_cost, 2),
        },
    )
