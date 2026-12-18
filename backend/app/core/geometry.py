"""3D packing geometry utilities, physics engine, and constraint auditor."""

from __future__ import annotations

from typing import Dict, List, Literal, Optional, Sequence, Set, Tuple

from app.core.sop_order import compute_sop_order
from app.schemas import (
    BinType,
    BinValidationReport,
    CoGReport,
    ItemInstance,
    LowerBoundReport,
    PackedBin,
    PackingConstraints,
    Placement,
    SolutionSummary,
)

MM3_PER_LITER = 1_000_000.0
EPS = 1e-6


def get_oriented_dims(
    length: int, width: int, height: int, orientation: int
) -> Tuple[int, int, int]:
    """Map original (L, W, H) and orientation index 0..5 to (placed_l, placed_w, placed_h)."""
    if orientation == 0:
        return (length, width, height)
    if orientation == 1:
        return (width, length, height)
    if orientation == 2:
        return (length, height, width)
    if orientation == 3:
        return (height, length, width)
    if orientation == 4:
        return (width, height, length)
    if orientation == 5:
        return (height, width, length)
    raise ValueError(f"Invalid orientation index: {orientation}")


def get_allowed_orientations(
    item: ItemInstance, enable_up_only: bool = True
) -> List[Tuple[int, int, int, int]]:
    """Return deduplicated list of (orientation, dl, dw, dh) allowed for an item."""
    orient_indices = [0, 1] if (enable_up_only and item.up_only) else [0, 1, 2, 3, 4, 5]
    seen_dims: Set[Tuple[int, int, int]] = set()
    result: List[Tuple[int, int, int, int]] = []
    for o in orient_indices:
        dims = get_oriented_dims(item.length, item.width, item.height, o)
        if dims not in seen_dims:
            seen_dims.add(dims)
            result.append((o, dims[0], dims[1], dims[2]))
    return result


def interval_overlap(a1: int, a2: int, b1: int, b2: int) -> int:
    return max(0, min(a2, b2) - max(a1, b1))


def boxes_overlap_3d(
    x1: int,
    y1: int,
    z1: int,
    l1: int,
    w1: int,
    h1: int,
    x2: int,
    y2: int,
    z2: int,
    l2: int,
    w2: int,
    h2: int,
) -> bool:
    """Return True iff two axis-aligned 3D boxes have positive intersection volume."""
    return (
        interval_overlap(x1, x1 + l1, x2, x2 + l2) > 0
        and interval_overlap(y1, y1 + w1, y2, y2 + w2) > 0
        and interval_overlap(z1, z1 + h1, z2, z2 + h2) > 0
    )


def xy_overlap_area_raw(
    x1: int, y1: int, l1: int, w1: int, x2: int, y2: int, l2: int, w2: int
) -> int:
    ox = interval_overlap(x1, x1 + l1, x2, x2 + l2)
    if ox <= 0:
        return 0
    oy = interval_overlap(y1, y1 + w1, y2, y2 + w2)
    return ox * oy


def compute_support_ratio_raw(
    x: int,
    y: int,
    z: int,
    dl: int,
    dw: int,
    others: Sequence[Placement],
    skip_index: Optional[int] = None,
) -> float:
    """Compute fraction of base area supported by bin floor (z==0) or items directly below."""
    if z == 0:
        return 1.0
    base_area = dl * dw
    if base_area <= 0:
        return 0.0
    supported_area = 0
    for idx, other in enumerate(others):
        if skip_index is not None and idx == skip_index:
            continue
        if other.z + other.placed_h == z:
            supported_area += xy_overlap_area_raw(
                x, y, dl, dw, other.x, other.y, other.placed_l, other.placed_w
            )
    return min(1.0, supported_area / base_area)


