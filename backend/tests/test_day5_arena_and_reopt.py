"""Day 5 backend tests: parallel /api/arena and locked-bin local /api/reoptimize."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.data.presets import build_presets
from app.main import app
from app.schemas import ItemSpec, expand_items
from app.solvers.beam_setcover import solve_beam_setcover
from app.solvers.reoptimize import solve_local_reoptimization


def test_local_reoptimize_preserves_locked_bins_exactly():
    # Use S3 (typically 4 bins) and lock the first 2 bins while inserting 2 urgent items
    s3 = next(p for p in build_presets() if p.preset_id == "s3_physics_extreme")
    instances = expand_items(s3.items)
    initial = solve_beam_setcover(instances, s3.bin_types, s3.constraints)
    assert len(initial.bins) >= 2

    locked_ids = [initial.bins[0].bin_id, initial.bins[1].bin_id]
    locked_snapshots = {
        b.bin_id: [(p.instance_id, p.x, p.y, p.z, p.placed_l, p.placed_w, p.placed_h) for p in b.placements]
        for b in initial.bins[:2]
    }

    urgent = [
        ItemSpec(
            sku_id="PWR-URG",
            name="紧急补发电源模块",
            length=180,
            width=120,
            height=80,
            weight_kg=1.8,
            quantity=1,
            color="#06b6d4",
        ),
        ItemSpec(
            sku_id="OPT-URG",
            name="紧急易碎光模块",
            length=140,
            width=100,
            height=60,
            weight_kg=0.6,
            quantity=1,
            fragile=True,
            up_only=True,
            max_load_above_kg=0.0,
            color="#f43f5e",
        ),
    ]

    resp = solve_local_reoptimization(
        current_bins=initial.bins,
        locked_bin_ids=locked_ids,
        added_items=urgent,
        removed_instance_ids=[],
        bin_types=s3.bin_types,
        constraints=s3.constraints,
        solver="beam_setcover",
    )

    sol = resp.reoptimized_solution
    assert resp.locked_bins_preserved == 2
    assert resp.baseline_full_repack_reworked_bins == len(initial.bins)
    assert resp.reworked_bins_count <= len(initial.bins) - 2
    assert sol.summary.all_feasible, sol.summary.global_violations
    assert sol.summary.total_items_packed == len(instances) + 2

    # Locked bins MUST keep exact byte-for-byte 3D placement coordinates
    new_by_id = {b.bin_id: b for b in sol.bins}
    for lid, snap in locked_snapshots.items():
        assert lid in new_by_id
        assert new_by_id[lid].locked is True
        actual = [
            (p.instance_id, p.x, p.y, p.z, p.placed_l, p.placed_w, p.placed_h)
            for p in new_by_id[lid].placements
        ]
        assert actual == snap


def test_local_reoptimize_handles_removal_and_auto_unlock():
    s1 = next(p for p in build_presets() if p.preset_id == "s1_exact_small")
    initial = solve_beam_setcover(expand_items(s1.items), s1.bin_types, s1.constraints)
    assert len(initial.bins) >= 1
    target_bin = initial.bins[0]
    removed_id = target_bin.placements[-1].instance_id  # top-most step item

    resp = solve_local_reoptimization(
        current_bins=initial.bins,
        locked_bin_ids=[target_bin.bin_id],  # locked, yet removing an item inside it
        added_items=[],
        removed_instance_ids=[removed_id],
        bin_types=s1.bin_types,
        constraints=s1.constraints,
    )
    sol = resp.reoptimized_solution
    assert sol.summary.all_feasible
    assert resp.locked_bins_preserved == 0
    assert target_bin.bin_id in sol.metadata["auto_unlocked_bins"]
    packed_ids = {p.instance_id for b in sol.bins for p in b.placements}
    assert removed_id not in packed_ids
    assert len(packed_ids) == 9


def test_api_arena_and_reoptimize_endpoints():
    client = TestClient(app)
    s1 = next(p for p in build_presets() if p.preset_id == "s1_exact_small")

    r_arena = client.post(
        "/api/arena",
        json={
            "items": [it.model_dump() for it in s1.items],
            "bin_types": [bt.model_dump() for bt in s1.bin_types],
            "constraints": s1.constraints.model_dump(),
            "solvers": ["greedy_ffd", "beam_setcover", "exact_cpsat"],
            "time_limit_sec": 3.0,
        },
    )
    assert r_arena.status_code == 200
    arena = r_arena.json()
    assert [s["solver_name"] for s in arena["solutions"]] == [
        "greedy_ffd",
        "beam_setcover",
        "exact_cpsat",
    ]
    assert arena["best_solver_name"] in ("beam_setcover", "exact_cpsat")
    assert arena["lower_bound"]["min_cost_lower_bound"] == 19.0
    assert all(s["summary"]["all_feasible"] for s in arena["solutions"])

    beam_sol = next(s for s in arena["solutions"] if s["solver_name"] == "beam_setcover")
    r_reopt = client.post(
        "/api/reoptimize",
        json={
            "current_bins": beam_sol["bins"],
            "locked_bin_ids": [beam_sol["bins"][0]["bin_id"]],
            "added_items": [
                {
                    "sku_id": "CBL-URG",
                    "name": "加急跳线",
                    "length": 160,
                    "width": 120,
                    "height": 60,
                    "weight_kg": 0.8,
                    "quantity": 1,
                }
            ],
            "removed_instance_ids": [],
            "bin_types": [bt.model_dump() for bt in s1.bin_types],
            "constraints": s1.constraints.model_dump(),
            "solver": "beam_setcover",
        },
    )
    assert r_reopt.status_code == 200
    reopt = r_reopt.json()
    assert reopt["locked_bins_preserved"] == 1
    assert reopt["new_bins_opened"] >= 1
    assert reopt["reoptimized_solution"]["summary"]["all_feasible"] is True
    assert reopt["reoptimized_solution"]["summary"]["total_items_packed"] == 11
