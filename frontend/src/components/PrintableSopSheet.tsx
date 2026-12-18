import React from 'react';
import type { PackedBin, PackingSolution } from '../types/packing';

interface PrintableSopSheetProps {
  solution: PackingSolution | null;
  scenarioTitle: string;
}

function BinPrintBlock({ bin, stageTag }: { bin: PackedBin; stageTag?: string }) {
  return (
    <div className="print-avoid-break mb-5 rounded border border-slate-400 p-3">
      <div className="mb-2 flex items-baseline justify-between border-b border-slate-300 pb-1.5">
        <div>
          <span className="text-sm font-bold text-slate-900">
            {stageTag ? `[${stageTag}] ` : ''}
            {bin.bin_id} — {bin.bin_name} ({bin.bin_type_id})
          </span>
          {bin.locked && (
            <span className="ml-2 rounded border border-slate-600 px-1.5 py-0.5 text-[10px] font-semibold">
              已锁定封箱
            </span>
          )}
        </div>
        <div className="text-[11px] text-slate-700">
          内径 {bin.length}×{bin.width}×{bin.height} mm · 成本 ¥{bin.cost.toFixed(1)} · 装载率{' '}
          {(bin.volume_utilization * 100).toFixed(1)}% · 载重 {bin.total_weight_kg.toFixed(2)}/
          {bin.max_weight_kg} kg
        </div>
      </div>

      <div className="mb-2 flex flex-wrap gap-3 text-[10px] text-slate-700">
        <span>
          重心 (mm): ({bin.cog.x}, {bin.cog.y}, {bin.cog.z}) | 偏移 dx=
          {(bin.cog.dx_ratio * 100).toFixed(1)}%, dy={(bin.cog.dy_ratio * 100).toFixed(1)}%, z=
          {(bin.cog.z_ratio * 100).toFixed(1)}%
        </span>
        <span>
          物理体检：{bin.validation.is_feasible ? '✓ 全部通过' : '✗ 存在告警'}（无碰撞/支撑/易碎/承重/重心/互斥）
        </span>
      </div>

      <table className="w-full border-collapse text-left text-[10px] text-slate-900">
        <thead>
          <tr className="bg-slate-100">
            <th className="w-10 border border-slate-300 px-1.5 py-1 text-center">步序</th>
            <th className="w-10 border border-slate-300 px-1.5 py-1 text-center">核验</th>
            <th className="border border-slate-300 px-1.5 py-1">物料名称 (ID)</th>
            <th className="border border-slate-300 px-1.5 py-1">放置尺寸 (mm)</th>
            <th className="border border-slate-300 px-1.5 py-1">坐标 (X,Y,Z)</th>
            <th className="border border-slate-300 px-1.5 py-1 text-right">重量</th>
            <th className="border border-slate-300 px-1.5 py-1 text-right">支撑</th>
            <th className="border border-slate-300 px-1.5 py-1">属性标签</th>
            <th className="border border-slate-300 px-1.5 py-1">操作指令</th>
          </tr>
        </thead>
        <tbody>
          {bin.placements.map((p) => {
            const flags: string[] = [];
            if (p.instance_id.startsWith('URG-')) flags.push('急单');
            if (p.fragile) flags.push('易碎');
            if (p.up_only) flags.push('立放');
            if (p.must_link_group) flags.push(p.must_link_group);
            return (
              <tr key={p.instance_id}>
                <td className="border border-slate-300 px-1.5 py-1 text-center font-bold">
                  {p.step_order}
                </td>
                <td className="border border-slate-300 px-1.5 py-1 text-center">☐</td>
                <td className="border border-slate-300 px-1.5 py-1">
                  <div className="font-medium">{p.name}</div>
                  <div className="font-mono text-[9px] text-slate-600">{p.instance_id}</div>
                </td>
                <td className="border border-slate-300 px-1.5 py-1 font-mono">
                  {p.placed_l}×{p.placed_w}×{p.placed_h}
                </td>
                <td className="border border-slate-300 px-1.5 py-1 font-mono">
                  ({p.x},{p.y},{p.z})
                </td>
                <td className="border border-slate-300 px-1.5 py-1 text-right">
                  {p.weight_kg.toFixed(2)}kg
                </td>
                <td className="border border-slate-300 px-1.5 py-1 text-right">
                  {(p.support_ratio * 100).toFixed(0)}%
                </td>
                <td className="border border-slate-300 px-1.5 py-1">{flags.join(' / ') || '—'}</td>
                <td className="border border-slate-300 px-1.5 py-1 leading-snug">
                  {p.sop_instruction}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Hidden on screen; rendered cleanly as a white industrial packing sheet when printing / saving PDF.
 */
export const PrintableSopSheet: React.FC<PrintableSopSheetProps> = ({
  solution,
  scenarioTitle,
}) => {
  if (!solution) return null;

  const isTwoLevel = solution.mode === 'two_level';
  const totalCost =
    isTwoLevel && typeof solution.metadata?.total_two_level_cost === 'number'
      ? (solution.metadata.total_two_level_cost as number)
      : solution.summary.total_cost;

  return (
    <div className="hidden bg-white p-6 text-slate-900 print:block">
      <div className="mb-4 flex items-start justify-between border-b-2 border-slate-900 pb-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">SmartPack OR · 仓库智能分箱 SOP 作业单</h1>
          <p className="mt-0.5 text-xs text-slate-600">
            场景：{scenarioTitle} · 求解引擎：{solution.solver_label} · 模式：
            {isTwoLevel ? '两级包装 (SKU→SPU)' : '单级异构分箱'}
          </p>
        </div>
        <div className="text-right text-xs text-slate-700">
          <div>打印时间：{new Date().toLocaleString('zh-CN')}</div>
          <div>
            物理体检状态：
            <strong>{solution.summary.all_feasible ? '✓ 全箱合规' : '✗ 存在告警'}</strong>
          </div>
        </div>
      </div>

      {/* Summary KPIs */}
      <div className="mb-5 grid grid-cols-4 gap-3 text-xs">
        <div className="rounded border border-slate-300 bg-slate-50 p-2">
          <div className="text-slate-600">总用箱数</div>
          <div className="mt-0.5 text-base font-bold">
            {isTwoLevel
              ? `${solution.stage1_sku_bins?.length ?? 0} SKU → ${solution.bins.length} SPU`
              : `${solution.summary.total_bins} 箱`}
          </div>
        </div>
        <div className="rounded border border-slate-300 bg-slate-50 p-2">
          <div className="text-slate-600">纸箱总成本</div>
          <div className="mt-0.5 text-base font-bold">¥{totalCost.toFixed(2)}</div>
        </div>
        <div className="rounded border border-slate-300 bg-slate-50 p-2">
          <div className="text-slate-600">平均空间利用率</div>
          <div className="mt-0.5 text-base font-bold">
            {(solution.summary.avg_volume_utilization * 100).toFixed(1)}%
          </div>
        </div>
        <div className="rounded border border-slate-300 bg-slate-50 p-2">
          <div className="text-slate-600">最大重心偏移 / 耗时</div>
          <div className="mt-0.5 text-base font-bold">
            {(solution.summary.max_cog_offset_ratio * 100).toFixed(1)}% ·{' '}
            {solution.summary.solve_time_ms.toFixed(0)}ms
          </div>
        </div>
      </div>

      {isTwoLevel && solution.stage1_sku_bins && (
        <>
          <h2 className="mb-2 text-sm font-bold text-slate-900">一、阶段 1：SKU 小箱包装清单</h2>
          {solution.stage1_sku_bins.map((b) => (
            <BinPrintBlock key={b.bin_id} bin={b} stageTag="SKU小箱" />
          ))}
          <h2 className="mb-2 mt-4 text-sm font-bold text-slate-900">二、阶段 2：SPU 大箱聚合清单</h2>
        </>
      )}

      {solution.bins.map((b) => (
        <BinPrintBlock key={b.bin_id} bin={b} stageTag={isTwoLevel ? 'SPU大箱' : undefined} />
      ))}

      <div className="mt-6 flex justify-between border-t border-slate-300 pt-2 text-[10px] text-slate-600">
        <span>打包员签字：__________________</span>
        <span>复核员签字：__________________</span>
        <span>Generated by SmartPack OR (OR-Tools CP-SAT + HiGHS)</span>
      </div>
    </div>
  );
};
