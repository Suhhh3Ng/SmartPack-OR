"""Mathematical relaxation lower bounds solved via HiGHS (scipy.optimize.milp)."""

from __future__ import annotations

import math
from typing import Dict, List, Sequence

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp

from app.core.geometry import MM3_PER_LITER, get_allowed_orientations
from app.schemas import BinType, ItemInstance, LowerBoundReport, PackingConstraints


def _bin_can_fit_item(
    bt: BinType, item: ItemInstance, constraints: PackingConstraints
) -> bool:
    if constraints.enable_weight_limit and item.weight_kg > bt.max_weight_kg + 1e-6:
        return False
    for _, dl, dw, dh in get_allowed_orientations(item, constraints.enable_up_only):
        if dl <= bt.length and dw <= bt.width and dh <= bt.height:
            return True
    return False


def _solve_1d_bin_selection_milp(
    bin_types: Sequence[BinType],
    total_vol: float,
    total_weight: float,
    required_subsets: List[List[int]],
    objective_coeffs: np.ndarray,
    enable_weight: bool,
    min_total_bins: int = 1,
) -> float | None:
    """Solve integer bin-count selection LP/MILP via HiGHS."""
    m = len(bin_types)
    if m == 0:
        return None

    rows: List[List[float]] = []
    lbs: List[float] = []
    ubs: List[float] = []

    # 0. Minimum total bins valid inequality (e.g., from Cannot-Link conflict clique)
    if min_total_bins > 1:
        rows.append([1.0] * m)
        lbs.append(float(min_total_bins))
        ubs.append(np.inf)

    # 1. Volume relaxation constraint: sum(V_t * n_t) >= total_vol
    rows.append([float(bt.volume_mm3) for bt in bin_types])
    lbs.append(float(total_vol))
    ubs.append(np.inf)

    # 2. Weight relaxation constraint: sum(W_t * n_t) >= total_weight
    if enable_weight:
        rows.append([float(bt.max_weight_kg) for bt in bin_types])
        lbs.append(float(total_weight))
        ubs.append(np.inf)

    # 3. Valid individual / Must-Link group fit inequalities: sum_{t in S} n_t >= 1
    seen_subsets = set()
    for subset in required_subsets:
        key = tuple(sorted(set(subset)))
        if not key or key in seen_subsets:
            continue
        seen_subsets.add(key)
        row = [0.0] * m
        for idx in key:
            row[idx] = 1.0
        rows.append(row)
        lbs.append(1.0)
        ubs.append(np.inf)

    A = np.array(rows, dtype=float)
    constraints = LinearConstraint(A, lb=np.array(lbs, dtype=float), ub=np.array(ubs, dtype=float))
    bounds = Bounds(
        lb=np.zeros(m, dtype=float),
        ub=np.array([float(bt.max_count) for bt in bin_types], dtype=float),
    )
    integrality = np.ones(m, dtype=int)

    res = milp(c=objective_coeffs, integrality=integrality, bounds=bounds, constraints=constraints)
    if res.success and res.fun is not None:
        return float(res.fun)
    return None