def compute_loads_above(placements: Sequence[Placement]) -> List[float]:
    """Compute top-down transferred load (kg) resting on top of each placement.

    Uses proportional area distribution through the direct support graph
    processed strictly from top (highest z) to bottom (z == 0).
    """
    n = len(placements)
    loads = [0.0] * n
    if n == 0:
        return loads

    # Sort indices descending by z so upper items transfer load before lower items
    order_desc = sorted(range(n), key=lambda idx: placements[idx].z, reverse=True)
    for i in order_desc:
        pi = placements[i]
        if pi.z == 0:
            continue
        supporters: List[Tuple[int, int]] = []
        total_area = 0
        for k in range(n):
            if k == i:
                continue
            pk = placements[k]
            if pk.z + pk.placed_h == pi.z:
                area = xy_overlap_area_raw(
                    pi.x, pi.y, pi.placed_l, pi.placed_w,
                    pk.x, pk.y, pk.placed_l, pk.placed_w,
                )
                if area > 0:
                    supporters.append((k, area))
                    total_area += area
        if total_area > 0:
            total_down_weight = pi.weight_kg + loads[i]
            for k, area in supporters:
                loads[k] += total_down_weight * (area / total_area)

    return loads


def tags_conflict(
    tag_a: Optional[str],
    tag_b: Optional[str],
    cannot_link_pairs: Sequence[Tuple[str, str]],
) -> bool:
    if not tag_a or not tag_b:
        return False
    for a, b in cannot_link_pairs:
        if (tag_a == a and tag_b == b) or (tag_a == b and tag_b == a):
            return True
    return False


def can_place_item(
    item: ItemInstance,
    x: int,
    y: int,
    z: int,
    orientation: int,
    bin_type: BinType,
    existing: Sequence[Placement],
    constraints: PackingConstraints,
) -> Tuple[bool, float]:
    """Fast feasibility check for placing an item into a partially filled bin.

    Returns (is_feasible, support_ratio). Note: CoG is scored continuously and
    checked at bin completion rather than blocking the very first corner placement.
    """
    if constraints.enable_up_only and item.up_only and orientation not in (0, 1):
        return (False, 0.0)

    dl, dw, dh = get_oriented_dims(item.length, item.width, item.height, orientation)

    # 1. Boundary check
    if (
        x < 0
        or y < 0
        or z < 0
        or x + dl > bin_type.length
        or y + dw > bin_type.width
        or z + dh > bin_type.height
    ):
        return (False, 0.0)

    # 2. Weight limit check
    if constraints.enable_weight_limit:
        current_weight = sum(p.weight_kg for p in existing)
        if current_weight + item.weight_kg > bin_type.max_weight_kg + EPS:
            return (False, 0.0)

    # 3. Cannot-Link conflict check
    if constraints.enable_cannot_link and item.conflict_tag:
        for p in existing:
            if tags_conflict(item.conflict_tag, p.conflict_tag, constraints.cannot_link_pairs):
                return (False, 0.0)

    # 4. 3D non-overlap check & fragile direct-stacking check
    for p in existing:
        if boxes_overlap_3d(
            x, y, z, dl, dw, dh, p.x, p.y, p.z, p.placed_l, p.placed_w, p.placed_h
        ):
            return (False, 0.0)

        if constraints.enable_fragile_check:
            # New item cannot rest directly on a fragile item
            if p.fragile and p.z + p.placed_h == z:
                if xy_overlap_area_raw(x, y, dl, dw, p.x, p.y, p.placed_l, p.placed_w) > 0:
                    return (False, 0.0)
            # Existing item cannot rest directly on a newly inserted fragile item
            if item.fragile and z + dh == p.z:
                if xy_overlap_area_raw(x, y, dl, dw, p.x, p.y, p.placed_l, p.placed_w) > 0:
                    return (False, 0.0)

    # 5. Base support check
    support_ratio = compute_support_ratio_raw(x, y, z, dl, dw, existing)
    if constraints.enable_support_check and support_ratio + EPS < constraints.min_support_ratio:
        return (False, support_ratio)

    # 6. Load-bearing check (including cascading weight down the stack)
    if constraints.enable_load_bearing_check:
        candidate = Placement(
            instance_id=item.instance_id,
            sku_id=item.sku_id,
            name=item.name,
            x=x,
            y=y,
            z=z,
            placed_l=dl,
            placed_w=dw,
            placed_h=dh,
            orientation=orientation,
            weight_kg=item.weight_kg,
            fragile=item.fragile,
            up_only=item.up_only,
            max_load_above_kg=item.max_load_above_kg,
            must_link_group=item.must_link_group,
            conflict_tag=item.conflict_tag,
            color=item.color,
            support_ratio=support_ratio,
        )
        trial = list(existing) + [candidate]
        loads = compute_loads_above(trial)
        for p, load in zip(trial, loads):
            if p.max_load_above_kg is not None and load > p.max_load_above_kg + EPS:
                return (False, support_ratio)

    return (True, support_ratio)


