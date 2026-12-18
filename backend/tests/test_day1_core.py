"""Day 1 unit tests for schemas, presets, 3D physics validator, SOP topological sort, and API."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.geometry import (
    boxes_overlap_3d,
    build_packed_bin,
    build_solution_summary,
    can_place_item,
    compute_loads_above,
    get_allowed_orientations,
)
from app.core.sop_order import compute_sop_order
from app.data.presets import build_presets
from app.main import app
from app.schemas import (
    BinType,
    ItemInstance,
    PackingConstraints,
    Placement,
    expand_items,
)


def _sample_bin() -> BinType:
    return BinType(
        bin_type_id="BOX-M",
        name="M号通用中箱",
        length=400,
        width=300,
        height=300,
        max_weight_kg=20.0,
        cost=15.0,
    )


def _make_placement(
    iid: str,
    x: int,
    y: int,
    z: int,
    l: int,
    w: int,
    h: int,
    weight_kg: float = 2.0,
    orientation: int = 0,
    fragile: bool = False,
    up_only: bool = False,
    max_load_above_kg: float | None = None,
    must_link_group: str | None = None,
    conflict_tag: str | None = None,
) -> Placement:
    return Placement(
        instance_id=iid,
        sku_id=iid.split("#")[0],
        name=f"物料-{iid}",
        x=x,
        y=y,
        z=z,
        placed_l=l,
        placed_w=w,
        placed_h=h,
        orientation=orientation,
        weight_kg=weight_kg,
        fragile=fragile,
        up_only=up_only,
        max_load_above_kg=max_load_above_kg,
        must_link_group=must_link_group,
        conflict_tag=conflict_tag,
    )


def test_presets_integrity():
    presets = build_presets()
    assert len(presets) == 4
    expected_counts = {
        "s1_exact_small": 10,
        "s2_huawei_two_level": 18,
        "s3_physics_extreme": 14,
        "s4_large_scale": 64,
    }
    for p in presets:
        instances = expand_items(p.items)
        assert len(instances) == expected_counts[p.preset_id]
        # Every item must individually fit inside at least one available bin type
        for inst in instances:
            fits_any = False
            for bt in p.bin_types:
                if inst.weight_kg > bt.max_weight_kg:
                    continue
                for _, dl, dw, dh in get_allowed_orientations(inst, p.constraints.enable_up_only):
                    if dl <= bt.length and dw <= bt.width and dh <= bt.height:
                        fits_any = True
                        break
                if fits_any:
                    break
            assert fits_any, f"Item {inst.instance_id} in {p.preset_id} fits no bin!"


def test_orientations_and_overlap():
    item = ItemInstance(
        instance_id="A1",
        sku_id="A",
        name="Test",
        length=200,
        width=150,
        height=100,
        weight_kg=1.0,
        up_only=True,
    )
    assert len(get_allowed_orientations(item, enable_up_only=True)) == 2
    assert len(get_allowed_orientations(item, enable_up_only=False)) == 6

    cube = item.model_copy(update={"length": 100, "width": 100, "height": 100, "up_only": False})
    assert len(get_allowed_orientations(cube, enable_up_only=False)) == 1

    # Touching faces should NOT overlap
    assert not boxes_overlap_3d(0, 0, 0, 100, 100, 100, 100, 0, 0, 100, 100, 100)
    assert not boxes_overlap_3d(0, 0, 0, 100, 100, 100, 0, 0, 100, 100, 100, 100)
    # 1mm intersection MUST overlap
    assert boxes_overlap_3d(0, 0, 0, 100, 100, 100, 99, 0, 0, 100, 100, 100)


def test_support_and_load_transfer_bridged_stack():
    bt = _sample_bin()
    constraints = PackingConstraints(
        min_support_ratio=0.75,
        max_cog_offset_ratio=0.20,
        max_cog_height_ratio=0.70,
    )
    # Two bottom supports side-by-side covering x=[0..400], y=[0..300], z=[0..100]
    p1 = _make_placement("B1", 0, 0, 0, 200, 300, 100, weight_kg=5.0, max_load_above_kg=10.0)
    p2 = _make_placement("B2", 200, 0, 0, 200, 300, 100, weight_kg=5.0, max_load_above_kg=10.0)
    # Middle box bridges 50% on B1 and 50% on B2: x=[100..300], y=[0..300], z=[100..200]
    p3 = _make_placement("M1", 100, 0, 100, 200, 300, 100, weight_kg=4.0, max_load_above_kg=5.0)
    # Top fragile box centered on M1: x=[150..250], y=[50..250], z=[200..260]
    p4 = _make_placement("T1", 150, 50, 200, 100, 200, 60, weight_kg=2.0, fragile=True, max_load_above_kg=0.0)

    # Deliberately pass shuffled order to also verify topological SOP sorting
    packed = build_packed_bin("BIN-01", bt, [p4, p3, p2, p1], constraints)

    assert packed.validation.is_feasible, packed.validation.violations
    by_id = {p.instance_id: p for p in packed.placements}
    assert by_id["M1"].support_ratio == pytest.approx(1.0)
    assert by_id["T1"].support_ratio == pytest.approx(1.0)
    # T1 (2kg) transfers to M1 -> M1 total downward is 4 + 2 = 6kg -> split 50/50 = 3kg each to B1, B2
    assert by_id["T1"].load_above_kg == pytest.approx(0.0)
    assert by_id["M1"].load_above_kg == pytest.approx(2.0)
    assert by_id["B1"].load_above_kg == pytest.approx(3.0)
    assert by_id["B2"].load_above_kg == pytest.approx(3.0)
    # CoG is perfectly centered in X and Y
    assert packed.cog.dx_ratio == pytest.approx(0.0)
    assert packed.cog.dy_ratio == pytest.approx(0.0)
    assert packed.cog.is_within_safe_zone is True

    # Topological SOP invariant: B1, B2 before M1, and M1 before T1
    assert by_id["B1"].step_order < by_id["M1"].step_order
    assert by_id["B2"].step_order < by_id["M1"].step_order
    assert by_id["M1"].step_order < by_id["T1"].step_order
    assert all("第 " in p.sop_instruction for p in packed.placements)


def test_physics_violations_detected():
    bt = _sample_bin()
    constraints = PackingConstraints(
        min_support_ratio=0.75,
        max_cog_offset_ratio=0.15,
        cannot_link_pairs=[("battery", "glass")],
    )

    # 1. Floating item & fragile crushed & cannot-link conflict & off-center CoG
    fragile_base = _make_placement(
        "F1", 0, 0, 0, 100, 100, 100, weight_kg=12.0, fragile=True, conflict_tag="glass"
    )
    heavy_top = _make_placement(
        "H1", 0, 0, 100, 100, 100, 100, weight_kg=10.0, conflict_tag="battery"
    )
    floating = _make_placement("FLT", 200, 0, 150, 100, 100, 50, weight_kg=1.0)

    packed = build_packed_bin("BIN-BAD", bt, [fragile_base, heavy_top, floating], constraints)
    assert not packed.validation.is_feasible
    assert not packed.validation.weight_ok       # 23kg > 20kg
    assert not packed.validation.support_ok      # FLT has 0% support
    assert not packed.validation.fragile_ok      # H1 sits on fragile F1
    assert not packed.validation.cannot_link_ok  # battery + glass
    assert not packed.validation.cog_ok          # heavy mass crammed at x=[0..100]


def test_must_link_global_validation():
    bt = _sample_bin()
    constraints = PackingConstraints(enable_cog_check=False)
    a = _make_placement("A", 0, 0, 0, 200, 200, 100, must_link_group="KIT-1")
    b = _make_placement("B", 0, 0, 0, 200, 200, 100, must_link_group="KIT-1")
    bin1 = build_packed_bin("BIN-01", bt, [a], constraints)
    bin2 = build_packed_bin("BIN-02", bt, [b], constraints)

    expected = [
        ItemInstance(instance_id="A", sku_id="A", name="A", length=200, width=200, height=100, weight_kg=2.0, must_link_group="KIT-1"),
        ItemInstance(instance_id="B", sku_id="B", name="B", length=200, width=200, height=100, weight_kg=2.0, must_link_group="KIT-1"),
    ]
    summary = build_solution_summary([bin1, bin2], expected, constraints, solve_time_ms=10.0)
    assert not summary.must_link_ok
    assert not summary.all_feasible
    assert any("KIT-1" in v for v in summary.global_violations)


def test_can_place_item_fast_checks():
    bt = _sample_bin()
    constraints = PackingConstraints(min_support_ratio=0.75)
    base = _make_placement("BASE", 0, 0, 0, 200, 200, 100, weight_kg=5.0, max_load_above_kg=3.0)

    heavy_item = ItemInstance(
        instance_id="TOP", sku_id="TOP", name="HeavyTop", length=200, width=200, height=80, weight_kg=4.0
    )
    ok, _ = can_place_item(heavy_item, 0, 0, 100, 0, bt, [base], constraints)
    assert not ok  # exceeds max_load_above_kg=3.0

    light_item = heavy_item.model_copy(update={"weight_kg": 2.5})
    ok2, sr2 = can_place_item(light_item, 0, 0, 100, 0, bt, [base], constraints)
    assert ok2 and sr2 == pytest.approx(1.0)


def test_sop_order_guarantees_dag_order():
    # Vertical 4-layer tower shuffled in reverse order
    tower = [
        _make_placement(f"L{k}", 0, 0, k * 50, 100, 100, 50)
        for k in reversed(range(4))
    ]
    ordered = compute_sop_order(tower, 400, 300)
    assert [p.instance_id for p in ordered] == ["L0", "L1", "L2", "L3"]
    assert [p.step_order for p in ordered] == [1, 2, 3, 4]


def test_fastapi_endpoints():
    client = TestClient(app)
    r_health = client.get("/api/health")
    assert r_health.status_code == 200
    body = r_health.json()
    assert body["status"] == "ok"
    assert body["solvers_available"]["ortools"] is True
    assert body["solvers_available"]["scipy"] is True
    assert body["solvers_available"]["highspy"] is True

    r_presets = client.get("/api/presets")
    assert r_presets.status_code == 200
    presets = r_presets.json()
    assert len(presets) == 4

    r_one = client.get("/api/presets/s1_exact_small")
    assert r_one.status_code == 200
    assert r_one.json()["preset_id"] == "s1_exact_small"
