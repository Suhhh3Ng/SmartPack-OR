"""Pydantic schemas shared across SmartPack OR backend solvers and REST APIs.

Units & Coordinate Convention:
- Dimensions & coordinates: integer millimeters (mm).
- Axis convention (standard 3D-BPP): X = Length (right), Y = Width (depth), Z = Height (up, floor z=0).
- Weights: kilograms (kg).
- Volumes in reports: liters (1 L = 1,000,000 mm^3).
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, Tuple
from pydantic import BaseModel, Field, field_validator


class ItemSpec(BaseModel):
    """An order line item specification (may have quantity >= 1)."""

    sku_id: str = Field(..., min_length=1, description="SKU 编码")
    name: str = Field(..., min_length=1, description="物料名称")
    length: int = Field(..., gt=0, description="原始长度 (mm)")
    width: int = Field(..., gt=0, description="原始宽度 (mm)")
    height: int = Field(..., gt=0, description="原始高度 (mm)")
    weight_kg: float = Field(..., gt=0, description="单件重量 (kg)")
    quantity: int = Field(default=1, ge=1, le=500, description="订购数量")
    fragile: bool = Field(default=False, description="是否易碎（上方禁止堆叠）")
    up_only: bool = Field(default=False, description="是否立放限制（仅允许绕Z轴旋转）")
    max_load_above_kg: Optional[float] = Field(
        default=None, ge=0, description="顶面允许最大承重 (kg)，None 表示不额外限制"
    )
    must_link_group: Optional[str] = Field(
        default=None, description="主配件同箱分组 ID (Must-Link / SBOM)"
    )
    sku_box_group: Optional[str] = Field(
        default=None, description="两级包装时的小箱归组标识"
    )
    conflict_tag: Optional[str] = Field(
        default=None, description="互斥标签（如 battery, glass）"
    )
    color: str = Field(default="#3b82f6", description="前端 3D 展示颜色 (Hex)")


class ItemInstance(BaseModel):
    """A single concrete physical unit expanded from ItemSpec."""

    instance_id: str
    sku_id: str
    name: str
    length: int = Field(..., gt=0)
    width: int = Field(..., gt=0)
    height: int = Field(..., gt=0)
    weight_kg: float = Field(..., gt=0)
    fragile: bool = False
    up_only: bool = False
    max_load_above_kg: Optional[float] = None
    must_link_group: Optional[str] = None
    sku_box_group: Optional[str] = None
    conflict_tag: Optional[str] = None
    color: str = "#3b82f6"
    children_summary: Optional[List[str]] = None

    @property
    def volume_mm3(self) -> int:
        return self.length * self.width * self.height


class BinType(BaseModel):
    """A carton specification in the warehouse catalog."""

    bin_type_id: str = Field(..., min_length=1)
    name: str = Field(..., min_length=1)
    length: int = Field(..., gt=0, description="内径长度 (mm)")
    width: int = Field(..., gt=0, description="内径宽度 (mm)")
    height: int = Field(..., gt=0, description="内径高度 (mm)")
    max_weight_kg: float = Field(..., gt=0, description="最大载重 (kg)")
    cost: float = Field(..., ge=0, description="单箱耗材成本 (RMB)")
    level: Literal["sku", "spu", "any"] = Field(
        default="any", description="适用包装层级：sku 小箱 / spu 大箱 / any 通用"
    )
    max_count: int = Field(default=30, ge=1, le=200, description="可用库存数量上限")

    @property
    def volume_mm3(self) -> int:
        return self.length * self.width * self.height


class PackingConstraints(BaseModel):
    """Configurable physical, business, and multi-objective parameters."""

    enable_weight_limit: bool = True
    enable_support_check: bool = True
    min_support_ratio: float = Field(default=0.75, ge=0.0, le=1.0)
    enable_fragile_check: bool = True
    enable_load_bearing_check: bool = True
    enable_up_only: bool = True
    enable_cog_check: bool = True
    max_cog_offset_ratio: float = Field(
        default=0.18, ge=0.05, le=0.5, description="重心偏离箱底中心比例上限"
    )
    max_cog_height_ratio: float = Field(
        default=0.65, ge=0.2, le=1.0, description="重心高度占箱高比例上限"
    )
    enable_must_link: bool = True
    enable_cannot_link: bool = True
    cannot_link_pairs: List[Tuple[str, str]] = Field(
        default_factory=lambda: [("battery", "glass")]
    )
    # Multi-objective weights
    weight_cost: float = Field(default=1.0, ge=0.0)
    weight_waste_volume: float = Field(default=0.15, ge=0.0)
    weight_cog_deviation: float = Field(default=5.0, ge=0.0)

    @field_validator("cannot_link_pairs")
    @classmethod
    def normalize_pairs(cls, v: List[Tuple[str, str]]) -> List[Tuple[str, str]]:
        return [(a.strip(), b.strip()) for a, b in v if a.strip() and b.strip()]


class Placement(BaseModel):
    """A single placed item instance inside a packed carton."""

    instance_id: str
    sku_id: str
    name: str
    x: int = Field(..., ge=0)
    y: int = Field(..., ge=0)
    z: int = Field(..., ge=0)
    placed_l: int = Field(..., gt=0)
    placed_w: int = Field(..., gt=0)
    placed_h: int = Field(..., gt=0)
    orientation: int = Field(..., ge=0, le=5)
    weight_kg: float = Field(..., gt=0)
    fragile: bool = False
    up_only: bool = False
    max_load_above_kg: Optional[float] = None
    must_link_group: Optional[str] = None
    conflict_tag: Optional[str] = None
    color: str = "#3b82f6"
    step_order: int = Field(default=1, ge=1)
    support_ratio: float = Field(default=1.0, ge=0.0, le=1.0)
    load_above_kg: float = Field(default=0.0, ge=0.0)
    sop_instruction: str = ""
    children_summary: Optional[List[str]] = None


class CoGReport(BaseModel):
    """Center of Gravity (CoG) diagnostics for a packed bin."""

    x: float
    y: float
    z: float
    dx_ratio: float
    dy_ratio: float
    z_ratio: float
    is_within_safe_zone: bool


class BinValidationReport(BaseModel):
    """Comprehensive physical & business feasibility audit for a single bin."""

    is_feasible: bool
    boundary_ok: bool
    no_overlap_ok: bool
    orientation_ok: bool
    weight_ok: bool
    support_ok: bool
    fragile_ok: bool
    load_bearing_ok: bool
    cog_ok: bool
    cannot_link_ok: bool
    violations: List[str] = Field(default_factory=list)


class PackedBin(BaseModel):
    """A packed carton with placements, metrics, CoG, and audit report."""

    bin_id: str
    bin_type_id: str
    bin_name: str
    level: Literal["sku", "spu", "single"] = "single"
    length: int
    width: int
    height: int
    max_weight_kg: float
    cost: float
    locked: bool = False
    placements: List[Placement] = Field(default_factory=list)
    used_volume_l: float = 0.0
    total_volume_l: float = 0.0
    volume_utilization: float = 0.0
    total_weight_kg: float = 0.0
    weight_utilization: float = 0.0
    cog: CoGReport
    validation: BinValidationReport


class LowerBoundReport(BaseModel):
    """Mathematical relaxation lower bounds for optimality gap evaluation."""

    min_bins_volume: int
    min_bins_weight: int
    min_bins_1d_milp: int
    min_cost_lower_bound: float
    total_item_volume_l: float
    total_item_weight_kg: float
    notes: str = ""


class SolutionSummary(BaseModel):
    """Aggregate KPIs for a packing solution."""

    total_bins: int
    total_items_packed: int
    unpacked_item_ids: List[str] = Field(default_factory=list)
    total_cost: float
    total_waste_volume_l: float
    avg_volume_utilization: float
    max_cog_offset_ratio: float
    objective_value: float
    solve_time_ms: float
    optimality_gap_cost_pct: Optional[float] = None
    must_link_ok: bool = True
    all_feasible: bool = True
    global_violations: List[str] = Field(default_factory=list)


class PackingSolution(BaseModel):
    """Full output of a packing solver invocation."""

    solver_name: str
    solver_label: str
    status: Literal["optimal", "feasible", "time_limit_feasible", "infeasible", "partial"]
    mode: Literal["single", "two_level"] = "single"
    bins: List[PackedBin] = Field(default_factory=list)
    stage1_sku_bins: Optional[List[PackedBin]] = None
    summary: SolutionSummary
    lower_bound: Optional[LowerBoundReport] = None
    metadata: Dict[str, Any] = Field(default_factory=dict)


class PresetScenario(BaseModel):
    """A pre-configured industrial demonstration scenario."""

    preset_id: str
    title: str
    subtitle: str
    description: str
    recommended_mode: Literal["single", "two_level"] = "single"
    recommended_solver: Literal["greedy_ffd", "beam_setcover", "exact_cpsat"] = "beam_setcover"
    items: List[ItemSpec]
    bin_types: List[BinType]
    constraints: PackingConstraints


class SolveRequest(BaseModel):
    """Request payload for /api/solve."""

    items: List[ItemSpec] = Field(..., min_length=1)
    bin_types: List[BinType] = Field(..., min_length=1)
    constraints: PackingConstraints = Field(default_factory=PackingConstraints)
    solver: Literal["greedy_ffd", "beam_setcover", "exact_cpsat"] = "beam_setcover"
    mode: Literal["single", "two_level"] = "single"
    time_limit_sec: float = Field(default=3.0, gt=0.1, le=30.0)


class ArenaRequest(BaseModel):
    """Request payload for /api/arena."""

    items: List[ItemSpec] = Field(..., min_length=1)
    bin_types: List[BinType] = Field(..., min_length=1)
    constraints: PackingConstraints = Field(default_factory=PackingConstraints)
    solvers: List[Literal["greedy_ffd", "beam_setcover", "exact_cpsat"]] = Field(
        default_factory=lambda: ["greedy_ffd", "beam_setcover", "exact_cpsat"]
    )
    time_limit_sec: float = Field(default=3.0, gt=0.1, le=30.0)


class ArenaResponse(BaseModel):
    """Comparison results returned by /api/arena."""

    lower_bound: LowerBoundReport
    solutions: List[PackingSolution]
    best_solver_name: Optional[str] = None


class ReoptimizeRequest(BaseModel):
    """Request payload for urgent order local re-optimization (/api/reoptimize)."""

    current_bins: List[PackedBin]
    locked_bin_ids: List[str] = Field(default_factory=list)
    added_items: List[ItemSpec] = Field(default_factory=list)
    removed_instance_ids: List[str] = Field(default_factory=list)
    bin_types: List[BinType] = Field(..., min_length=1)
    constraints: PackingConstraints = Field(default_factory=PackingConstraints)
    solver: Literal["greedy_ffd", "beam_setcover"] = "beam_setcover"


class ReoptimizeResponse(BaseModel):
    """Local re-optimization result with rework stability comparison."""

    reoptimized_solution: PackingSolution
    locked_bins_preserved: int
    reworked_bins_count: int
    new_bins_opened: int
    baseline_full_repack_reworked_bins: int
    notes: str = ""


def expand_items(items: List[ItemSpec]) -> List[ItemInstance]:
    """Expand ItemSpec list (with quantities) into concrete ItemInstance objects."""
    instances: List[ItemInstance] = []
    for spec in items:
        for idx in range(1, spec.quantity + 1):
            inst_id = f"{spec.sku_id}#{idx}" if spec.quantity > 1 else spec.sku_id
            # For Must-Link when quantity > 1, keep explicit group if provided
            instances.append(
                ItemInstance(
                    instance_id=inst_id,
                    sku_id=spec.sku_id,
                    name=spec.name,
                    length=spec.length,
                    width=spec.width,
                    height=spec.height,
                    weight_kg=spec.weight_kg,
                    fragile=spec.fragile,
                    up_only=spec.up_only,
                    max_load_above_kg=spec.max_load_above_kg,
                    must_link_group=spec.must_link_group,
                    sku_box_group=spec.sku_box_group or spec.must_link_group or spec.sku_id,
                    conflict_tag=spec.conflict_tag,
                    color=spec.color,
                )
            )
    return instances