def compute_cog(
    placements: Sequence[Placement],
    bin_length: int,
    bin_width: int,
    bin_height: int,
    constraints: PackingConstraints,
) -> CoGReport:
    """Compute 3D Center of Gravity and whether it falls within the safe zone."""
    total_w = sum(p.weight_kg for p in placements)
    if total_w <= 0 or len(placements) == 0:
        return CoGReport(
            x=bin_length / 2.0,
            y=bin_width / 2.0,
            z=0.0,
            dx_ratio=0.0,
            dy_ratio=0.0,
            z_ratio=0.0,
            is_within_safe_zone=True,
        )

    cx = sum(p.weight_kg * (p.x + p.placed_l / 2.0) for p in placements) / total_w
    cy = sum(p.weight_kg * (p.y + p.placed_w / 2.0) for p in placements) / total_w
    cz = sum(p.weight_kg * (p.z + p.placed_h / 2.0) for p in placements) / total_w

    dx_ratio = abs(cx - bin_length / 2.0) / bin_length
    dy_ratio = abs(cy - bin_width / 2.0) / bin_width
    z_ratio = cz / bin_height

    safe = (
        dx_ratio <= constraints.max_cog_offset_ratio + EPS
        and dy_ratio <= constraints.max_cog_offset_ratio + EPS
        and z_ratio <= constraints.max_cog_height_ratio + EPS
    )
    return CoGReport(
        x=round(cx, 2),
        y=round(cy, 2),
        z=round(cz, 2),
        dx_ratio=round(dx_ratio, 4),
        dy_ratio=round(dy_ratio, 4),
        z_ratio=round(z_ratio, 4),
        is_within_safe_zone=safe,
    )


