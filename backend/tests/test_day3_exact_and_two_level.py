"""Day 3 tests: OR-Tools CP-SAT Exact 3D Solver & Huawei Two-Level (SKU -> SPU) Pipeline."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.lower_bound import compute_lower_bound
from app.data.presets import build_presets
from app.main import app
from app.schemas import expand_items
from app.solvers.exact_cpsat import solve_exact_cpsat
from app.solvers.two_level import solve_two_level


@pytest.mark.parametrize(
    "preset_id",
    ["s1_exact_small", "s2_huawei_two_level", "s3_physics_extreme", "s4_large_scale"],
)
def test_exact_cpsat_on_all_presets(preset_id: str):
    preset = next(p for p in build_presets() if p.preset_id == preset_id)
    instances = expand_items(preset.items)
    lb = compute_lower_bound(instances, preset.bin_types, preset.constraints)

    sol = solve_exact_cpsat(
        instances,
        preset.bin_types,
        preset.constraints,
        lower_bound=lb,
        time_limit_sec=3.0,
    )

    assert len(sol.summary.unpacked_item_ids) == 0
    assert sol.summary.all_feasible, (
        f"CP-SAT infeasible on {preset_id}: "
        f"global={sol.summary.global_violations}, "
        f"bins={[(b.bin_id, b.validation.violations) for b in sol.bins if not b.validation.is_feasible]}"
    )
    assert sol.summary.total_cost + 1e-6 >= lb.min_cost_lower_bound
    assert sol.summary.total_bins >= lb.min_bins_1d_milp


def test_exact_cpsat_proves_optimality_on_s1():
    s1 = next(p for p in build_presets() if p.preset_id == "s1_exact_small")
    instances = expand_items(s1.items)
    lb = compute_lower_bound(instances, s1.bin_types, s1.constraints)

    sol = solve_exact_cpsat(instances, s1.bin_types, s1.constraints, lb, time_limit_sec=4.0)
    assert sol.summary.all_feasible
    assert sol.summary.total_bins == 1
    assert sol.summary.total_cost == pytest.approx(lb.min_cost_lower_bound)
    assert sol.summary.optimality_gap_cost_pct == pytest.approx(0.0)
    assert sol.metadata.get("formulation") == "monolithic_exact_cpsat"


def test_two_level_huawei_s2_pipeline():
    s2 = next(p for p in build_presets() if p.preset_id == "s2_huawei_two_level")
    instances = expand_items(s2.items)

    sol = solve_two_level(
        instances=instances,
        bin_types=s2.bin_types,
        constraints=s2.constraints,
        solver="beam_setcover",
        time_limit_sec=3.0,
    )

    assert sol.mode == "two_level"
    assert sol.stage1_sku_bins is not None
    assert len(sol.stage1_sku_bins) >= 3  # 3 SKU kits (A, B, C)
    assert len(sol.bins) >= 1  # Stage 2 SPU master cartons
    assert sol.summary.all_feasible, sol.summary.global_violations

    # Verify every original item is accounted for across Stage 1 SKU bins
    stage1_items = [p.instance_id for b in sol.stage1_sku_bins for p in b.placements]
    assert len(stage1_items) == len(instances)

    # Verify every Stage 1 SKU bin is packed into Stage 2 SPU bins with children_summary
    stage2_sku_ids = [p.instance_id for b in sol.bins for p in b.placements]
    assert set(stage2_sku_ids) == {b.bin_id for b in sol.stage1_sku_bins}
    for spu_bin in sol.bins:
        assert spu_bin.level == "spu"
        assert spu_bin.validation.is_feasible, spu_bin.validation.violations
        for p in spu_bin.placements:
            assert p.children_summary and len(p.children_summary) > 0


def test_api_solve_exact_and_two_level():
    client = TestClient(app)
    s1 = next(p for p in build_presets() if p.preset_id == "s1_exact_small")
    r1 = client.post(
        "/api/solve",
        json={
            "items": [it.model_dump() for it in s1.items],
            "bin_types": [bt.model_dump() for bt in s1.bin_types],
            "constraints": s1.constraints.model_dump(),
            "solver": "exact_cpsat",
            "mode": "single",
            "time_limit_sec": 3.0,
        },
    )
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["solver_name"] == "exact_cpsat"
    assert d1["summary"]["all_feasible"] is True

    s2 = next(p for p in build_presets() if p.preset_id == "s2_huawei_two_level")
    r2 = client.post(
        "/api/solve",
        json={
            "items": [it.model_dump() for it in s2.items],
            "bin_types": [bt.model_dump() for bt in s2.bin_types],
            "constraints": s2.constraints.model_dump(),
            "solver": "beam_setcover",
            "mode": "two_level",
            "time_limit_sec": 3.0,
        },
    )
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["mode"] == "two_level"
    assert d2["stage1_sku_bins"] is not None and len(d2["stage1_sku_bins"]) >= 3
    assert d2["summary"]["all_feasible"] is True
