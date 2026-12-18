"""Fast 3D Extreme-Point (EP) constructive kernel with physics & CoG optimization."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Set, Tuple

from app.core.geometry import (
    EPS,
    MM3_PER_LITER,
    boxes_overlap_3d,
    get_allowed_orientations,
    tags_conflict,
    xy_overlap_area_raw,
)
from app.schemas import BinType, ItemInstance, PackingConstraints, Placement


@dataclass(slots=True)
class FastBox:
    """Lightweight mutable placement representation for inner solver loops."""

    item: ItemInstance
    x: int
    y: int
    z: int
    dl: int
    dw: int
    dh: int
    orientation: int
    support_ratio: float

    def to_placement(self) -> Placement:
        it = self.item
        return Placement(
            instance_id=it.instance_id,
            sku_id=it.sku_id,
            name=it.name,
            x=self.x,
            y=self.y,
            z=self.z,
            placed_l=self.dl,
            placed_w=self.dw,
            placed_h=self.dh,
            orientation=self.orientation,
            weight_kg=it.weight_kg,
            fragile=it.fragile,
            up_only=it.up_only,
            max_load_above_kg=it.max_load_above_kg,
            must_link_group=it.must_link_group,
            conflict_tag=it.conflict_tag,
            color=it.color,
            support_ratio=round(self.support_ratio, 4),
            children_summary=it.children_summary,
        )


@dataclass(slots=True)
class PackingUnit:
    """Atomic unit of items (either a singleton or a Must-Link SBOM group)."""

    unit_id: int
    items: List[ItemInstance]
    total_vol: int
    total_weight: float
    max_dim: int
    base_area_hint: int
    has_fragile: bool
    conflict_tags: Tuple[str, ...]
    must_link_group: Optional[str]


def build_packing_units(
    instances: Sequence[ItemInstance],
    constraints: PackingConstraints,
) -> List[PackingUnit]:
    """Group items into atomic units respecting Must-Link constraints."""
    units_raw: List[Tuple[Optional[str], List[ItemInstance]]] = []
    if constraints.enable_must_link:
        grouped: Dict[str, List[ItemInstance]] = {}
        group_order: List[str] = []
        singles: List[ItemInstance] = []
        for inst in instances:
            if inst.must_link_group:
                if inst.must_link_group not in grouped:
                    grouped[inst.must_link_group] = []
                    group_order.append(inst.must_link_group)
                grouped[inst.must_link_group].append(inst)
            else:
                singles.append(inst)
        for g in group_order:
            units_raw.append((g, grouped[g]))
        for s in singles:
            units_raw.append((None, [s]))
    else:
        for inst in instances:
            units_raw.append((None, [inst]))

    units: List[PackingUnit] = []
    for uid, (grp, items) in enumerate(units_raw):
        # Order within a Must-Link group: non-fragile heavy sturdy bases first, fragile last
        ordered_items = sorted(
            items,
            key=lambda it: (
                1 if it.fragile else 0,
                -(it.max_load_above_kg if it.max_load_above_kg is not None else 999.0),
                -it.weight_kg,
                -it.volume_mm3,
                it.instance_id,
            ),
        )
        total_vol = sum(it.volume_mm3 for it in ordered_items)
        total_w = sum(it.weight_kg for it in ordered_items)
        max_dim = max(max(it.length, it.width, it.height) for it in ordered_items)
        base_area = max(it.length * it.width for it in ordered_items)
        has_fragile = any(it.fragile for it in ordered_items)
        tags = tuple(sorted({it.conflict_tag for it in ordered_items if it.conflict_tag}))
        units.append(
            PackingUnit(
                unit_id=uid,
                items=ordered_items,
                total_vol=total_vol,
                total_weight=total_w,
                max_dim=max_dim,
                base_area_hint=base_area,
                has_fragile=has_fragile,
                conflict_tags=tags,
                must_link_group=grp,
            )
        )
    return units


def fast_loads_above(boxes: Sequence[FastBox]) -> List[float]:
    """Top-down load transfer indexed by top-plane height for fast O(n * avg_layer) lookup."""
    n = len(boxes)
    loads = [0.0] * n
    if n <= 1:
        return loads

    by_top_z: Dict[int, List[int]] = {}
    for k, bk in enumerate(boxes):
        by_top_z.setdefault(bk.z + bk.dh, []).append(k)

    order_desc = sorted(range(n), key=lambda idx: boxes[idx].z, reverse=True)
    for i in order_desc:
        bi = boxes[i]
        if bi.z == 0:
            continue
        cands = by_top_z.get(bi.z)
        if not cands:
            continue
        supporters: List[Tuple[int, int]] = []
        total_area = 0
        for k in cands:
            if k == i:
                continue
            bk = boxes[k]
            area = xy_overlap_area_raw(
                bi.x, bi.y, bi.dl, bi.dw, bk.x, bk.y, bk.dl, bk.dw
            )
            if area > 0:
                supporters.append((k, area))
                total_area += area
        if total_area > 0:
            down_w = bi.item.weight_kg + loads[i]
            for k, area in supporters:
                loads[k] += down_w * (area / total_area)
    return loads


def fast_can_place(
    item: ItemInstance,
    x: int,
    y: int,
    z: int,
    dl: int,
    dw: int,
    dh: int,
    orientation: int,
    bin_type: BinType,
    boxes: Sequence[FastBox],
    current_weight: float,
    constraints: PackingConstraints,
) -> Tuple[bool, float]:
    """Fast physics & business feasibility check for candidate (x, y, z, orientation)."""
    if (
        x < 0
        or y < 0
        or z < 0
        or x + dl > bin_type.length
        or y + dw > bin_type.width
        or z + dh > bin_type.height
    ):
        return (False, 0.0)

    if constraints.enable_weight_limit and current_weight + item.weight_kg > bin_type.max_weight_kg + EPS:
        return (False, 0.0)

    if constraints.enable_cannot_link and item.conflict_tag:
        for b in boxes:
            if tags_conflict(item.conflict_tag, b.item.conflict_tag, constraints.cannot_link_pairs):
                return (False, 0.0)

    supported_area = 0
    for b in boxes:
        if boxes_overlap_3d(x, y, z, dl, dw, dh, b.x, b.y, b.z, b.dl, b.dw, b.dh):
            return (False, 0.0)

        if z > 0 and b.z + b.dh == z:
            area = xy_overlap_area_raw(x, y, dl, dw, b.x, b.y, b.dl, b.dw)
            if area > 0:
                if constraints.enable_fragile_check and b.item.fragile:
                    return (False, 0.0)
                supported_area += area
        elif constraints.enable_fragile_check and item.fragile and z + dh == b.z:
            if xy_overlap_area_raw(x, y, dl, dw, b.x, b.y, b.dl, b.dw) > 0:
                return (False, 0.0)

    support_ratio = 1.0 if z == 0 else min(1.0, supported_area / (dl * dw))
    if constraints.enable_support_check and support_ratio + EPS < constraints.min_support_ratio:
        return (False, support_ratio)

    if constraints.enable_load_bearing_check and z > 0:
        cand = FastBox(item, x, y, z, dl, dw, dh, orientation, support_ratio)
        trial = list(boxes) + [cand]
        loads = fast_loads_above(trial)
        for idx, b in enumerate(trial):
            max_load = b.item.max_load_above_kg
            if max_load is not None and loads[idx] > max_load + EPS:
                return (False, support_ratio)

    return (True, support_ratio)


def compute_contact_score(
    x: int,
    y: int,
    z: int,
    dl: int,
    dw: int,
    dh: int,
    bin_type: BinType,
    boxes: Sequence[FastBox],
) -> float:
    """Measure surface area touching carton walls, floor, or neighbor boxes (higher = tighter)."""
    contact = 0.0
    if z == 0:
        contact += dl * dw
    if x == 0 or x + dl == bin_type.length:
        contact += dw * dh
    if y == 0 or y + dw == bin_type.width:
        contact += dl * dh

    for b in boxes:
        # Touching along X
        if x + dl == b.x or b.x + b.dl == x:
            oy = max(0, min(y + dw, b.y + b.dw) - max(y, b.y))
            oz = max(0, min(z + dh, b.z + b.dh) - max(z, b.z))
            contact += oy * oz
        # Touching along Y
        if y + dw == b.y or b.y + b.dw == y:
            ox = max(0, min(x + dl, b.x + b.dl) - max(x, b.x))
            oz = max(0, min(z + dh, b.z + b.dh) - max(z, b.z))
            contact += ox * oz
        # Touching along Z
        if z == b.z + b.dh or b.z == z + dh:
            ox = max(0, min(x + dl, b.x + b.dl) - max(x, b.x))
            oy = max(0, min(y + dw, b.y + b.dw) - max(y, b.y))
            contact += ox * oy

    total_surface = 2.0 * (dl * dw + dl * dh + dw * dh)
    return contact / total_surface if total_surface > 0 else 0.0


def generate_extreme_points(
    boxes: Sequence[FastBox],
    bin_type: BinType,
    include_wall_mirrors: bool = False,
    cand_dims: Optional[Tuple[int, int]] = None,
) -> List[Tuple[int, int, int]]:
    """Generate sorted deduplicated candidate 3D Extreme Points."""
    if not boxes:
        pts: Set[Tuple[int, int, int]] = {(0, 0, 0)}
        if include_wall_mirrors and cand_dims:
            dl, dw = cand_dims
            if dl <= bin_type.length and dw <= bin_type.width:
                pts.add(((bin_type.length - dl) // 2, (bin_type.width - dw) // 2, 0))
        return sorted(pts, key=lambda p: (p[2], p[1], p[0]))

    pts = {(0, 0, 0)}
    for b in boxes:
        bx_end = b.x + b.dl
        by_end = b.y + b.dw
        bz_end = b.z + b.dh

        # Direct corner projections
        if bx_end < bin_type.length:
            pts.add((bx_end, b.y, b.z))
            pts.add((bx_end, b.y, 0))
            pts.add((bx_end, 0, b.z))
        if by_end < bin_type.width:
            pts.add((b.x, by_end, b.z))
            pts.add((b.x, by_end, 0))
            pts.add((0, by_end, b.z))
        if bz_end < bin_type.height:
            pts.add((b.x, b.y, bz_end))
            pts.add((0, b.y, bz_end))
            pts.add((b.x, 0, bz_end))

        # Project down onto top surfaces of lower boxes
        for other in boxes:
            oz_end = other.z + other.dh
            if oz_end < b.z and oz_end < bin_type.height:
                if bx_end < bin_type.length:
                    pts.add((bx_end, b.y, oz_end))
                if by_end < bin_type.width:
                    pts.add((b.x, by_end, oz_end))

    # Optional opposite-wall anchors for CoG balancing
    if include_wall_mirrors and cand_dims:
        dl, dw = cand_dims
        if dl <= bin_type.length and dw <= bin_type.width:
            pts.add((bin_type.length - dl, 0, 0))
            pts.add((0, bin_type.width - dw, 0))
            pts.add((bin_type.length - dl, bin_type.width - dw, 0))
            pts.add(((bin_type.length - dl) // 2, (bin_type.width - dw) // 2, 0))

    # Filter out points strictly inside an existing box or on boundary edge
    valid: List[Tuple[int, int, int]] = []
    for px, py, pz in pts:
        if px < 0 or py < 0 or pz < 0:
            continue
        if px >= bin_type.length or py >= bin_type.width or pz >= bin_type.height:
            continue
        inside = False
        for b in boxes:
            if b.x <= px < b.x + b.dl and b.y <= py < b.y + b.dw and b.z <= pz < b.z + b.dh:
                inside = True
                break
        if not inside:
            valid.append((px, py, pz))

    valid.sort(key=lambda p: (p[2], p[1], p[0]))
    if len(valid) > 48:
        valid = valid[:48]
    return valid


def compute_fast_cog(boxes: Sequence[FastBox], bin_type: BinType) -> Tuple[float, float, float, float, float, float]:
    """Return (cx, cy, cz, dx_ratio, dy_ratio, z_ratio)."""
    total_w = sum(b.item.weight_kg for b in boxes)
    if total_w <= 0:
        return (bin_type.length / 2.0, bin_type.width / 2.0, 0.0, 0.0, 0.0, 0.0)
    cx = sum(b.item.weight_kg * (b.x + b.dl / 2.0) for b in boxes) / total_w
    cy = sum(b.item.weight_kg * (b.y + b.dw / 2.0) for b in boxes) / total_w
    cz = sum(b.item.weight_kg * (b.z + b.dh / 2.0) for b in boxes) / total_w
    dx = abs(cx - bin_type.length / 2.0) / bin_type.length
    dy = abs(cy - bin_type.width / 2.0) / bin_type.width
    zr = cz / bin_type.height
    return (cx, cy, cz, dx, dy, zr)


def recenter_boxes(boxes: List[FastBox], bin_type: BinType) -> List[FastBox]:
    """Rigidly translate the packed assembly in XY to pull CoG toward carton center.

    Preserves 100% of pairwise non-overlapping, support ratios, fragile, and
    load-bearing relationships while improving CoG stability.
    """
    if not boxes:
        return boxes
    min_x = min(b.x for b in boxes)
    max_x = max(b.x + b.dl for b in boxes)
    min_y = min(b.y for b in boxes)
    max_y = max(b.y + b.dw for b in boxes)

    cx, cy, _, _, _, _ = compute_fast_cog(boxes, bin_type)
    ideal_dx = int(round(bin_type.length / 2.0 - cx))
    ideal_dy = int(round(bin_type.width / 2.0 - cy))

    shift_x = max(-min_x, min(bin_type.length - max_x, ideal_dx))
    shift_y = max(-min_y, min(bin_type.width - max_y, ideal_dy))

    if shift_x == 0 and shift_y == 0:
        return boxes

    return [
        FastBox(
            item=b.item,
            x=b.x + shift_x,
            y=b.y + shift_y,
            z=b.z,
            dl=b.dl,
            dw=b.dw,
            dh=b.dh,
            orientation=b.orientation,
            support_ratio=b.support_ratio,
        )
        for b in boxes
    ]


def rebalance_cog_floor_items(
    boxes: List[FastBox],
    bin_type: BinType,
    constraints: PackingConstraints,
) -> List[FastBox]:
    """If CoG is still slightly off-center after rigid recentering, slide unblocked
    floor stacks slightly toward the lighter side while preserving all physics."""
    result = recenter_boxes(boxes, bin_type)
    if not result or not constraints.enable_cog_check:
        return result

    for _ in range(4):
        cx, cy, _, dx_r, dy_r, _ = compute_fast_cog(result, bin_type)
        if (
            dx_r <= constraints.max_cog_offset_ratio + EPS
            and dy_r <= constraints.max_cog_offset_ratio + EPS
        ):
            break

        # Find items on floor with nothing resting on top of them
        supported_indices: Set[int] = set()
        for i, bi in enumerate(result):
            if bi.z == 0:
                continue
            for k, bk in enumerate(result):
                if k != i and bk.z + bk.dh == bi.z:
                    if xy_overlap_area_raw(bi.x, bi.y, bi.dl, bi.dw, bk.x, bk.y, bk.dl, bk.dw) > 0:
                        supported_indices.add(k)

        improved = False
        # Try sliding individual unblocked floor items along the most off-center axis
        for axis in ("x", "y"):
            cx, cy, _, dx_r, dy_r, _ = compute_fast_cog(result, bin_type)
            target_delta = (bin_type.length / 2.0 - cx) if axis == "x" else (bin_type.width / 2.0 - cy)
            if abs(target_delta) < 1.0:
                continue
            direction = 1 if target_delta > 0 else -1
            # Prefer heaviest movable floor items
            candidates = [
                idx for idx, b in enumerate(result) if b.z == 0 and idx not in supported_indices
            ]
            candidates.sort(key=lambda idx: result[idx].item.weight_kg, reverse=True)
            for idx in candidates:
                b = result[idx]
                others = [result[j] for j in range(len(result)) if j != idx]
                # Determine max feasible slide distance in `direction`
                if axis == "x":
                    limit = (bin_type.length - (b.x + b.dl)) if direction > 0 else b.x
                    for o in others:
                        if (
                            max(0, min(b.y + b.dw, o.y + o.dw) - max(b.y, o.y)) > 0
                            and max(0, min(b.z + b.dh, o.z + o.dh) - max(b.z, o.z)) > 0
                        ):
                            if direction > 0 and o.x >= b.x + b.dl:
                                limit = min(limit, o.x - (b.x + b.dl))
                            elif direction < 0 and o.x + o.dl <= b.x:
                                limit = min(limit, b.x - (o.x + o.dl))
                    if limit <= 0:
                        continue
                    total_w = sum(x.item.weight_kg for x in result)
                    needed = int(round(abs(target_delta) * total_w / b.item.weight_kg))
                    step = min(limit, max(1, needed))
                    result[idx] = FastBox(
                        b.item, b.x + direction * step, b.y, b.z, b.dl, b.dw, b.dh, b.orientation, b.support_ratio
                    )
                    improved = True
                    break
                else:
                    limit = (bin_type.width - (b.y + b.dw)) if direction > 0 else b.y
                    for o in others:
                        if (
                            max(0, min(b.x + b.dl, o.x + o.dl) - max(b.x, o.x)) > 0
                            and max(0, min(b.z + b.dh, o.z + o.dh) - max(b.z, o.z)) > 0
                        ):
                            if direction > 0 and o.y >= b.y + b.dw:
                                limit = min(limit, o.y - (b.y + b.dw))
                            elif direction < 0 and o.y + o.dw <= b.y:
                                limit = min(limit, b.y - (o.y + o.dw))
                    if limit <= 0:
                        continue
                    total_w = sum(x.item.weight_kg for x in result)
                    needed = int(round(abs(target_delta) * total_w / b.item.weight_kg))
                    step = min(limit, max(1, needed))
                    result[idx] = FastBox(
                        b.item, b.x, b.y + direction * step, b.z, b.dl, b.dw, b.dh, b.orientation, b.support_ratio
                    )
                    improved = True
                    break
        result = recenter_boxes(result, bin_type)
        if not improved:
            break

    return result


def try_shrink_bin_type(
    boxes: List[FastBox],
    current_bt: BinType,
    candidate_bin_types: Sequence[BinType],
    constraints: PackingConstraints,
) -> Tuple[BinType, List[FastBox]]:
    """If packed boxes fit tightly into a cheaper carton type, downsize to save cost & waste."""
    if not boxes:
        return (current_bt, boxes)

    min_x = min(b.x for b in boxes)
    max_x = max(b.x + b.dl for b in boxes)
    min_y = min(b.y for b in boxes)
    max_y = max(b.y + b.dw for b in boxes)
    max_z = max(b.z + b.dh for b in boxes)

    span_x = max_x - min_x
    span_y = max_y - min_y
    total_w = sum(b.item.weight_kg for b in boxes)

    # Shift to origin (0, 0, z)
    normalized = [
        FastBox(
            b.item, b.x - min_x, b.y - min_y, b.z, b.dl, b.dw, b.dh, b.orientation, b.support_ratio
        )
        for b in boxes
    ]

    best_bt = current_bt
    best_boxes = rebalance_cog_floor_items(boxes, current_bt, constraints)
    best_score = single_bin_objective(best_boxes, best_bt, constraints)

    for bt in candidate_bin_types:
        if bt.bin_type_id == current_bt.bin_type_id:
            continue
        if constraints.enable_weight_limit and total_w > bt.max_weight_kg + EPS:
            continue
        if span_x <= bt.length and span_y <= bt.width and max_z <= bt.height:
            shifted = rebalance_cog_floor_items(normalized, bt, constraints)
            score = single_bin_objective(shifted, bt, constraints)
            if score + 1e-6 < best_score:
                best_bt = bt
                best_boxes = shifted
                best_score = score

    return (best_bt, best_boxes)


def single_bin_objective(
    boxes: Sequence[FastBox],
    bin_type: BinType,
    constraints: PackingConstraints,
) -> float:
    """Compute exact single-bin objective contribution matching global multi-objective."""
    used_vol = sum(b.dl * b.dw * b.dh for b in boxes)
    waste_vol_l = max(0.0, (bin_type.volume_mm3 - used_vol) / MM3_PER_LITER)
    _, _, _, dx_r, dy_r, z_r = compute_fast_cog(boxes, bin_type)
    cog_dev = max(dx_r, dy_r)
    cog_penalty = 0.0
    if constraints.enable_cog_check:
        if dx_r > constraints.max_cog_offset_ratio + EPS:
            cog_penalty += 500.0 * (dx_r - constraints.max_cog_offset_ratio)
        if dy_r > constraints.max_cog_offset_ratio + EPS:
            cog_penalty += 500.0 * (dy_r - constraints.max_cog_offset_ratio)
        if z_r > constraints.max_cog_height_ratio + EPS:
            cog_penalty += 500.0 * (z_r - constraints.max_cog_height_ratio)
    return (
        constraints.weight_cost * bin_type.cost
        + constraints.weight_waste_volume * waste_vol_l
        + constraints.weight_cog_deviation * cog_dev
        + cog_penalty
    )


def place_item_best_ep(
    item: ItemInstance,
    bin_type: BinType,
    boxes: Sequence[FastBox],
    constraints: PackingConstraints,
    strategy: str = "compact",
    use_cog_anchors: bool = False,
) -> Optional[FastBox]:
    """Find the best feasible Extreme Point & orientation for one item in a bin."""
    current_weight = sum(b.item.weight_kg for b in boxes)
    orientations = get_allowed_orientations(item, constraints.enable_up_only)

    # Pre-generate base extreme points once
    base_eps = generate_extreme_points(boxes, bin_type, include_wall_mirrors=False)
    best_cand: Optional[FastBox] = None
    best_score = float("inf")

    # Precompute current weighted center for CoG pull
    cur_wx = sum(b.item.weight_kg * (b.x + b.dl / 2.0) for b in boxes)
    cur_wy = sum(b.item.weight_kg * (b.y + b.dw / 2.0) for b in boxes)
    new_total_w = current_weight + item.weight_kg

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
            ok, sr = fast_can_place(
                item, px, py, pz, dl, dw, dh, orient, bin_type, boxes, current_weight, constraints
            )
            if not ok:
                continue

            if strategy == "first_fit":
                # Pure classic First-Fit: lowest z, then smallest y, then smallest x
                score = pz * 1_000_000.0 + py * 1_000.0 + px
            else:
                contact = compute_contact_score(px, py, pz, dl, dw, dh, bin_type, boxes)
                new_cx = (cur_wx + item.weight_kg * (px + dl / 2.0)) / new_total_w
                new_cy = (cur_wy + item.weight_kg * (py + dw / 2.0)) / new_total_w
                cog_dx = abs(new_cx - bin_type.length / 2.0) / bin_type.length
                cog_dy = abs(new_cy - bin_type.width / 2.0) / bin_type.width
                top_z = (pz + dh) / bin_type.height

                if strategy == "cog_balanced":
                    score = (
                        1.8 * (pz / bin_type.height)
                        + 1.0 * top_z
                        + 2.4 * (cog_dx + cog_dy)
                        - 1.6 * contact
                        - 0.6 * sr
                    )
                elif strategy == "layer_flat":
                    # Strongly prefer low flat profiles to create clean supporting shelves
                    score = (
                        2.8 * top_z
                        + 1.2 * (pz / bin_type.height)
                        - 1.8 * contact
                        + 0.7 * (cog_dx + cog_dy)
                    )
                else:
                    # "compact" default: tight contact + low Z + mild CoG pull
                    score = (
                        1.8 * (pz / bin_type.height)
                        + 0.8 * top_z
                        - 2.2 * contact
                        + 0.9 * (cog_dx + cog_dy)
                        - 0.5 * sr
                    )

            if score < best_score:
                best_score = score
                best_cand = FastBox(item, px, py, pz, dl, dw, dh, orient, sr)
                if strategy == "first_fit":
                    # In pure first_fit with sorted EPs, first floor hit is immediate
                    if pz == 0 and px == 0 and py == 0:
                        return best_cand

    return best_cand


def try_place_unit_in_bin(
    unit: PackingUnit,
    bin_type: BinType,
    boxes: Sequence[FastBox],
    constraints: PackingConstraints,
    strategy: str = "compact",
    use_cog_anchors: bool = False,
) -> Optional[List[FastBox]]:
    """Atomically place all items of a PackingUnit into a bin (all-or-nothing)."""
    # Fast reject on aggregate volume, weight, and cannot-link
    used_vol = sum(b.dl * b.dw * b.dh for b in boxes)
    if used_vol + unit.total_vol > bin_type.volume_mm3:
        return None
    cur_w = sum(b.item.weight_kg for b in boxes)
    if constraints.enable_weight_limit and cur_w + unit.total_weight > bin_type.max_weight_kg + EPS:
        return None
    if constraints.enable_cannot_link and unit.conflict_tags:
        for b in boxes:
            for tag in unit.conflict_tags:
                if tags_conflict(tag, b.item.conflict_tag, constraints.cannot_link_pairs):
                    return None

    trial = list(boxes)
    for it in unit.items:
        placed = place_item_best_ep(
            it, bin_type, trial, constraints, strategy=strategy, use_cog_anchors=use_cog_anchors
        )
        if placed is None:
            return None
        trial.append(placed)
    return trial
