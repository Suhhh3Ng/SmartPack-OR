"""FastAPI entrypoint for SmartPack OR backend."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import importlib.util
from typing import Dict, List, Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from app.core.geometry import build_packed_bin
from app.core.lower_bound import compute_lower_bound
from app.data.presets import build_presets, get_presets_map
from app.schemas import (
    ArenaRequest,
    ArenaResponse,
    BinType,
    PackedBin,
    PackingConstraints,
    PackingSolution,
    Placement,
    PresetScenario,
    ReoptimizeRequest,
    ReoptimizeResponse,
    SolveRequest,
    expand_items,
)
from app.solvers.beam_setcover import solve_beam_setcover
from app.solvers.exact_cpsat import solve_exact_cpsat
from app.solvers.greedy_ffd import solve_greedy_ffd
from app.solvers.reoptimize import solve_local_reoptimization
from app.solvers.two_level import solve_two_level

app = FastAPI(
    title="SmartPack OR API",
    description="融合精确规划 (OR-Tools CP-SAT / HiGHS) 与树搜索的物理感知 3D 智能分箱系统",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ValidateBinRequest(BaseModel):
    bin_id: str = "BIN-01"
    bin_type: BinType
    placements: List[Placement]
    constraints: PackingConstraints = PackingConstraints()


@app.get("/api/health")
def health_check() -> Dict[str, object]:
    """Check service liveness and available OR solver packages."""
    packages = {
        "ortools": importlib.util.find_spec("ortools") is not None,
        "scipy": importlib.util.find_spec("scipy") is not None,
        "highspy": importlib.util.find_spec("highspy") is not None,
        "numpy": importlib.util.find_spec("numpy") is not None,
    }
    return {
        "status": "ok",
        "service": "SmartPack OR",
        "version": "0.1.0",
        "solvers_available": packages,
    }


@app.get("/api/presets", response_model=List[PresetScenario])
def list_presets() -> List[PresetScenario]:
    """Return all 4 curated industrial demonstration scenarios."""
    return build_presets()


@app.get("/api/presets/{preset_id}", response_model=PresetScenario)
def get_preset(preset_id: str) -> PresetScenario:
    presets = get_presets_map()
    if preset_id not in presets:
        raise HTTPException(status_code=404, detail=f"Preset '{preset_id}' not found")
    return presets[preset_id]


@app.post("/api/validate-bin", response_model=PackedBin)
def validate_bin_endpoint(req: ValidateBinRequest) -> PackedBin:
    """Audit a single bin layout for physical/business feasibility and compute SOP order."""
    return build_packed_bin(
        bin_id=req.bin_id,
        bin_type=req.bin_type,
        raw_placements=req.placements,
        constraints=req.constraints,
    )


@app.post("/api/solve", response_model=PackingSolution)
def solve_endpoint(req: SolveRequest) -> PackingSolution:
    instances = expand_items(req.items)

    if req.mode == "two_level":
        return solve_two_level(
            instances=instances,
            bin_types=req.bin_types,
            constraints=req.constraints,
            solver=req.solver,
            time_limit_sec=req.time_limit_sec,
        )

    lb = compute_lower_bound(instances, req.bin_types, req.constraints)
    if req.solver == "greedy_ffd":
        return solve_greedy_ffd(instances, req.bin_types, req.constraints, lower_bound=lb)
    if req.solver == "beam_setcover":
        return solve_beam_setcover(
            instances,
            req.bin_types,
            req.constraints,
            lower_bound=lb,
            time_limit_sec=req.time_limit_sec,
        )
    if req.solver == "exact_cpsat":
        return solve_exact_cpsat(
            instances,
            req.bin_types,
            req.constraints,
            lower_bound=lb,
            time_limit_sec=req.time_limit_sec,
        )
    raise HTTPException(status_code=400, detail=f"Unknown solver: {req.solver}")


@app.post("/api/arena", response_model=ArenaResponse)
def arena_endpoint(req: ArenaRequest) -> ArenaResponse:
    """Run all selected solvers in parallel against a shared mathematical lower bound."""
    instances = expand_items(req.items)
    lb = compute_lower_bound(instances, req.bin_types, req.constraints)

    def _run_one(solver_id: str) -> PackingSolution:
        if solver_id == "greedy_ffd":
            return solve_greedy_ffd(instances, req.bin_types, req.constraints, lower_bound=lb)
        if solver_id == "beam_setcover":
            return solve_beam_setcover(
                instances,
                req.bin_types,
                req.constraints,
                lower_bound=lb,
                time_limit_sec=req.time_limit_sec,
            )
        if solver_id == "exact_cpsat":
            return solve_exact_cpsat(
                instances,
                req.bin_types,
                req.constraints,
                lower_bound=lb,
                time_limit_sec=req.time_limit_sec,
            )
        raise ValueError(f"Unknown solver: {solver_id}")

    # Deduplicate requested solvers while preserving caller order
    unique_solvers: List[str] = list(dict.fromkeys(req.solvers))
    results_map: Dict[str, PackingSolution] = {}
    with ThreadPoolExecutor(max_workers=max(1, len(unique_solvers))) as pool:
        futures = {pool.submit(_run_one, sid): sid for sid in unique_solvers}
        for fut, sid in futures.items():
            results_map[sid] = fut.result()

    solutions = [results_map[sid] for sid in unique_solvers]
    feasible = [s for s in solutions if s.summary.all_feasible]
    candidates = feasible if feasible else solutions
    best_name: Optional[str] = None
    if candidates:
        best = min(
            candidates,
            key=lambda s: (
                round(s.summary.objective_value, 4),
                round(s.summary.total_cost, 4),
                s.summary.solve_time_ms,
            ),
        )
        best_name = best.solver_name

    return ArenaResponse(
        lower_bound=lb,
        solutions=solutions,
        best_solver_name=best_name,
    )


@app.post("/api/reoptimize", response_model=ReoptimizeResponse)
def reoptimize_endpoint(req: ReoptimizeRequest) -> ReoptimizeResponse:
    """Locally re-optimize an active packing plan while keeping locked cartons sealed."""
    return solve_local_reoptimization(
        current_bins=req.current_bins,
        locked_bin_ids=req.locked_bin_ids,
        added_items=req.added_items,
        removed_instance_ids=req.removed_instance_ids,
        bin_types=req.bin_types,
        constraints=req.constraints,
        solver=req.solver,
    )
