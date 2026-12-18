import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightCircle,
  CheckCircle2,
  Loader2,
  Play,
  Plus,
  Scale,
  Trophy,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { PackingCanvas3D } from './PackingCanvas3D';
import { isCustomScenarioId } from '../utils/customScenarios';
import type {
  ArenaResponse,
  PackingConstraints,
  PackingSolution,
  PresetScenario,
} from '../types/packing';

interface ArenaViewProps {
  presets: PresetScenario[];
  activePresetId: string;
  constraints: PackingConstraints | null;
  totalItemsCount: number;
  arenaResult: ArenaResponse | null;
  loading: boolean;
  onSelectPreset: (preset: PresetScenario) => void;
  onRunArena: (timeLimitSec: number) => void;
  onApplySolutionToWorkbench: (sol: PackingSolution) => void;
  onCreateScenario?: () => void;
}

const SOLVER_META: Record<string, { short: string; color: string }> = {
  greedy_ffd: { short: '贪心 FFD', color: '#f59e0b' },
  beam_setcover: { short: '束搜索+HiGHS', color: '#38bdf8' },
  exact_cpsat: { short: 'CP-SAT 精确', color: '#34d399' },
};

function statusLabel(status: PackingSolution['status']) {
  if (status === 'optimal') return { text: '证明最优', cls: 'bg-emerald-500/20 text-emerald-300' };
  if (status === 'feasible') return { text: '可行解', cls: 'bg-sky-500/20 text-sky-300' };
  if (status === 'time_limit_feasible')
    return { text: '时限可行', cls: 'bg-amber-500/20 text-amber-300' };
  if (status === 'partial') return { text: '部分装箱', cls: 'bg-rose-500/20 text-rose-300' };
  return { text: '无解', cls: 'bg-rose-500/25 text-rose-200' };
}