def validate_bin_placements(
    placements: Sequence[Placement],
    bin_type: BinType,
    constraints: PackingConstraints,
) -> Tuple[List[Placement], CoGReport, BinValidationReport]:
    """Perform complete physical & business audit on a single carton's placements."""
    violations: List[str] = []
    boundary_ok = True
    no_overlap_ok = True
    orientation_ok = True
    weight_ok = True
    support_ok = True
    fragile_ok = True
    load_bearing_ok = True
    cannot_link_ok = True

    n = len(placements)
    loads = compute_loads_above(placements)
    audited: List[Placement] = []

    for i, p in enumerate(placements):
        # Boundary check
        if (
            p.x < 0
            or p.y < 0
            or p.z < 0
            or p.x + p.placed_l > bin_type.length
            or p.y + p.placed_w > bin_type.width
            or p.z + p.placed_h > bin_type.height
        ):
            boundary_ok = False
            violations.append(f"物料 {p.instance_id} 超出纸箱边界")

        # Up-only check
        if constraints.enable_up_only and p.up_only and p.orientation not in (0, 1):
            orientation_ok = False
            violations.append(f"物料 {p.instance_id} 违反立放限制 (orientation={p.orientation})")

        # Support ratio check
        sr = compute_support_ratio_raw(
            p.x, p.y, p.z, p.placed_l, p.placed_w, placements, skip_index=i
        )
        if constraints.enable_support_check and sr + EPS < constraints.min_support_ratio:
            support_ok = False
            violations.append(
                f"物料 {p.instance_id} 底面支撑率 {sr*100:.1f}% < 要求 {constraints.min_support_ratio*100:.0f}%"
            )

        # Load-bearing check
        load_above = loads[i]
        if (
            constraints.enable_load_bearing_check
            and p.max_load_above_kg is not None
            and load_above > p.max_load_above_kg + EPS
        ):
            load_bearing_ok = False
            violations.append(
                f"物料 {p.instance_id} 顶面承重 {load_above:.2f}kg > 上限 {p.max_load_above_kg:.2f}kg"
            )

        p_copy = p.model_copy()
        p_copy.support_ratio = round(sr, 4)
        p_copy.load_above_kg = round(load_above, 3)
        audited.append(p_copy)

    # Pairwise checks: 3D overlap, fragile stacking, cannot-link
    for i in range(n):
        pi = audited[i]
        for j in range(i + 1, n):
            pj = audited[j]
            if boxes_overlap_3d(
                pi.x, pi.y, pi.z, pi.placed_l, pi.placed_w, pi.placed_h,
                pj.x, pj.y, pj.z, pj.placed_l, pj.placed_w, pj.placed_h,
            ):
                no_overlap_ok = False
                violations.append(f"物料 {pi.instance_id} 与 {pj.instance_id} 发生三维重叠")

            if constraints.enable_fragile_check:
                area = xy_overlap_area_raw(
                    pi.x, pi.y, pi.placed_l, pi.placed_w,
                    pj.x, pj.y, pj.placed_l, pj.placed_w,
                )
                if area > 0:
                    if pi.fragile and pi.z + pi.placed_h == pj.z:
                        fragile_ok = False
                        violations.append(f"物料 {pj.instance_id} 堆叠在易碎品 {pi.instance_id} 上方")
                    if pj.fragile and pj.z + pj.placed_h == pi.z:
                        fragile_ok = False
                        violations.append(f"物料 {pi.instance_id} 堆叠在易碎品 {pj.instance_id} 上方")

            if constraints.enable_cannot_link and tags_conflict(
                pi.conflict_tag, pj.conflict_tag, constraints.cannot_link_pairs
            ):
                cannot_link_ok = False
                violations.append(
                    f"互斥物料 {pi.instance_id}({pi.conflict_tag}) 与 "
                    f"{pj.instance_id}({pj.conflict_tag}) 被装入同一箱"
                )

    # Weight check
    total_w = sum(p.weight_kg for p in audited)
    if constraints.enable_weight_limit and total_w > bin_type.max_weight_kg + EPS:
        weight_ok = False
        violations.append(f"单箱总重 {total_w:.2f}kg > 限重 {bin_type.max_weight_kg:.2f}kg")

    # CoG check
    cog = compute_cog(audited, bin_type.length, bin_type.width, bin_type.height, constraints)
    cog_ok = (not constraints.enable_cog_check) or cog.is_within_safe_zone
    if not cog_ok:
        violations.append(
            f"箱体重心越界 (dx={cog.dx_ratio*100:.1f}%, dy={cog.dy_ratio*100:.1f}%, "
            f"z={cog.z_ratio*100:.1f}%)"
        )

    is_feasible = all(
        [
            boundary_ok,
            no_overlap_ok,
            orientation_ok,
            weight_ok,
            support_ok,
            fragile_ok,
            load_bearing_ok,
            cog_ok,
            cannot_link_ok,
        ]
    )
    report = BinValidationReport(
        is_feasible=is_feasible,
        boundary_ok=boundary_ok,
        no_overlap_ok=no_overlap_ok,
        orientation_ok=orientation_ok,
        weight_ok=weight_ok,
        support_ok=support_ok,
        fragile_ok=fragile_ok,
        load_bearing_ok=load_bearing_ok,
        cog_ok=cog_ok,
        cannot_link_ok=cannot_link_ok,
        violations=violations,
    )
    return audited, cog, report


