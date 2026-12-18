import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Minus,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Zap,
} from 'lucide-react';
import type { ItemSpec, PackingConstraints, PresetScenario } from '../types/packing';
import { isCustomScenarioId } from '../utils/customScenarios';

interface OrderSidebarProps {
  presets: PresetScenario[];
  activePresetId: string;
  activePreset: PresetScenario | null;
  items: ItemSpec[];
  constraints: PackingConstraints | null;
  constraintsDirty: boolean;
  loading: boolean;
  hasSolution: boolean;
  hasBaseline: boolean;
  isTwoLevel: boolean;
  showCoG: boolean;
  exploded: boolean;
  showLabels: boolean;
  onSelectPreset: (preset: PresetScenario) => void;
  onToggleConstraint: (
    key:
      | 'enable_must_link'
      | 'enable_fragile_check'
      | 'enable_cog_check'
      | 'enable_weight_limit'
      | 'enable_up_only'
      | 'enable_cannot_link',
  ) => void;
  onChangeConstraintNumber: (
    key: 'min_support_ratio' | 'max_cog_offset_ratio' | 'weight_waste_volume' | 'weight_cog_deviation',
    value: number,
  ) => void;
  onApplyConstraints: () => void;
  onUpdateItemQty: (skuIndex: number, delta: number) => void;
  onTogglePinBaseline: () => void;
  onOpenReoptimize: () => void;
  onCreateScenario: () => void;
  onEditScenario: (preset: PresetScenario) => void;
  onCloneScenario: (preset: PresetScenario) => void;
  onDeleteScenario: (presetId: string) => void;
  onChangeShowCoG: (v: boolean) => void;
  onChangeExploded: (v: boolean) => void;
  onChangeShowLabels: (v: boolean) => void;
}

