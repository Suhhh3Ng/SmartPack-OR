"""Topological sorting on the 3D physical support DAG for warehouse SOP instructions."""

from __future__ import annotations

import heapq
from typing import Dict, List, Tuple

from app.schemas import Placement

ORIENTATION_LABELS: Dict[int, str] = {
    0: "标准正向 (L×W×H)",
    1: "水平旋转90° (W×L×H)",
    2: "侧放A (L×H×W)",
    3: "侧放B (H×L×W)",
    4: "侧放C (W×H×L)",
    5: "侧放D (H×W×L)",
}


def _xy_overlap(a: Placement, b: Placement) -> int:
    ox = max(0, min(a.x + a.placed_l, b.x + b.placed_l) - max(a.x, b.x))
    oy = max(0, min(a.y + a.placed_w, b.y + b.placed_w) - max(a.y, b.y))
    return ox * oy


def _position_hint(p: Placement, bin_l: int, bin_w: int) -> str:
    cx = p.x + p.placed_l / 2.0
    cy = p.y + p.placed_w / 2.0
    x_desc = "左侧" if cx < bin_l / 3 else ("右侧" if cx > 2 * bin_l / 3 else "中部")
    y_desc = "后侧" if cy < bin_w / 3 else ("前侧" if cy > 2 * bin_w / 3 else "中间")
    z_desc = "箱底" if p.z == 0 else f"高度 {p.z}mm 处"
    return f"{z_desc}{x_desc}{y_desc}"


def compute_sop_order(
    placements: List[Placement],
    bin_length: int,
    bin_width: int,
) -> List[Placement]:
    """Order placements via Kahn's topological sort on the vertical support DAG.

    Guarantees that if item k physically lies underneath item i (k.z + k.h <= i.z
    with positive XY projection overlap), item k is always packed strictly before i.
    Among ready items (in-degree == 0), breaks ties by bottom-to-top, back-to-front,
    left-to-right (z, y, x) so the sequence matches real manual carton loading.
    """
    n = len(placements)
    if n == 0:
        return []

    adj: List[List[int]] = [[] for _ in range(n)]
    in_degree: List[int] = [0] * n

    for k in range(n):
        pk = placements[k]
        top_k = pk.z + pk.placed_h
        for i in range(n):
            if k == i:
                continue
            pi = placements[i]
            # Strict vertical ordering guarantees the dependency graph is a DAG
            if top_k <= pi.z and _xy_overlap(pk, pi) > 0:
                adj[k].append(i)
                in_degree[i] += 1

    # Priority queue key: (z, y, x, -volume, instance_id, idx)
    heap: List[Tuple[int, int, int, int, str, int]] = []
    for idx, p in enumerate(placements):
        if in_degree[idx] == 0:
            vol = p.placed_l * p.placed_w * p.placed_h
            heapq.heappush(heap, (p.z, p.y, p.x, -vol, p.instance_id, idx))

    ordered_indices: List[int] = []
    while heap:
        _, _, _, _, _, u = heapq.heappop(heap)
        ordered_indices.append(u)
        for v in adj[u]:
            in_degree[v] -= 1
            if in_degree[v] == 0:
                pv = placements[v]
                vol = pv.placed_l * pv.placed_w * pv.placed_h
                heapq.heappush(heap, (pv.z, pv.y, pv.x, -vol, pv.instance_id, v))

    # Defensive fallback (only possible if invalid overlapping input had a cycle)
    if len(ordered_indices) < n:
        seen = set(ordered_indices)
        remaining = sorted(
            [idx for idx in range(n) if idx not in seen],
            key=lambda idx: (placements[idx].z, placements[idx].y, placements[idx].x),
        )
        ordered_indices.extend(remaining)

    ordered: List[Placement] = []
    for step, idx in enumerate(ordered_indices, start=1):
        p = placements[idx].model_copy()
        p.step_order = step
        orient_text = ORIENTATION_LABELS.get(p.orientation, f"姿态{p.orientation}")
        pos_hint = _position_hint(p, bin_length, bin_width)
        tags: List[str] = []
        if p.fragile:
            tags.append("易碎轻放/禁止叠压")
        if p.up_only:
            tags.append("务必立放")
        if p.must_link_group:
            tags.append(f"主配件组:{p.must_link_group}")
        tag_suffix = f" [{' · '.join(tags)}]" if tags else ""
        p.sop_instruction = (
            f"第 {step} 步：将「{p.name}」({p.placed_l}×{p.placed_w}×{p.placed_h}mm, "
            f"{p.weight_kg:.2f}kg) 以{orient_text}放入{pos_hint} "
            f"({p.x}, {p.y}, {p.z})，底面支撑率 {p.support_ratio * 100:.0f}%{tag_suffix}"
        )
        ordered.append(p)

    return ordered