def compute_lower_bound(
    instances: Sequence[ItemInstance],
    bin_types: Sequence[BinType],
    constraints: PackingConstraints,
) -> LowerBoundReport:
    """Compute rigorous mathematical lower bounds on bin count and carton cost.

    Relaxes 3D geometry to 1D volume + weight capacity + valid single-item/group
    compatibility inequalities, solved exactly as an integer program via HiGHS.
    Every feasible 3D solution is mathematically guaranteed to have
    total_bins >= min_bins_1d_milp and total_cost >= min_cost_lower_bound.
    """
    if not instances or not bin_types:
        return LowerBoundReport(
            min_bins_volume=0,
            min_bins_weight=0,
            min_bins_1d_milp=0,
            min_cost_lower_bound=0.0,
            total_item_volume_l=0.0,
            total_item_weight_kg=0.0,
            notes="空订单",
        )

    total_vol_mm3 = sum(inst.volume_mm3 for inst in instances)
    total_weight_kg = sum(inst.weight_kg for inst in instances)

    max_bin_vol = max(bt.volume_mm3 for bt in bin_types)
    max_bin_weight = max(bt.max_weight_kg for bt in bin_types)

    min_bins_vol = max(1, math.ceil(total_vol_mm3 / max_bin_vol))
    min_bins_w = (
        max(1, math.ceil(total_weight_kg / max_bin_weight))
        if constraints.enable_weight_limit
        else 1
    )

    # Valid inequalities: each item and each Must-Link group requires at least one compatible bin
    required_subsets: List[List[int]] = []
    for inst in instances:
        compat = [idx for idx, bt in enumerate(bin_types) if _bin_can_fit_item(bt, inst, constraints)]
        if compat:
            required_subsets.append(compat)

    if constraints.enable_must_link:
        groups: Dict[str, List[ItemInstance]] = {}
        for inst in instances:
            if inst.must_link_group:
                groups.setdefault(inst.must_link_group, []).append(inst)
        for grp_items in groups.values():
            grp_vol = sum(it.volume_mm3 for it in grp_items)
            grp_w = sum(it.weight_kg for it in grp_items)
            compat = [
                idx
                for idx, bt in enumerate(bin_types)
                if bt.volume_mm3 >= grp_vol
                and (not constraints.enable_weight_limit or bt.max_weight_kg + 1e-6 >= grp_w)
                and all(_bin_can_fit_item(bt, it, constraints) for it in grp_items)
            ]
            if compat:
                required_subsets.append(compat)

    # Valid inequality from Cannot-Link pairs: if both tags appear in order, >= 2 bins required
    min_bins_conflict = 1
    if constraints.enable_cannot_link and constraints.cannot_link_pairs:
        present_tags = {inst.conflict_tag for inst in instances if inst.conflict_tag}
        for a, b in constraints.cannot_link_pairs:
            if a in present_tags and b in present_tags:
                min_bins_conflict = max(min_bins_conflict, 2)

    # Solve HiGHS MILP for minimum bin count
    min_bins_milp_val = _solve_1d_bin_selection_milp(
        bin_types=bin_types,
        total_vol=float(total_vol_mm3),
        total_weight=total_weight_kg,
        required_subsets=required_subsets,
        objective_coeffs=np.ones(len(bin_types), dtype=float),
        enable_weight=constraints.enable_weight_limit,
        min_total_bins=min_bins_conflict,
    )
    min_bins_1d = (
        int(round(min_bins_milp_val))
        if min_bins_milp_val is not None
        else max(min_bins_vol, min_bins_w, min_bins_conflict)
    )

    # Solve HiGHS MILP for minimum carton cost
    cost_coeffs = np.array([float(bt.cost) for bt in bin_types], dtype=float)
    min_cost_val = _solve_1d_bin_selection_milp(
        bin_types=bin_types,
        total_vol=float(total_vol_mm3),
        total_weight=total_weight_kg,
        required_subsets=required_subsets,
        objective_coeffs=cost_coeffs,
        enable_weight=constraints.enable_weight_limit,
        min_total_bins=min_bins_conflict,
    )
    if min_cost_val is None:
        min_cost_val = min_bins_1d * min(bt.cost for bt in bin_types)

    return LowerBoundReport(
        min_bins_volume=min_bins_vol,
        min_bins_weight=min_bins_w,
        min_bins_1d_milp=min_bins_1d,
        min_cost_lower_bound=round(min_cost_val, 2),
        total_item_volume_l=round(total_vol_mm3 / MM3_PER_LITER, 3),
        total_item_weight_kg=round(total_weight_kg, 3),
        notes="基于 HiGHS 求解体积+载重+单件/主配件可行性松弛整数规划（严格下界）",
    )