export const ArenaView: React.FC<ArenaViewProps> = ({
  presets,
  activePresetId,
  constraints,
  totalItemsCount,
  arenaResult,
  loading,
  onSelectPreset,
  onRunArena,
  onApplySolutionToWorkbench,
  onCreateScenario,
}) => {
  const [timeLimitSec, setTimeLimitSec] = useState<number>(3.0);
  const [previewSolver, setPreviewSolver] = useState<string>('beam_setcover');
  const [previewBinIdx, setPreviewBinIdx] = useState<number>(0);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [showCoG, setShowCoG] = useState<boolean>(true);
  const [exploded, setExploded] = useState<boolean>(false);

  // Auto-select best solver when a new arena result arrives
  useEffect(() => {
    if (!arenaResult || arenaResult.solutions.length === 0) return;
    const preferred =
      arenaResult.best_solver_name ??
      arenaResult.solutions.find((s) => s.solver_name === 'beam_setcover')?.solver_name ??
      arenaResult.solutions[0].solver_name;
    setPreviewSolver(preferred);
    setPreviewBinIdx(0);
    setSelectedItemId(null);
  }, [arenaResult]);

  const activeSolution = useMemo(() => {
    if (!arenaResult) return null;
    return (
      arenaResult.solutions.find((s) => s.solver_name === previewSolver) ??
      arenaResult.solutions[0] ??
      null
    );
  }, [arenaResult, previewSolver]);

  const activeBin = useMemo(() => {
    if (!activeSolution || activeSolution.bins.length === 0) return null;
    return activeSolution.bins[Math.min(previewBinIdx, activeSolution.bins.length - 1)] ?? null;
  }, [activeSolution, previewBinIdx]);

  const chartData = useMemo(() => {
    if (!arenaResult) return [];
    return arenaResult.solutions.map((s) => {
      const meta = SOLVER_META[s.solver_name] ?? { short: s.solver_label, color: '#94a3b8' };
      return {
        solver: meta.short,
        solver_name: s.solver_name,
        color: meta.color,
        cost: Number(s.summary.total_cost.toFixed(1)),
        util: Number((s.summary.avg_volume_utilization * 100).toFixed(1)),
        timeMs: Number(s.summary.solve_time_ms.toFixed(0)),
        bins: s.summary.total_bins,
      };
    });
  }, [arenaResult]);

  // Compute savings headline vs Greedy FFD baseline
  const savingsHeadline = useMemo(() => {
    if (!arenaResult || !arenaResult.best_solver_name) return null;
    const greedy = arenaResult.solutions.find((s) => s.solver_name === 'greedy_ffd');
    const best = arenaResult.solutions.find((s) => s.solver_name === arenaResult.best_solver_name);
    if (!greedy || !best || best.solver_name === 'greedy_ffd') return null;
    const costSaved = greedy.summary.total_cost - best.summary.total_cost;
    const utilGain = (best.summary.avg_volume_utilization - greedy.summary.avg_volume_utilization) * 100;
    const pctSaved =
      greedy.summary.total_cost > 0 ? (costSaved / greedy.summary.total_cost) * 100 : 0;
    const bestName = SOLVER_META[best.solver_name]?.short ?? best.solver_label;
    return {
      bestName,
      costSaved,
      pctSaved,
      utilGain,
    };
  }, [arenaResult]);

  const activePreset = presets.find((p) => p.preset_id === activePresetId) ?? null;

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5 text-xs">
      {/* Top Action & Scenario Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Trophy className="h-4 w-4 text-amber-400" />
            <span>OR 算法竞技场（Solver Arena）</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {presets.map((p) => {
              const active = p.preset_id === activePresetId;
              const isCustom = isCustomScenarioId(p.preset_id);
              const shortTitle = p.title.split('（')[0];
              return (
                <button
                  key={p.preset_id}
                  type="button"
                  onClick={() => onSelectPreset(p)}
                  title={p.title}
                  className={`flex max-w-[160px] items-center gap-1 truncate rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                      : 'border-slate-800 bg-slate-950/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                  }`}
                >
                  {isCustom && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />}
                  <span className="truncate">{shortTitle}</span>
                </button>
              );
            })}
            {onCreateScenario && (
              <button
                type="button"
                onClick={onCreateScenario}
                className="flex items-center gap-1 rounded-md border border-dashed border-sky-500/50 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
                title="新建自定义场景"
              >
                <Plus className="h-3 w-3" />
                新建
              </button>
            )}
          </div>
          <span className="rounded bg-slate-950 px-2 py-0.5 text-[10px] text-slate-400">
            当前订单：{totalItemsCount} 件（沿用工作台约束）
          </span>
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
            <span>求解时限</span>
            <select
              value={timeLimitSec}
              onChange={(e) => setTimeLimitSec(Number(e.target.value))}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
            >
              <option value={2}>2 秒</option>
              <option value={3}>3 秒</option>
              <option value={5}>5 秒</option>
            </select>
          </label>
          <button
            type="button"
            disabled={loading || !activePreset}
            onClick={() => onRunArena(timeLimitSec)}
            className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-1.5 text-xs font-bold text-slate-950 shadow-sm transition hover:bg-amber-300 disabled:opacity-45"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            一键开赛（3 引擎并行）
          </button>
        </div>
      </div>

      {/* Loading / Empty State */}
      {!arenaResult && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-700 bg-slate-900/40 p-10 text-center">
          {loading ? (
            <>
              <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
              <div className="text-sm font-semibold text-slate-200">
                正在并行求解：贪心 FFD vs 束搜索+HiGHS vs OR-Tools CP-SAT...
              </div>
              <p className="max-w-md text-xs text-slate-400">
                同时通过 HiGHS 计算体积 + 载重 + 互斥团松弛整数规划作为共享理论下界（Optimality Gap 基准）。
              </p>
            </>
          ) : (
            <>
              <Trophy className="h-9 w-9 text-amber-400/80" />
              <div className="text-sm font-semibold text-slate-200">
                点击右上角「一键开赛」，对比 3 种运筹求解算法
              </div>
              <p className="max-w-lg text-xs text-slate-400">
                系统将并行运行规则贪心基线、束搜索+HiGHS 集合覆盖与 OR-Tools CP-SAT 精确模型，展示与数学理论下界的 Gap 及可视化对比。
              </p>
            </>
          )}
        </div>
      )}

      {arenaResult && (
        <>
          {/* Shared Mathematical Lower Bound + Savings Banner */}
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-12 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2.5 lg:col-span-7">
              <div className="flex items-center gap-2 font-semibold text-indigo-300">
                <Scale className="h-4 w-4" />
                <span>共享理论下界 (HiGHS 松弛 MILP)</span>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-[11px]">
                <span>
                  物料总体积{' '}
                  <strong className="font-mono text-slate-100">
                    {arenaResult.lower_bound.total_item_volume_l.toFixed(1)} L
                  </strong>
                </span>
                <span>
                  总重量{' '}
                  <strong className="font-mono text-slate-100">
                    {arenaResult.lower_bound.total_item_weight_kg.toFixed(1)} kg
                  </strong>
                </span>
                <span>
                  理论最少箱数{' '}
                  <strong className="font-mono text-indigo-300">
                    ≥ {arenaResult.lower_bound.min_bins_1d_milp} 箱
                  </strong>
                </span>
                <span>
                  理论最低成本{' '}
                  <strong className="font-mono text-emerald-300">
                    ¥{arenaResult.lower_bound.min_cost_lower_bound.toFixed(1)}
                  </strong>
                </span>
              </div>
            </div>

            <div className="col-span-12 flex items-center justify-between rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-[11px] text-emerald-100 lg:col-span-5">
              {savingsHeadline ? (
                <span>
                  🏆 <strong>{savingsHeadline.bestName}</strong> 胜出！相比贪心 FFD：成本节省{' '}
                  <strong className="text-emerald-300">
                    ¥{savingsHeadline.costSaved.toFixed(1)} ({savingsHeadline.pctSaved.toFixed(1)}%)
                  </strong>
                  ，空间利用率提升{' '}
                  <strong className="text-emerald-300">
                    {savingsHeadline.utilGain >= 0 ? '+' : ''}
                    {savingsHeadline.utilGain.toFixed(1)}%
                  </strong>
                </span>
              ) : (
                <span>
                  当前最优：
                  <strong>
                    {SOLVER_META[arenaResult.best_solver_name ?? '']?.short ??
                      arenaResult.best_solver_name ??
                      '--'}
                  </strong>
                </span>
              )}
            </div>
          </div>

          {/* Quantitative Comparison Table */}
          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/70 text-[11px] text-slate-400">
                  <th className="px-3.5 py-2.5">求解引擎</th>
                  <th className="px-3 py-2.5">状态</th>
                  <th className="px-3 py-2.5 text-right">用箱数</th>
                  <th className="px-3 py-2.5 text-right">纸箱总成本</th>
                  <th className="px-3 py-2.5 text-right">成本 Gap (vs LB)</th>
                  <th className="px-3 py-2.5 text-right">平均装载率</th>
                  <th className="px-3 py-2.5 text-right">空隙浪费</th>
                  <th className="px-3 py-2.5 text-right">最大重心偏移</th>
                  <th className="px-3 py-2.5 text-right">综合目标值</th>
                  <th className="px-3 py-2.5 text-right">求解耗时</th>
                  <th className="px-3 py-2.5 text-center">物理体检</th>
                  <th className="px-3 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {arenaResult.solutions.map((s) => {
                  const isBest = s.solver_name === arenaResult.best_solver_name;
                  const isSelected = s.solver_name === previewSolver;
                  const meta = SOLVER_META[s.solver_name] ?? {
                    short: s.solver_label,
                    color: '#94a3b8',
                  };
                  const st = statusLabel(s.status);
                  return (
                    <tr
                      key={s.solver_name}
                      onClick={() => {
                        setPreviewSolver(s.solver_name);
                        setPreviewBinIdx(0);
                        setSelectedItemId(null);
                      }}
                      className={`cursor-pointer border-b border-slate-800/70 transition last:border-b-0 ${
                        isSelected ? 'bg-sky-500/10' : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="px-3.5 py-2.5">
                        <div className="flex items-center gap-2 font-semibold text-slate-100">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: meta.color }}
                          />
                          <span>{s.solver_label}</span>
                          {isBest && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                              <Trophy className="h-2.5 w-2.5" />
                              最优
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${st.cls}`}>
                          {st.text}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-sky-300">
                        {s.summary.total_bins}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-300">
                        ¥{s.summary.total_cost.toFixed(1)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-amber-300">
                        {s.summary.optimality_gap_cost_pct !== null
                          ? `${s.summary.optimality_gap_cost_pct.toFixed(1)}%`
                          : '--'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-indigo-300">
                        {(s.summary.avg_volume_utilization * 100).toFixed(1)}%
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-300">
                        {s.summary.total_waste_volume_l.toFixed(1)} L
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-300">
                        {(s.summary.max_cog_offset_ratio * 100).toFixed(1)}%
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-200">
                        {s.summary.objective_value.toFixed(2)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-200">
                        {s.summary.solve_time_ms.toFixed(0)} ms
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        {s.summary.all_feasible ? (
                          <span className="inline-flex items-center gap-1 text-emerald-300">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            全绿
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-300">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            告警
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onApplySolutionToWorkbench(s);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10px] font-medium text-sky-200 hover:bg-sky-500/25"
                        >
                          载入工作台
                          <ArrowRightCircle className="h-3 w-3" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 3 Recharts Quantitative Charts */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            {/* Cost vs Lower Bound */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-semibold text-slate-200">纸箱总成本对比 (¥)</span>
                <span className="text-[10px] text-emerald-300">
                  虚线 = 理论下界 ¥{arenaResult.lower_bound.min_cost_lower_bound.toFixed(1)}
                </span>
              </div>
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="solver" tick={{ fill: '#cbd5e1', fontSize: 11 }} />
                    <YAxis tick={{ fill: '#94a3b8', fontSize: 10 }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        border: '1px solid #334155',
                        borderRadius: 8,
                        fontSize: 11,
                      }}
                      formatter={(value) => [`¥${value}`, '总成本']}
                    />
                    <ReferenceLine
                      y={arenaResult.lower_bound.min_cost_lower_bound}
                      stroke="#34d399"
                      strokeDasharray="5 4"
                      strokeWidth={1.8}
                    />
                    <Bar dataKey="cost" radius={[6, 6, 0, 0]} maxBarSize={48}>
                      {chartData.map((entry) => (
                        <Cell key={entry.solver_name} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Volume Utilization */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-semibold text-slate-200">平均空间利用率 (%)</span>
                <span className="text-[10px] text-slate-400">越高越省填充物</span>
              </div>
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="solver" tick={{ fill: '#cbd5e1', fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fill: '#94a3b8', fontSize: 10 }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        border: '1px solid #334155',
                        borderRadius: 8,
                        fontSize: 11,
                      }}
                      formatter={(value) => [`${value}%`, '空间利用率']}
                    />
                    <Bar dataKey="util" radius={[6, 6, 0, 0]} maxBarSize={48}>
                      {chartData.map((entry) => (
                        <Cell key={entry.solver_name} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Solve Time */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-semibold text-slate-200">求解耗时对比 (ms)</span>
                <span className="text-[10px] text-slate-400">速度 vs 解质量权衡</span>
              </div>
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 10, right: 12, left: -8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="solver" tick={{ fill: '#cbd5e1', fontSize: 11 }} />
                    <YAxis tick={{ fill: '#94a3b8', fontSize: 10 }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        border: '1px solid #334155',
                        borderRadius: 8,
                        fontSize: 11,
                      }}
                      formatter={(value) => [`${value} ms`, '耗时']}
                    />
                    <Bar dataKey="timeMs" radius={[6, 6, 0, 0]} maxBarSize={48}>
                      {chartData.map((entry) => (
                        <Cell key={entry.solver_name} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Single-Canvas Instant 3D Solution Switcher */}
          <div className="flex min-h-[340px] flex-1 flex-col gap-2.5 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 font-semibold text-slate-200">单画布 3D 方案快切：</span>
                {arenaResult.solutions.map((s) => {
                  const active = s.solver_name === previewSolver;
                  const meta = SOLVER_META[s.solver_name] ?? {
                    short: s.solver_label,
                    color: '#94a3b8',
                  };
                  return (
                    <button
                      key={s.solver_name}
                      type="button"
                      onClick={() => {
                        setPreviewSolver(s.solver_name);
                        setPreviewBinIdx(0);
                        setSelectedItemId(null);
                      }}
                      className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'border-sky-400 bg-sky-500/20 text-sky-100'
                          : 'border-slate-800 bg-slate-950/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: meta.color }}
                      />
                      <span>{meta.short}</span>
                      <span className="text-[10px] opacity-80">
                        · {s.summary.total_bins}箱 · ¥{s.summary.total_cost.toFixed(0)} ·{' '}
                        {(s.summary.avg_volume_utilization * 100).toFixed(0)}%
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-3 text-[11px] text-slate-300">
                <label className="flex cursor-pointer items-center gap-1">
                  <input
                    type="checkbox"
                    checked={showCoG}
                    onChange={(e) => setShowCoG(e.target.checked)}
                    className="accent-sky-500"
                  />
                  重心球
                </label>
                <label className="flex cursor-pointer items-center gap-1">
                  <input
                    type="checkbox"
                    checked={exploded}
                    onChange={(e) => setExploded(e.target.checked)}
                    className="accent-sky-500"
                  />
                  爆炸视图
                </label>
                {activeSolution && (
                  <button
                    type="button"
                    onClick={() => onApplySolutionToWorkbench(activeSolution)}
                    className="inline-flex items-center gap-1 rounded-md bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    在工作台播放 SOP
                    <ArrowRightCircle className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {activeSolution && activeSolution.bins.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {activeSolution.bins.map((b, idx) => (
                  <button
                    key={`${activeSolution.solver_name}-${b.bin_id}`}
                    type="button"
                    onClick={() => {
                      setPreviewBinIdx(idx);
                      setSelectedItemId(null);
                    }}
                    className={`shrink-0 rounded-md border px-2.5 py-1 text-[11px] transition ${
                      idx === previewBinIdx
                        ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                        : 'border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {b.bin_id} ({b.bin_type_id} · ¥{b.cost} · {(b.volume_utilization * 100).toFixed(0)}%)
                  </button>
                ))}
              </div>
            )}

            <div className="min-h-[260px] flex-1">
              <PackingCanvas3D
                key={activeSolution?.solver_name ?? 'empty'}
                bin={activeBin}
                constraints={constraints ?? undefined}
                visibleStep={activeBin?.placements.length ?? 1}
                selectedItemId={selectedItemId}
                onSelectItem={setSelectedItemId}
                showCoG={showCoG}
                exploded={exploded}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
};
