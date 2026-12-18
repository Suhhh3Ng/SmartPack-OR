import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Box,
  Boxes,
  CheckCircle2,
  Cpu,
  Download,
  FileJson,
  Layers,
  LayoutDashboard,
  Loader2,
  Lock,
  Package,
  Pause,
  Pin,
  Play,
  Printer,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  StepBack,
  StepForward,
  Trophy,
  Undo2,
  Unlock,
  X,
  Zap,
} from 'lucide-react';
import { PackingCanvas3D } from './components/PackingCanvas3D';
import { OrderSidebar } from './components/OrderSidebar';
import { ReoptimizeModal } from './components/ReoptimizeModal';
import { ArenaView } from './components/ArenaView';
import { PrintableSopSheet } from './components/PrintableSopSheet';
import { ScenarioEditorModal } from './components/ScenarioEditorModal';
import { UserManualModal } from './components/UserManualModal';
import { downloadSopCsv, downloadSopJson } from './utils/exportSop';
import { loadCustomScenarios, saveCustomScenarios } from './utils/customScenarios';
import type {
  ArenaResponse,
  ItemSpec,
  PackingConstraints,
  PackingSolution,
  PresetScenario,
  ReoptimizeResponse,
} from './types/packing';
import { fetchHealth, fetchPresets, reoptimizeOrder, runArena, solveOrder } from './api/client';

type ActiveView = 'workbench' | 'arena';
type SolverId = 'greedy_ffd' | 'beam_setcover' | 'exact_cpsat';
type PackingMode = 'single' | 'two_level';
type TwoLevelStage = 'stage1_sku' | 'stage2_spu';

interface PinnedBaseline {
  label: string;
  constraints: PackingConstraints;
  solver: SolverId;
  totalBins: number;
  totalCost: number;
  avgUtil: number;
  maxCogOffset: number;
  solveTimeMs: number;
}

const SPEEDS = [0.5, 1, 2] as const;

function formatDelta(val: number, unit: string, lowerIsBetter: boolean, decimals = 1) {
  if (Math.abs(val) < 1e-6) {
    return { text: `±0${unit}`, cls: 'text-slate-300' };
  }
  const sign = val > 0 ? '+' : '';
  const good = lowerIsBetter ? val < 0 : val > 0;
  return {
    text: `${sign}${val.toFixed(decimals)}${unit}`,
    cls: good ? 'text-emerald-300' : 'text-rose-300',
  };
}

