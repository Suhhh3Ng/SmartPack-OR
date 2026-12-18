"""Day 2 tests & benchmarks: Lower Bound, Greedy FFD, Beam+HiGHS Set Covering, and /api/solve."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.lower_bound import compute_lower_bound
from app.data.presets import build_presets
from app.main import app
from app.schemas import expand_items
from app.solvers.beam_setcover import solve_beam_setcover
from app.solvers.greedy_ffd import solve_greedy_ffd


@pytest.mark.parametrize("preset", build_presets(), ids=lambda p: p.preset_id)
def test_greedy_and_beam_setcover_on_all_presets(preset):
    instances = expand_items(preset.items)
    lb = compute_lower_bound(instances, preset.bin_types, preset.constraints)

    assert lb.min_bins_1d_milp >= 1
    assert lb.min_cost_lower_bound > 0

    sol_greedy = solve_greedy_ffd(instances, preset.bin_types, preset.constraints, lower_bound=lb)
    sol_beam = solve_beam_setcover(
        instances, preset.bin_types, preset.constraints, lower_bound=lb, time_limit_sec=3.0
    )

    # Every item must be packed and lower bound must hold mathematically
    assert len(sol_greedy.summary.unpacked_item_ids) == 0
    assert len(sol_beam.summary.unpacked_item_ids) == 0
    assert sol_greedy.summary.total_cost + 1e-6 >= lb.min_cost_lower_bound
    assert sol_beam.summary.total_cost + 1e-6 >= lb.min_cost_lower_bound
    assert sol_greedy.summary.total_bins >= lb.min_bins_1d_milp
    assert sol_beam.summary.total_bins >= lb.min_bins_1d_milp

    # Beam+MILP must pass 100% of hard geometry, physics, and business constraints
    assert sol_beam.summary.all_feasible, (
        f"Beam+MILP infeasible on {preset.preset_id}: "
        f"global={sol_beam.summary.global_violations}, "
        f"bins={[(b.bin_id, b.validation.violations) for b in sol_beam.bins if not b.validation.is_feasible]}"
    )
    assert sol_greedy.summary.must_link_ok
    assert sol_beam.summary.must_link_ok

    # Beam+MILP should achieve <= Greedy objective value (and run fast)
    assert sol_beam.summary.objective_value <= sol_greedy.summary.objective_value + 1e-3
    assert sol_beam.summary.solve_time_ms < 4500.0


def test_beam_beats_greedy_on_large_scale():
    s4 = next(p for p in build_presets() if p.preset_id == "s4_large_scale")
    instances = expand_items(s4.items)
    lb = compute_lower_bound(instances, s4.bin_types, s4.constraints)

    sol_greedy = solve_greedy_ffd(instances, s4.bin_types, s4.constraints, lower_bound=lb)
    sol_beam = solve_beam_setcover(instances, s4.bin_types, s4.constraints, lower_bound=lb)

    assert sol_beam.summary.all_feasible
    assert sol_beam.summary.total_cost <= sol_greedy.summary.total_cost
    assert sol_beam.summary.objective_value < sol_greedy.summary.objective_value
    assert sol_beam.metadata["patterns_generated"] > 10


def test_api_solve_endpoint():
    client = TestClient(app)
    s1 = next(p for p in build_presets() if p.preset_id == "s1_exact_small")
    resp = client.post(
        "/api/solve",
        json={
            "items": [it.model_dump() for it in s1.items],
            "bin_types": [bt.model_dump() for bt in s1.bin_types],
            "constraints": s1.constraints.model_dump(),
            "solver": "beam_setcover",
            "mode": "single",
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["summary"]["all_feasible"] is True
    assert data["summary"]["total_items_packed"] == 10
    assert data["lower_bound"]["min_cost_lower_bound"] > 0