export const OrderSidebar: React.FC<OrderSidebarProps> = ({
  presets,
  activePresetId,
  activePreset,
  items,
  constraints,
  constraintsDirty,
  loading,
  hasSolution,
  hasBaseline,
  isTwoLevel,
  showCoG,
  exploded,
  showLabels,
  onSelectPreset,
  onToggleConstraint,
  onChangeConstraintNumber,
  onApplyConstraints,
  onUpdateItemQty,
  onTogglePinBaseline,
  onOpenReoptimize,
  onCreateScenario,
  onEditScenario,
  onCloneScenario,
  onDeleteScenario,
  onChangeShowCoG,
  onChangeExploded,
  onChangeShowLabels,
}) => {
  const [manifestOpen, setManifestOpen] = useState(false);
  const [slidersOpen, setSlidersOpen] = useState(true);

  const totalUnits = items.reduce((acc, it) => acc + it.quantity, 0);

  return (
    <aside className="col-span-3 flex flex-col gap-3 overflow-y-auto rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
      {/* Scenarios */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <SlidersHorizontal className="h-4 w-4 text-sky-400" />
          <span>切换场景（{presets.length} 套）</span>
        </div>
        <div className="flex items-center gap-1.5">
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />}
          <button
            type="button"
            onClick={onCreateScenario}
            className="flex items-center gap-1 rounded-md border border-sky-500/45 bg-sky-500/15 px-2 py-1 text-[10px] font-semibold text-sky-200 transition hover:bg-sky-500/25"
            title="新建自定义场景（支持表格编辑与 CSV/JSON 导入）"
          >
            <Plus className="h-3 w-3" />
            新建
          </button>
        </div>
      </div>

      <div className="space-y-1.5">
        {presets.map((p) => {
          const isActive = p.preset_id === activePresetId;
          const isCustom = isCustomScenarioId(p.preset_id);
          return (
            <div
              key={p.preset_id}
              role="button"
              tabIndex={0}
              onClick={() => onSelectPreset(p)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onSelectPreset(p);
              }}
              className={`group w-full cursor-pointer rounded-lg border p-2 text-left text-xs transition ${
                isActive
                  ? 'border-sky-400 bg-sky-500/15 shadow-sm shadow-sky-500/10'
                  : 'border-slate-800 bg-slate-950/60 hover:border-slate-700 hover:bg-slate-900'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={`truncate font-semibold ${
                      isActive ? 'text-sky-300' : 'text-slate-200'
                    }`}
                  >
                    {p.title}
                  </span>
                  {isCustom && (
                    <span className="shrink-0 rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] font-semibold text-emerald-300">
                      自定义
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {isCustom ? (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditScenario(p);
                        }}
                        title="编辑此自定义场景"
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteScenario(p.preset_id);
                        }}
                        title="删除此自定义场景"
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloneScenario(p);
                      }}
                      title="复制此内置场景并另存为自定义场景"
                      className="rounded p-1 text-slate-500 opacity-70 hover:bg-slate-800 hover:text-sky-300 group-hover:opacity-100"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                  )}
                  {isActive && (
                    <span className="ml-0.5 rounded bg-sky-500/25 px-1.5 py-0.5 text-[9px] text-sky-200">
                      当前
                    </span>
                  )}
                </div>
              </div>
              <div className="mt-0.5 truncate text-[10px] leading-snug text-slate-400">
                {p.subtitle}
              </div>
            </div>
          );
        })}
      </div>

      {/* Dual Decision Actions: What-If Pin Baseline + Urgent Re-optimization */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={!hasSolution}
          onClick={onTogglePinBaseline}
          className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-[11px] font-semibold transition disabled:opacity-40 ${
            hasBaseline
              ? 'border-violet-400 bg-violet-500/20 text-violet-200 hover:bg-violet-500/30'
              : 'border-slate-700 bg-slate-950 text-slate-200 hover:border-violet-400/60 hover:text-violet-200'
          }`}
          title="锁定当前方案为基准，修改约束后对比成本与箱数增量 (What-If)"
        >
          {hasBaseline ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
          {hasBaseline ? '取消基准对比' : '设为基准(What-If)'}
        </button>

        <button
          type="button"
          disabled={!hasSolution || isTwoLevel}
          onClick={onOpenReoptimize}
          className="flex items-center justify-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-2 py-2 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          title={
            isTwoLevel
              ? '请先切回单级分箱模式进行急单局部重优化'
              : '锁定已封箱体并临时插入急单或取消缺货件'
          }
        >
          <Zap className="h-3.5 w-3.5" />
          急单插单重优化
        </button>
      </div>

      {/* Constraint Switches */}
      {constraints && (
        <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
          <div className="text-xs font-semibold text-slate-200">约束开关（点击即重算）</div>
          {(
            [
              ['enable_must_link', '主配件同箱 (Must-Link)'],
              ['enable_fragile_check', '易碎顶面禁压 (Fragile)'],
              ['enable_cog_check', '重心居中安全区 (CoG)'],
              ['enable_weight_limit', '单箱最大载重限制'],
              ['enable_cannot_link', '电池/玻璃互斥隔离'],
              ['enable_up_only', '精密设备立放限制'],
            ] as const
          ).map(([key, label]) => (
            <label
              key={key}
              className="flex cursor-pointer items-center justify-between text-[11px] text-slate-300 hover:text-slate-100"
            >
              <span>{label}</span>
              <input
                type="checkbox"
                checked={constraints[key]}
                onChange={() => onToggleConstraint(key)}
                className="accent-sky-500"
              />
            </label>
          ))}
        </div>
      )}

      {/* Numeric Parameter Sliders for What-If Sensitivity */}
      {constraints && (
        <div className="space-y-2 border-t border-slate-800 pt-2.5">
          <button
            type="button"
            onClick={() => setSlidersOpen((o) => !o)}
            className="flex w-full items-center justify-between text-xs font-semibold text-slate-200"
          >
            <span className="flex items-center gap-1">
              {slidersOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              物理与目标权重参数
            </span>
            {constraintsDirty && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                待应用
              </span>
            )}
          </button>

          {slidersOpen && (
            <div className="space-y-2 text-[11px]">
              <div>
                <div className="flex justify-between text-slate-400">
                  <span>最小底面支撑率 α</span>
                  <span className="font-mono text-sky-300">
                    {(constraints.min_support_ratio * 100).toFixed(0)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={1.0}
                  step={0.05}
                  value={constraints.min_support_ratio}
                  onChange={(e) =>
                    onChangeConstraintNumber('min_support_ratio', Number(e.target.value))
                  }
                  className="w-full accent-sky-500"
                />
              </div>

              <div>
                <div className="flex justify-between text-slate-400">
                  <span>重心最大偏移 δ</span>
                  <span className="font-mono text-sky-300">
                    {(constraints.max_cog_offset_ratio * 100).toFixed(0)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={0.35}
                  step={0.02}
                  value={constraints.max_cog_offset_ratio}
                  onChange={(e) =>
                    onChangeConstraintNumber('max_cog_offset_ratio', Number(e.target.value))
                  }
                  className="w-full accent-sky-500"
                />
              </div>

              <div>
                <div className="flex justify-between text-slate-400">
                  <span>空隙浪费惩罚权重 w₂</span>
                  <span className="font-mono text-sky-300">
                    {constraints.weight_waste_volume.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.5}
                  step={0.05}
                  value={constraints.weight_waste_volume}
                  onChange={(e) =>
                    onChangeConstraintNumber('weight_waste_volume', Number(e.target.value))
                  }
                  className="w-full accent-sky-500"
                />
              </div>

              <button
                type="button"
                disabled={!constraintsDirty || loading}
                onClick={onApplyConstraints}
                className={`flex w-full items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-semibold transition ${
                  constraintsDirty
                    ? 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                    : 'bg-slate-800 text-slate-500'
                }`}
              >
                <RefreshCw className="h-3 w-3" />
                应用参数并重新求解
              </button>
            </div>
          )}
        </div>
      )}

      {/* Collapsible Live-Editable Order SKU Manifest */}
      <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setManifestOpen((o) => !o)}
            className="flex items-center gap-1 text-xs font-semibold text-slate-200"
          >
            {manifestOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            订单物料明细 ({items.length} SKU / {totalUnits} 件)
          </button>
          {activePreset && (
            <button
              type="button"
              onClick={() =>
                isCustomScenarioId(activePreset.preset_id)
                  ? onEditScenario({ ...activePreset, items: items.map((it) => ({ ...it })) })
                  : onCloneScenario({ ...activePreset, items: items.map((it) => ({ ...it })) })
              }
              className="text-[10px] font-medium text-sky-400 hover:text-sky-300 hover:underline"
              title="在完整编辑器中修改物料与纸箱规格"
            >
              完整编辑
            </button>
          )}
        </div>
        {manifestOpen && (
          <div className="space-y-1 text-[10px]">
            {items.map((it, idx) => (
              <div
                key={`${it.sku_id}-${idx}`}
                className="flex items-center justify-between rounded-md border border-slate-800/80 bg-slate-950/60 px-2 py-1"
              >
                <div className="min-w-0 pr-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 shrink-0 rounded-sm"
                      style={{ backgroundColor: it.color }}
                    />
                    <span className="truncate font-medium text-slate-200">{it.name}</span>
                  </div>
                  <div className="text-[9px] text-slate-400">
                    {it.length}×{it.width}×{it.height} · {it.weight_kg}kg
                    {it.fragile ? ' · 易碎' : ''}
                    {it.must_link_group ? ` · ${it.must_link_group}` : ''}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={it.quantity <= 0 || loading}
                    onClick={() => onUpdateItemQty(idx, -1)}
                    className="flex h-5 w-5 items-center justify-center rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 disabled:opacity-30"
                  >
                    <Minus className="h-2.5 w-2.5" />
                  </button>
                  <span className="w-5 text-center font-mono text-sky-300">{it.quantity}</span>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => onUpdateItemQty(idx, 1)}
                    className="flex h-5 w-5 items-center justify-center rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 disabled:opacity-30"
                  >
                    <Plus className="h-2.5 w-2.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3D Viewport Controls */}
      <div className="mt-auto space-y-1.5 border-t border-slate-800 pt-2.5 text-[11px]">
        <label className="flex cursor-pointer items-center justify-between text-slate-300">
          <span>显示 3D 重心球与安全区</span>
          <input
            type="checkbox"
            checked={showCoG}
            onChange={(e) => onChangeShowCoG(e.target.checked)}
            className="accent-sky-500"
          />
        </label>
        <label className="flex cursor-pointer items-center justify-between text-slate-300">
          <span>箱体爆炸展开视图</span>
          <input
            type="checkbox"
            checked={exploded}
            onChange={(e) => onChangeExploded(e.target.checked)}
            className="accent-sky-500"
          />
        </label>
        <label className="flex cursor-pointer items-center justify-between text-slate-300">
          <span>显示 3D 步序悬浮标签</span>
          <input
            type="checkbox"
            checked={showLabels}
            onChange={(e) => onChangeShowLabels(e.target.checked)}
            className="accent-sky-500"
          />
        </label>
      </div>

      {activePreset && (
        <div className="rounded-md bg-slate-950/60 px-2 py-1.5 text-[10px] text-slate-400">
          可用箱型：{activePreset.bin_types.map((b) => b.bin_type_id).join(' / ')}
        </div>
      )}
    </aside>
  );
};