def build_packed_bin(
    bin_id: str,
    bin_type: BinType,
    raw_placements: Sequence[Placement],
    constraints: PackingConstraints,
    level: Literal["sku", "spu", "single"] = "single",
    locked: bool = False,
) -> PackedBin:
    """Audit placements, compute topological SOP order, and assemble PackedBin."""
    audited, cog, report = validate_bin_placements(raw_placements, bin_type, constraints)
    ordered = compute_sop_order(audited, bin_type.length, bin_type.width)

    used_vol_mm3 = sum(p.placed_l * p.placed_w * p.placed_h for p in ordered)
    total_vol_mm3 = bin_type.volume_mm3
    total_w = sum(p.weight_kg for p in ordered)

    return PackedBin(
        bin_id=bin_id,
        bin_type_id=bin_type.bin_type_id,
        bin_name=bin_type.name,
        level=level,
        length=bin_type.length,
        width=bin_type.width,
        height=bin_type.height,
        max_weight_kg=bin_type.max_weight_kg,
        cost=bin_type.cost,
        locked=locked,
        placements=ordered,
        used_volume_l=round(used_vol_mm3 / MM3_PER_LITER, 3),
        total_volume_l=round(total_vol_mm3 / MM3_PER_LITER, 3),
        volume_utilization=round(used_vol_mm3 / total_vol_mm3, 4) if total_vol_mm3 > 0 else 0.0,
        total_weight_kg=round(total_w, 3),
        weight_utilization=round(total_w / bin_type.max_weight_kg, 4)
        if bin_type.max_weight_kg > 0
        else 0.0,
        cog=cog,
        validation=report,
    )


def build_solution_summary(
    bins: Sequence[PackedBin],
    expected_instances: Sequence[ItemInstance],
    constraints: PackingConstraints,
    solve_time_ms: float,
    lower_bound: Optional[LowerBoundReport] = None,
) -> SolutionSummary:
    """Compute global KPIs, Must-Link validation, objective value, and optimality gap."""
    packed_ids: Set[str] = set()
    group_to_bins: Dict[str, Set[str]] = {}
    global_violations: List[str] = []

    for b in bins:
        for p in b.placements:
            if p.instance_id in packed_ids:
                global_violations.append(f"物料 {p.instance_id} 被重复装载")
            packed_ids.add(p.instance_id)
            if p.must_link_group:
                group_to_bins.setdefault(p.must_link_group, set()).add(b.bin_id)

    expected_ids = [inst.instance_id for inst in expected_instances]
    unpacked_ids = [iid for iid in expected_ids if iid not in packed_ids]
    if unpacked_ids:
        global_violations.append(f"存在 {len(unpacked_ids)} 件物料未能装箱")

    must_link_ok = True
    if constraints.enable_must_link:
        for grp, bin_set in group_to_bins.items():
            if len(bin_set) > 1:
                must_link_ok = False
                global_violations.append(
                    f"主配件组 {grp} 被拆分到多个纸箱: {', '.join(sorted(bin_set))}"
                )

    total_cost = sum(b.cost for b in bins)
    total_used_vol = sum(b.used_volume_l for b in bins)
    total_bin_vol = sum(b.total_volume_l for b in bins)
    total_waste_vol = max(0.0, total_bin_vol - total_used_vol)
    avg_util = (total_used_vol / total_bin_vol) if total_bin_vol > 0 else 0.0

    cog_devs = [max(b.cog.dx_ratio, b.cog.dy_ratio) for b in bins]
    max_cog_dev = max(cog_devs) if cog_devs else 0.0
    sum_cog_dev = sum(cog_devs)

    obj_val = (
        constraints.weight_cost * total_cost
        + constraints.weight_waste_volume * total_waste_vol
        + constraints.weight_cog_deviation * sum_cog_dev
    )

    gap_pct: Optional[float] = None
    if lower_bound and lower_bound.min_cost_lower_bound > 0 and not unpacked_ids:
        gap = (total_cost - lower_bound.min_cost_lower_bound) / lower_bound.min_cost_lower_bound
        gap_pct = round(max(0.0, gap * 100.0), 2)

    all_bins_feasible = all(b.validation.is_feasible for b in bins)
    all_feasible = all_bins_feasible and must_link_ok and (len(unpacked_ids) == 0)

    return SolutionSummary(
        total_bins=len(bins),
        total_items_packed=len(packed_ids),
        unpacked_item_ids=unpacked_ids,
        total_cost=round(total_cost, 2),
        total_waste_volume_l=round(total_waste_vol, 3),
        avg_volume_utilization=round(avg_util, 4),
        max_cog_offset_ratio=round(max_cog_dev, 4),
        objective_value=round(obj_val, 3),
        solve_time_ms=round(solve_time_ms, 2),
        optimality_gap_cost_pct=gap_pct,
        must_link_ok=must_link_ok,
        all_feasible=all_feasible,
        global_violations=global_violations,
    )