export function App() {
  const [activeView, setActiveView] = useState<ActiveView>('workbench');
  const [builtInPresets, setBuiltInPresets] = useState<PresetScenario[]>([]);
  const [customScenarios, setCustomScenarios] = useState<PresetScenario[]>(() =>
    loadCustomScenarios(),
  );
  const [editorState, setEditorState] = useState<{
    open: boolean;
    scenario: PresetScenario | null;
    isClone: boolean;
  }>({ open: false, scenario: null, isClone: false });

  const presets = useMemo(
    () => [...builtInPresets, ...customScenarios],
    [builtInPresets, customScenarios],
  );
  const [activePresetId, setActivePresetId] = useState<string>('');
  const [items, setItems] = useState<ItemSpec[]>([]);
  const [constraints, setConstraints] = useState<PackingConstraints | null>(null);
  const [constraintsDirty, setConstraintsDirty] = useState<boolean>(false);

  const [solver, setSolver] = useState<SolverId>('beam_setcover');
  const [mode, setMode] = useState<PackingMode>('single');
  const [twoLevelStage, setTwoLevelStage] = useState<TwoLevelStage>('stage2_spu');

  const [solution, setSolution] = useState<PackingSolution | null>(null);
  const [arenaResult, setArenaResult] = useState<ArenaResponse | null>(null);
  const [arenaLoading, setArenaLoading] = useState<boolean>(false);
  const [arenaStale, setArenaStale] = useState<boolean>(true);
  const [baseline, setBaseline] = useState<PinnedBaseline | null>(null);
  const [lockedBinIds, setLockedBinIds] = useState<string[]>([]);
  const [reoptReport, setReoptReport] = useState<ReoptimizeResponse | null>(null);
  const [reoptModalOpen, setReoptModalOpen] = useState<boolean>(false);
  const [manualOpen, setManualOpen] = useState<boolean>(false);

  const [activeBinIdx, setActiveBinIdx] = useState<number>(0);
  const [visibleStep, setVisibleStep] = useState<number>(1);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playSpeedIdx, setPlaySpeedIdx] = useState<number>(1); // 1x default
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const [showCoG, setShowCoG] = useState<boolean>(true);
  const [exploded, setExploded] = useState<boolean>(false);
  const [showLabels, setShowLabels] = useState<boolean>(false);

  const [backendOk, setBackendOk] = useState<boolean | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activePreset = useMemo(
    () => presets.find((p) => p.preset_id === activePresetId) ?? null,
    [presets, activePresetId],
  );

  const displayedBins = useMemo(() => {
    if (!solution) return [];
    if (solution.mode === 'two_level' && twoLevelStage === 'stage1_sku') {
      return solution.stage1_sku_bins ?? [];
    }
    return solution.bins;
  }, [solution, twoLevelStage]);

  const activeBin = useMemo(() => {
    if (displayedBins.length === 0) return null;
    return displayedBins[Math.min(activeBinIdx, displayedBins.length - 1)] ?? null;
  }, [displayedBins, activeBinIdx]);

  const runSolve = useCallback(
    async (
      preset: PresetScenario,
      orderItems: ItemSpec[],
      cons: PackingConstraints,
      selectedSolver: SolverId,
      selectedMode: PackingMode,
    ) => {
      const nonEmpty = orderItems.filter((it) => it.quantity > 0);
      if (nonEmpty.length === 0) {
        setErrorMsg('订单至少需要保留 1 件物料');
        return;
      }
      setLoading(true);
      setErrorMsg(null);
      setIsPlaying(false);
      setReoptReport(null);
      setLockedBinIds([]);
      setConstraintsDirty(false);
      try {
        const res = await solveOrder({
          items: nonEmpty,
          bin_types: preset.bin_types,
          constraints: cons,
          solver: selectedSolver,
          mode: selectedMode,
          time_limit_sec: 3.0,
        });
        setSolution(res);
        setTwoLevelStage('stage2_spu');
        setActiveBinIdx(0);
        setSelectedItemId(null);
        const firstCount = res.bins[0]?.placements.length ?? 0;
        setVisibleStep(Math.max(1, firstCount));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '求解失败');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Initial load: health check + presets + solve first preset
  useEffect(() => {
    fetchHealth()
      .then(() => setBackendOk(true))
      .catch(() => setBackendOk(false));

    fetchPresets()
      .then((list) => {
        setBuiltInPresets(list);
        const saved = loadCustomScenarios();
        setCustomScenarios(saved);
        const combined = [...list, ...saved];
        if (combined.length > 0) {
          const first = combined[0];
          const clonedItems = first.items.map((it) => ({ ...it }));
          const clonedCons = { ...first.constraints };
          setActivePresetId(first.preset_id);
          setItems(clonedItems);
          setConstraints(clonedCons);
          setMode(first.recommended_mode);
          setSolver(first.recommended_solver);
          void runSolve(
            first,
            clonedItems,
            clonedCons,
            first.recommended_solver,
            first.recommended_mode,
          );
        }
      })
      .catch((err) => {
        setErrorMsg(
          err instanceof Error
            ? `无法连接后端：${err.message}`
            : '无法连接后端，请确认 uvicorn 已启动在 8000 端口',
        );
      });
  }, [runSolve]);

  // SOP auto-play timer with variable speed
  const playSpeed = SPEEDS[playSpeedIdx];
  useEffect(() => {
    if (!isPlaying || !activeBin) return;
    const maxStep = activeBin.placements.length;
    if (visibleStep >= maxStep) {
      setIsPlaying(false);
      return;
    }
    const intervalMs = Math.round(700 / playSpeed);
    const timer = window.setTimeout(() => {
      setVisibleStep((prev) => Math.min(maxStep, prev + 1));
    }, intervalMs);
    return () => window.clearTimeout(timer);
  }, [isPlaying, visibleStep, activeBin, playSpeed]);

  const executeArena = useCallback(
    async (
      preset: PresetScenario,
      orderItems: ItemSpec[],
      cons: PackingConstraints,
      timeLimitSec = 3.0,
    ) => {
      const nonEmpty = orderItems.filter((it) => it.quantity > 0);
      if (nonEmpty.length === 0) return;
      setArenaLoading(true);
      setErrorMsg(null);
      try {
        const res = await runArena({
          items: nonEmpty,
          bin_types: preset.bin_types,
          constraints: cons,
          solvers: ['greedy_ffd', 'beam_setcover', 'exact_cpsat'],
          time_limit_sec: timeLimitSec,
        });
        setArenaResult(res);
        setArenaStale(false);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '算法竞技场求解失败');
      } finally {
        setArenaLoading(false);
      }
    },
    [],
  );

  const handleSelectPreset = (preset: PresetScenario) => {
    const clonedItems = preset.items.map((it) => ({ ...it }));
    const clonedCons = { ...preset.constraints };
    setActivePresetId(preset.preset_id);
    setItems(clonedItems);
    setConstraints(clonedCons);
    setBaseline(null);
    setArenaResult(null);
    setArenaStale(true);
    setMode(preset.recommended_mode);
    setSolver(preset.recommended_solver);
    if (activeView === 'arena') {
      void executeArena(preset, clonedItems, clonedCons, 3.0);
    } else {
      void runSolve(
        preset,
        clonedItems,
        clonedCons,
        preset.recommended_solver,
        preset.recommended_mode,
      );
    }
  };

  const handleSwitchView = (view: ActiveView) => {
    setActiveView(view);
    if (view === 'arena' && activePreset && constraints && (arenaStale || !arenaResult)) {
      void executeArena(activePreset, items, constraints, 3.0);
    } else if (view === 'workbench' && !solution && activePreset && constraints) {
      void runSolve(activePreset, items, constraints, solver, mode);
    }
  };

  const handleApplyArenaSolution = (sol: PackingSolution) => {
    setSolution(sol);
    setMode('single');
    if (
      sol.solver_name === 'greedy_ffd' ||
      sol.solver_name === 'beam_setcover' ||
      sol.solver_name === 'exact_cpsat'
    ) {
      setSolver(sol.solver_name);
    }
    setReoptReport(null);
    setLockedBinIds([]);
    setActiveBinIdx(0);
    setSelectedItemId(null);
    setIsPlaying(false);
    setVisibleStep(Math.max(1, sol.bins[0]?.placements.length ?? 1));
    setActiveView('workbench');
  };

  const handleSaveCustomScenario = (scenario: PresetScenario, isNew: boolean) => {
    setCustomScenarios((prev) => {
      const next = isNew
        ? [...prev, scenario]
        : prev.map((s) => (s.preset_id === scenario.preset_id ? scenario : s));
      saveCustomScenarios(next);
      return next;
    });
    setEditorState({ open: false, scenario: null, isClone: false });
    const clonedItems = scenario.items.map((it) => ({ ...it }));
    const clonedCons = { ...scenario.constraints };
    setActivePresetId(scenario.preset_id);
    setItems(clonedItems);
    setConstraints(clonedCons);
    setBaseline(null);
    setArenaResult(null);
    setArenaStale(true);
    setMode(scenario.recommended_mode);
    setSolver(scenario.recommended_solver);
    if (activeView === 'arena') {
      void executeArena(scenario, clonedItems, clonedCons, 3.0);
    } else {
      void runSolve(
        scenario,
        clonedItems,
        clonedCons,
        scenario.recommended_solver,
        scenario.recommended_mode,
      );
    }
  };

  const handleDeleteCustomScenario = (presetId: string) => {
    if (!window.confirm('确定要删除这个自定义场景吗？')) return;
    const nextCustom = customScenarios.filter((s) => s.preset_id !== presetId);
    setCustomScenarios(nextCustom);
    saveCustomScenarios(nextCustom);

    if (activePresetId === presetId) {
      const fallback = builtInPresets[0] ?? nextCustom[0];
      if (fallback) {
        handleSelectPreset(fallback);
      } else {
        setActivePresetId('');
        setSolution(null);
      }
    }
  };

  const handleSelectSolver = (nextSolver: SolverId) => {
    setSolver(nextSolver);
    if (activePreset && constraints) {
      void runSolve(activePreset, items, constraints, nextSolver, mode);
    }
  };

  const handleSelectMode = (nextMode: PackingMode) => {
    setMode(nextMode);
    if (activePreset && constraints) {
      void runSolve(activePreset, items, constraints, solver, nextMode);
    }
  };

  const handleToggleConstraint = (
    key:
      | 'enable_must_link'
      | 'enable_fragile_check'
      | 'enable_cog_check'
      | 'enable_weight_limit'
      | 'enable_up_only'
      | 'enable_cannot_link',
  ) => {
    if (!constraints || !activePreset) return;
    const next = { ...constraints, [key]: !constraints[key] };
    setConstraints(next);
    setArenaStale(true);
    void runSolve(activePreset, items, next, solver, mode);
  };

  const handleChangeConstraintNumber = (
    key: 'min_support_ratio' | 'max_cog_offset_ratio' | 'weight_waste_volume' | 'weight_cog_deviation',
    value: number,
  ) => {
    if (!constraints) return;
    setConstraints({ ...constraints, [key]: value });
    setConstraintsDirty(true);
  };

  const handleApplyConstraints = () => {
    if (!activePreset || !constraints) return;
    setArenaStale(true);
    void runSolve(activePreset, items, constraints, solver, mode);
  };

  const handleUpdateItemQty = (skuIndex: number, delta: number) => {
    if (!activePreset || !constraints) return;
    const nextItems = items.map((it, idx) =>
      idx === skuIndex ? { ...it, quantity: Math.max(0, it.quantity + delta) } : it,
    );
    if (nextItems.every((it) => it.quantity === 0)) return;
    setItems(nextItems);
    setArenaStale(true);
    void runSolve(activePreset, nextItems, constraints, solver, mode);
  };

  const handleTogglePinBaseline = () => {
    if (baseline) {
      setBaseline(null);
      return;
    }
    if (!solution || !constraints) return;
    const effectiveCost =
      solution.mode === 'two_level' && typeof solution.metadata?.total_two_level_cost === 'number'
        ? (solution.metadata.total_two_level_cost as number)
        : solution.summary.total_cost;
    setBaseline({
      label: solution.solver_label,
      constraints: { ...constraints },
      solver,
      totalBins: solution.summary.total_bins,
      totalCost: effectiveCost,
      avgUtil: solution.summary.avg_volume_utilization,
      maxCogOffset: solution.summary.max_cog_offset_ratio,
      solveTimeMs: solution.summary.solve_time_ms,
    });
  };

  const handleRestoreBaseline = () => {
    if (!baseline || !activePreset) return;
    const restored = { ...baseline.constraints };
    setConstraints(restored);
    setSolver(baseline.solver);
    setArenaStale(true);
    void runSolve(activePreset, items, restored, baseline.solver, mode);
  };

  const handleToggleBinLock = (binId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setLockedBinIds((prev) =>
      prev.includes(binId) ? prev.filter((id) => id !== binId) : [...prev, binId],
    );
  };

  const handleSubmitReoptimize = async (payload: {
    lockedBinIds: string[];
    addedItems: ItemSpec[];
    removedInstanceIds: string[];
  }) => {
    if (!solution || !activePreset || !constraints) return;
    setLoading(true);
    setErrorMsg(null);
    setIsPlaying(false);
    try {
      const resp = await reoptimizeOrder({
        current_bins: solution.bins,
        locked_bin_ids: payload.lockedBinIds,
        added_items: payload.addedItems,
        removed_instance_ids: payload.removedInstanceIds,
        bin_types: activePreset.bin_types,
        constraints,
        solver: solver === 'greedy_ffd' ? 'greedy_ffd' : 'beam_setcover',
      });
      setSolution(resp.reoptimized_solution);
      setReoptReport(resp);
      setLockedBinIds(
        resp.reoptimized_solution.bins.filter((b) => b.locked).map((b) => b.bin_id),
      );
      setReoptModalOpen(false);
      // Jump viewport to the first unlocked / urgent-modified bin for immediate visual feedback
      const targetIdx = resp.reoptimized_solution.bins.findIndex(
        (b) => !b.locked && b.placements.some((p) => p.instance_id.startsWith('URG-')),
      );
      const nextIdx = targetIdx >= 0 ? targetIdx : 0;
      setActiveBinIdx(nextIdx);
      const nextBin = resp.reoptimized_solution.bins[nextIdx];
      setVisibleStep(Math.max(1, nextBin?.placements.length ?? 1));
      const urgentItem = nextBin?.placements.find((p) => p.instance_id.startsWith('URG-'));
      setSelectedItemId(urgentItem?.instance_id ?? null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '局部重优化失败');
    } finally {
      setLoading(false);
    }
  };

  const handleSwitchTwoLevelStage = (nextStage: TwoLevelStage) => {
    setTwoLevelStage(nextStage);
    setActiveBinIdx(0);
    setSelectedItemId(null);
    setIsPlaying(false);
    const targetBins =
      nextStage === 'stage1_sku' ? (solution?.stage1_sku_bins ?? []) : (solution?.bins ?? []);
    setVisibleStep(Math.max(1, targetBins[0]?.placements.length ?? 1));
  };

  const handleSwitchBin = (idx: number) => {
    setActiveBinIdx(idx);
    setSelectedItemId(null);
    setIsPlaying(false);
    const count = displayedBins[idx]?.placements.length ?? 0;
    setVisibleStep(Math.max(1, count));
  };

  const handleTogglePlay = () => {
    if (!activeBin) return;
    if (!isPlaying && visibleStep >= activeBin.placements.length) {
      setVisibleStep(1);
      setIsPlaying(true);
    } else {
      setIsPlaying((p) => !p);
    }
  };

  const maxStep = activeBin?.placements.length ?? 1;
  const currentPlacement =
    activeBin?.placements.find((p) => p.instance_id === selectedItemId) ??
    activeBin?.placements.find((p) => p.step_order === visibleStep) ??
    null;

  const currentEffectiveCost =
    solution?.mode === 'two_level' && typeof solution.metadata?.total_two_level_cost === 'number'
      ? (solution.metadata.total_two_level_cost as number)
      : (solution?.summary.total_cost ?? 0);

  // Telemetry hint pill from solver metadata
  const solverTelemetry = useMemo(() => {
    if (!solution) return null;
    const m = solution.metadata ?? {};
    if (solution.solver_name === 'beam_setcover' && typeof m.patterns_generated === 'number') {
      return `束搜索生成 ${m.patterns_generated} 个候选模式 · HiGHS MILP ${m.milp_solve_ms ?? 0}ms`;
    }
    if (solution.solver_name === 'exact_cpsat' && typeof m.formulation === 'string') {
      const tag =
        m.formulation === 'monolithic_exact_cpsat'
          ? '整体精确 CP-SAT 模型'
          : '逻辑分解 + 单箱 CP-SAT 精化';
      const branches = typeof m.branches === 'number' ? ` · 分支 ${m.branches}` : '';
      return `${tag}${branches}`;
    }
    if (solution.solver_name === 'reoptimize' && typeof m.strategy === 'string') {
      return m.strategy === 'in_place_insertion'
        ? '策略：原位剩余空间插箱（最小返工）'
        : '策略：未锁箱池重排（降低新增箱数）';
    }
    return solution.solver_label;
  }, [solution]);

  const totalItemsCount = useMemo(
    () => items.reduce((acc, it) => acc + it.quantity, 0),
    [items],
  );
  const scenarioTitle = activePreset?.title ?? 'SmartPack 订单';

  return (
    <>
    <div className="flex h-screen flex-col bg-slate-950 text-slate-100 print:hidden">
      {/* Top Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/85 px-5 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/20 text-sky-400">
            <Box className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight">SmartPack OR</h1>
            <p className="text-xs text-slate-400">
              物理感知 3D 智能分箱决策系统 · 精确求解 · 束搜索集合覆盖 · 算法竞技场
            </p>
          </div>

          {/* 2-View Primary Navigation */}
          <nav className="ml-2 flex items-center rounded-lg border border-slate-700/80 bg-slate-950 p-1 text-xs">
            <button
              type="button"
              onClick={() => handleSwitchView('workbench')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
                activeView === 'workbench'
                  ? 'bg-sky-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <LayoutDashboard className="h-3.5 w-3.5" />
              3D SOP 工作台
            </button>
            <button
              type="button"
              onClick={() => handleSwitchView('arena')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
                activeView === 'arena'
                  ? 'bg-amber-400 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Trophy className="h-3.5 w-3.5" />
              算法竞技场
            </button>
          </nav>
        </div>

        {/* Mode & Solver Switchers (Workbench only) */}
        <div className="flex flex-wrap items-center gap-2">
          {activeView === 'workbench' && (
            <>
              <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950 p-1 text-xs">
                <button
                  onClick={() => handleSelectMode('single')}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1.5 font-medium transition ${
                    mode === 'single'
                      ? 'bg-indigo-500 text-white'
                      : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <Package className="h-3.5 w-3.5" />
                  单级分箱
                </button>
                <button
                  onClick={() => handleSelectMode('two_level')}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1.5 font-medium transition ${
                    mode === 'two_level'
                      ? 'bg-indigo-500 text-white'
                      : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <Boxes className="h-3.5 w-3.5" />
                  两级 (SKU→SPU)
                </button>
              </div>

              <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950 p-1 text-xs">
                <button
                  onClick={() => handleSelectSolver('beam_setcover')}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1.5 font-medium transition ${
                    solver === 'beam_setcover'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  束搜索+HiGHS
                </button>
                <button
                  onClick={() => handleSelectSolver('exact_cpsat')}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1.5 font-medium transition ${
                    solver === 'exact_cpsat'
                      ? 'bg-emerald-400 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  CP-SAT 精确
                </button>
                <button
                  onClick={() => handleSelectSolver('greedy_ffd')}
                  className={`rounded-md px-2.5 py-1.5 font-medium transition ${
                    solver === 'greedy_ffd'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  贪心 FFD
                </button>
              </div>
            </>
          )}

          <button
            type="button"
            onClick={() => setManualOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-sky-400/60 hover:bg-slate-900 hover:text-sky-200"
            title="打开内置完整使用说明书"
          >
            <BookOpen className="h-3.5 w-3.5 text-sky-400" />
            使用说明书
          </button>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
              backendOk
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-rose-500/15 text-rose-300'
            }`}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {backendOk ? `在线 (${presets.length} 场景)` : '后端未连接'}
          </span>
        </div>
      </header>

      {activeView === 'arena' ? (
        <ArenaView
          presets={presets}
          activePresetId={activePresetId}
          constraints={constraints}
          totalItemsCount={totalItemsCount}
          arenaResult={arenaResult}
          loading={arenaLoading}
          onSelectPreset={handleSelectPreset}
          onRunArena={(tl) => {
            if (activePreset && constraints) {
              void executeArena(activePreset, items, constraints, tl);
            }
          }}
          onApplySolutionToWorkbench={handleApplyArenaSolution}
          onCreateScenario={() => setEditorState({ open: true, scenario: null, isClone: false })}
        />
      ) : (
      /* Main 3-column Workspace */
      <main className="grid flex-1 grid-cols-12 gap-3.5 overflow-hidden p-3.5">
        {/* Left Sidebar */}
        <OrderSidebar
          presets={presets}
          activePresetId={activePresetId}
          activePreset={activePreset}
          items={items}
          constraints={constraints}
          constraintsDirty={constraintsDirty}
          loading={loading}
          hasSolution={Boolean(solution)}
          hasBaseline={Boolean(baseline)}
          isTwoLevel={mode === 'two_level'}
          showCoG={showCoG}
          exploded={exploded}
          showLabels={showLabels}
          onSelectPreset={handleSelectPreset}
          onToggleConstraint={handleToggleConstraint}
          onChangeConstraintNumber={handleChangeConstraintNumber}
          onApplyConstraints={handleApplyConstraints}
          onUpdateItemQty={handleUpdateItemQty}
          onTogglePinBaseline={handleTogglePinBaseline}
          onOpenReoptimize={() => setReoptModalOpen(true)}
          onCreateScenario={() => setEditorState({ open: true, scenario: null, isClone: false })}
          onEditScenario={(p) => setEditorState({ open: true, scenario: p, isClone: false })}
          onCloneScenario={(p) => setEditorState({ open: true, scenario: p, isClone: true })}
          onDeleteScenario={handleDeleteCustomScenario}
          onChangeShowCoG={setShowCoG}
          onChangeExploded={setExploded}
          onChangeShowLabels={setShowLabels}
        />

        {/* Center Stage */}
        <section className="col-span-6 flex flex-col gap-2 overflow-hidden">
          {errorMsg && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs text-rose-200">
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {errorMsg}
              </span>
              <button onClick={() => setErrorMsg(null)} className="hover:text-white">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* What-If Pin-Baseline Delta Banner */}
          {baseline && solution && (() => {
            const dBins = formatDelta(
              solution.summary.total_bins - baseline.totalBins,
              '箱',
              true,
              0,
            );
            const dCost = formatDelta(currentEffectiveCost - baseline.totalCost, '元', true, 1);
            const dUtil = formatDelta(
              (solution.summary.avg_volume_utilization - baseline.avgUtil) * 100,
              '%',
              false,
              1,
            );
            const dCog = formatDelta(
              (solution.summary.max_cog_offset_ratio - baseline.maxCogOffset) * 100,
              '%',
              true,
              1,
            );
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-violet-400/45 bg-violet-500/15 px-3 py-1.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="flex items-center gap-1 font-semibold text-violet-200">
                    <Pin className="h-3 w-3" />
                    What-If 对比基准
                  </span>
                  <span>
                    箱数 <strong className={dBins.cls}>{dBins.text}</strong>
                  </span>
                  <span>
                    成本 <strong className={dCost.cls}>{dCost.text}</strong>
                  </span>
                  <span>
                    装载率 <strong className={dUtil.cls}>{dUtil.text}</strong>
                  </span>
                  <span>
                    最大重心偏移 <strong className={dCog.cls}>{dCog.text}</strong>
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleRestoreBaseline}
                    className="flex items-center gap-1 rounded bg-violet-500/25 px-2 py-0.5 text-[10px] text-violet-100 hover:bg-violet-500/40"
                  >
                    <Undo2 className="h-3 w-3" />
                    恢复基准
                  </button>
                  <button
                    type="button"
                    onClick={() => setBaseline(null)}
                    className="text-violet-300 hover:text-white"
                    title="清除基准"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Re-optimization Stability Banner */}
          {reoptReport && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-cyan-400/45 bg-cyan-500/15 px-3 py-1.5 text-[11px] text-cyan-100">
              <div className="flex items-center gap-2">
                <Zap className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
                <span>{reoptReport.notes}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {activePreset && constraints && (
                  <button
                    type="button"
                    onClick={() => runSolve(activePreset, items, constraints, solver, mode)}
                    className="rounded bg-cyan-500/25 px-2 py-0.5 text-[10px] text-cyan-100 hover:bg-cyan-500/40"
                  >
                    重置原单
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setReoptReport(null)}
                  className="text-cyan-300 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Solution KPI Strip */}
          {solution && (
            <div className="grid grid-cols-5 gap-2">
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
                <div className="text-[10px] text-slate-400">
                  {solution.mode === 'two_level' ? '两级用箱 (SKU→SPU)' : '总用箱数 (LB)'}
                </div>
                <div className="mt-0.5 text-sm font-bold text-sky-300">
                  {solution.mode === 'two_level' ? (
                    <>
                      {solution.stage1_sku_bins?.length ?? 0} → {solution.bins.length} 箱
                    </>
                  ) : (
                    <>
                      {solution.summary.total_bins} 箱
                      {solution.lower_bound && (
                        <span className="ml-1 text-[10px] font-normal text-slate-400">
                          (≥{solution.lower_bound.min_bins_1d_milp})
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
                <div className="text-[10px] text-slate-400">
                  {solution.mode === 'two_level' ? '两级总箱材成本' : '纸箱总成本'}
                </div>
                <div className="mt-0.5 text-sm font-bold text-emerald-300">
                  ¥{currentEffectiveCost.toFixed(1)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
                <div className="text-[10px] text-slate-400">平均装载率</div>
                <div className="mt-0.5 text-sm font-bold text-indigo-300">
                  {(solution.summary.avg_volume_utilization * 100).toFixed(1)}%
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
                <div className="text-[10px] text-slate-400">成本 Gap / 状态</div>
                <div className="mt-0.5 text-sm font-bold text-amber-300">
                  {solution.status === 'optimal'
                    ? '0.0% 最优'
                    : solution.summary.optimality_gap_cost_pct !== null
                      ? `${solution.summary.optimality_gap_cost_pct.toFixed(1)}%`
                      : '--'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
                <div className="text-[10px] text-slate-400">求解耗时</div>
                <div className="mt-0.5 text-sm font-bold text-slate-100">
                  {solution.summary.solve_time_ms.toFixed(0)} ms
                </div>
              </div>
            </div>
          )}

          {/* Two-Level Stage Switcher */}
          {solution?.mode === 'two_level' && solution.stage1_sku_bins && (
            <div className="flex items-center justify-between rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 text-xs">
              <span className="font-medium text-indigo-200">
                华为两级包装流程视图（点击切换查看小箱 / 大箱）
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSwitchTwoLevelStage('stage1_sku')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    twoLevelStage === 'stage1_sku'
                      ? 'bg-indigo-500 text-white'
                      : 'bg-slate-950/70 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  阶段 1 · SKU 小箱 ({solution.stage1_sku_bins.length})
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchTwoLevelStage('stage2_spu')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    twoLevelStage === 'stage2_spu'
                      ? 'bg-indigo-500 text-white'
                      : 'bg-slate-950/70 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  阶段 2 · SPU 大箱 ({solution.bins.length})
                </button>
              </div>
            </div>
          )}

          {/* Multi-Bin Selector Tabs with Inline Lock Toggle */}
          {displayedBins.length > 0 && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {displayedBins.map((b, idx) => {
                  const isCur = idx === activeBinIdx;
                  const isLocked = lockedBinIds.includes(b.bin_id) || b.locked;
                  return (
                    <div
                      key={b.bin_id}
                      onClick={() => handleSwitchBin(idx)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') handleSwitchBin(idx);
                      }}
                      className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                        isCur
                          ? isLocked
                            ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                            : 'border-sky-400 bg-sky-500/20 text-sky-200'
                          : isLocked
                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-200/80'
                            : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      {mode === 'single' && (
                        <button
                          type="button"
                          onClick={(e) => handleToggleBinLock(b.bin_id, e)}
                          title={isLocked ? '点击解锁此箱' : '点击锁定为已封箱体（急单重优化时免拆）'}
                          className="rounded p-0.5 hover:bg-slate-950/60"
                        >
                          {isLocked ? (
                            <Lock className="h-3 w-3 text-amber-300" />
                          ) : (
                            <Unlock className="h-3 w-3 text-slate-500 hover:text-slate-200" />
                          )}
                        </button>
                      )}
                      <span className="font-semibold">{b.bin_id}</span>
                      <span className="text-[10px] opacity-80">{b.bin_type_id}</span>
                      <span className="rounded bg-slate-950/70 px-1.5 py-0.5 text-[10px]">
                        {(b.volume_utilization * 100).toFixed(0)}% · {b.placements.length}
                        {b.level === 'spu' ? '小箱' : '件'}
                      </span>
                      {!b.validation.is_feasible && (
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                      )}
                    </div>
                  );
                })}
              </div>
              {solverTelemetry && (
                <span className="hidden shrink-0 rounded-md border border-slate-800 bg-slate-900/80 px-2 py-1 text-[10px] text-slate-400 xl:inline">
                  {solverTelemetry}
                </span>
              )}
            </div>
          )}

          {/* 3D Interactive Canvas */}
          <div className="relative min-h-0 flex-1">
            <PackingCanvas3D
              bin={activeBin}
              constraints={constraints ?? undefined}
              visibleStep={visibleStep}
              selectedItemId={selectedItemId}
              onSelectItem={setSelectedItemId}
              showCoG={showCoG}
              exploded={exploded}
              showLabels={showLabels}
              isLocked={Boolean(activeBin && lockedBinIds.includes(activeBin.bin_id))}
            />
            {loading && (
              <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-slate-950/60 backdrop-blur-[1px]">
                <div className="flex items-center gap-2 rounded-lg border border-sky-500/40 bg-slate-900 px-4 py-2.5 text-xs font-medium text-sky-200">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  <span>正在运行运筹优化求解器...</span>
                </div>
              </div>
            )}
          </div>

          {/* Upgraded SOP Step Animation Player */}
          <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-2 text-xs">
            <button
              type="button"
              onClick={() => {
                setIsPlaying(false);
                setVisibleStep(1);
              }}
              disabled={!activeBin}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
              title="回到第 1 步"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setIsPlaying(false);
                setVisibleStep((s) => Math.max(1, s - 1));
              }}
              disabled={!activeBin || visibleStep <= 1}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
              title="上一步"
            >
              <StepBack className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={!activeBin}
              className="flex h-7 w-8 items-center justify-center rounded-md bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-40"
              title={isPlaying ? '暂停播放' : '自动播放 SOP 装箱动画'}
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => {
                setIsPlaying(false);
                setVisibleStep((s) => Math.min(maxStep, s + 1));
              }}
              disabled={!activeBin || visibleStep >= maxStep}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
              title="下一步"
            >
              <StepForward className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPlaySpeedIdx((i) => (i + 1) % SPEEDS.length)}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-sky-300 hover:bg-slate-800"
              title="切换动画倍速"
            >
              {playSpeed}×
            </button>

            <Layers className="ml-1 h-4 w-4 text-sky-400" />
            <input
              type="range"
              min={1}
              max={Math.max(1, maxStep)}
              value={Math.min(visibleStep, maxStep)}
              onChange={(e) => {
                setIsPlaying(false);
                setVisibleStep(Number(e.target.value));
              }}
              className="flex-1 accent-sky-500"
            />
            <span className="w-14 text-right font-mono text-sky-300">
              {Math.min(visibleStep, maxStep)} / {maxStep}
            </span>
          </div>
        </section>

        {/* Right Sidebar: Physics Audit + SOP Step List */}
        <aside className="col-span-3 flex flex-col gap-3 overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 text-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              <span>物理体检 & 打包 SOP</span>
            </div>
            {activeBin && (
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  activeBin.validation.is_feasible
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                {activeBin.validation.is_feasible ? '体检全绿' : '存在告警'}
              </span>
            )}
          </div>

          {activeBin && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-slate-950/70 p-2">
                  <div className="truncate text-[10px] text-slate-400" title={activeBin.bin_name}>
                    {activeBin.bin_name} ({activeBin.length}×{activeBin.width}×{activeBin.height})
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-sky-300">
                    装载率 {(activeBin.volume_utilization * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-lg bg-slate-950/70 p-2">
                  <div className="text-[10px] text-slate-400">单箱载重 / 限重</div>
                  <div className="mt-0.5 text-sm font-bold text-emerald-300">
                    {activeBin.total_weight_kg.toFixed(1)} / {activeBin.max_weight_kg} kg
                  </div>
                </div>
              </div>

              {/* CoG Diagnostics Strip */}
              <div className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-950/60 px-2.5 py-1.5 text-[10px]">
                <span className="text-slate-400">重心偏移 (dx / dy / z)</span>
                <span
                  className={`font-mono font-semibold ${
                    activeBin.cog.is_within_safe_zone ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {(activeBin.cog.dx_ratio * 100).toFixed(1)}% /{' '}
                  {(activeBin.cog.dy_ratio * 100).toFixed(1)}% /{' '}
                  {(activeBin.cog.z_ratio * 100).toFixed(1)}%
                </span>
              </div>

              {/* 6 Physics Badges */}
              <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                {(
                  [
                    ['无碰撞', activeBin.validation.no_overlap_ok],
                    ['支撑达标', activeBin.validation.support_ok],
                    ['重心居中', activeBin.validation.cog_ok],
                    ['易碎安全', activeBin.validation.fragile_ok],
                    ['承重达标', activeBin.validation.load_bearing_ok],
                    ['互斥合规', activeBin.validation.cannot_link_ok],
                  ] as const
                ).map(([label, ok]) => (
                  <div
                    key={label}
                    className={`rounded-md border px-2 py-1 text-center font-medium ${
                      ok
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    {ok ? '✓ ' : '✗ '}
                    {label}
                  </div>
                ))}
              </div>

              {/* Violation Details (shown if any constraint violated) */}
              {activeBin.validation.violations.length > 0 && (
                <div className="max-h-20 overflow-y-auto rounded-lg border border-rose-500/35 bg-rose-500/10 p-2 text-[10px] text-rose-200">
                  {activeBin.validation.violations.map((v, i) => (
                    <div key={i}>• {v}</div>
                  ))}
                </div>
              )}

              {/* Current Step / Selected Item SOP Card */}
              {currentPlacement && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5 leading-relaxed text-sky-100">
                  <div className="mb-1 flex items-center justify-between gap-2 font-semibold text-sky-300">
                    <span className="truncate">
                      #{currentPlacement.step_order} {currentPlacement.name}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-sky-200/80">
                      {currentPlacement.instance_id}
                    </span>
                  </div>
                  <div className="mb-1.5 flex flex-wrap gap-1 text-[9px] font-semibold">
                    {currentPlacement.instance_id.startsWith('URG-') && (
                      <span className="rounded bg-cyan-400/25 px-1.5 py-0.5 text-cyan-200">
                        ⚡ 急单新增
                      </span>
                    )}
                    {currentPlacement.fragile && (
                      <span className="rounded bg-rose-500/25 px-1.5 py-0.5 text-rose-200">
                        ⚠ 易碎禁压
                      </span>
                    )}
                    {currentPlacement.up_only && (
                      <span className="rounded bg-amber-500/25 px-1.5 py-0.5 text-amber-200">
                        ↑ 务必立放
                      </span>
                    )}
                    {currentPlacement.must_link_group && (
                      <span className="rounded bg-indigo-500/30 px-1.5 py-0.5 text-indigo-200">
                        组:{currentPlacement.must_link_group}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px]">{currentPlacement.sop_instruction}</p>
                  <div className="mt-1.5 flex flex-wrap gap-2 text-[10px] text-slate-300">
                    <span>支撑 {(currentPlacement.support_ratio * 100).toFixed(0)}%</span>
                    <span>·</span>
                    <span>
                      上方承重 {currentPlacement.load_above_kg.toFixed(2)}
                      {currentPlacement.max_load_above_kg !== null
                        ? ` / ${currentPlacement.max_load_above_kg}kg`
                        : 'kg'}
                    </span>
                  </div>

                  {currentPlacement.children_summary && currentPlacement.children_summary.length > 0 && (
                    <div className="mt-2 border-t border-sky-500/20 pt-1.5">
                      <div className="mb-1 text-[10px] font-semibold text-indigo-300">
                        小箱内含物料清单（共 {currentPlacement.children_summary.length} 件）：
                      </div>
                      <ul className="max-h-24 space-y-0.5 overflow-y-auto text-[10px] text-slate-200">
                        {currentPlacement.children_summary.map((line, i) => (
                          <li key={i} className="truncate">
                            • {line}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* Scrollable SOP Step List */}
              <div className="flex-1 space-y-1.5 overflow-y-auto pr-1">
                {activeBin.placements.map((p) => {
                  const isSel =
                    p.instance_id === selectedItemId ||
                    (!selectedItemId && p.step_order === visibleStep);
                  const isUrgent = p.instance_id.startsWith('URG-');
                  return (
                    <button
                      key={p.instance_id}
                      type="button"
                      onClick={() => {
                        setIsPlaying(false);
                        setSelectedItemId(p.instance_id);
                        setVisibleStep(Math.max(visibleStep, p.step_order));
                      }}
                      className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left transition ${
                        isSel
                          ? 'border-sky-400 bg-sky-500/15 text-slate-100'
                          : isUrgent
                            ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-100'
                            : 'border-slate-800/80 bg-slate-950/50 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-sm"
                          style={{ backgroundColor: p.color }}
                        />
                        <span className="truncate font-medium">
                          {p.step_order}. {p.name}
                          {isUrgent ? ' ⚡' : ''}
                          {p.fragile ? ' ⚠' : ''}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-400">
                        {p.weight_kg}kg
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* SOP Export & Print Action Bar */}
              {solution && (
                <div className="grid grid-cols-3 gap-1.5 border-t border-slate-800 pt-2.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="flex items-center justify-center gap-1 rounded-md border border-slate-700 bg-slate-950 py-1.5 font-medium text-slate-200 hover:border-sky-400/60 hover:text-sky-200"
                    title="打印或另存为 PDF 仓库作业单"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    打印箱单
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadSopCsv(solution, scenarioTitle)}
                    className="flex items-center justify-center gap-1 rounded-md border border-slate-700 bg-slate-950 py-1.5 font-medium text-slate-200 hover:border-emerald-400/60 hover:text-emerald-200"
                    title="导出 Excel 可直接打开的 UTF-8 CSV"
                  >
                    <Download className="h-3.5 w-3.5" />
                    导出 CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadSopJson(solution, scenarioTitle)}
                    className="flex items-center justify-center gap-1 rounded-md border border-slate-700 bg-slate-950 py-1.5 font-medium text-slate-200 hover:border-indigo-400/60 hover:text-indigo-200"
                    title="导出完整 JSON 方案"
                  >
                    <FileJson className="h-3.5 w-3.5" />
                    JSON
                  </button>
                </div>
              )}
            </>
          )}
        </aside>
      </main>
      )}

      {/* Urgent Order Local Re-optimization Modal */}
      <ReoptimizeModal
        isOpen={reoptModalOpen}
        onClose={() => setReoptModalOpen(false)}
        currentBins={solution?.bins ?? []}
        initialLockedBinIds={lockedBinIds}
        loading={loading}
        onSubmit={handleSubmitReoptimize}
      />

      {/* Custom Scenario Create / Edit / Clone Modal */}
      <ScenarioEditorModal
        isOpen={editorState.open}
        editingScenario={editorState.scenario}
        isClone={editorState.isClone}
        allPresets={presets}
        onClose={() => setEditorState({ open: false, scenario: null, isClone: false })}
        onSave={handleSaveCustomScenario}
      />

      {/* Built-in Interactive User Manual Modal */}
      <UserManualModal isOpen={manualOpen} onClose={() => setManualOpen(false)} />
    </div>
    <PrintableSopSheet solution={solution} scenarioTitle={scenarioTitle} />
    </>
  );
}

export default App;
