import React, { useMemo, useState } from 'react';
import { Loader2, Lock, Plus, Trash2, Unlock, X, Zap } from 'lucide-react';
import type { ItemSpec, PackedBin } from '../types/packing';

interface ReoptimizeModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentBins: PackedBin[];
  initialLockedBinIds: string[];
  loading: boolean;
  onSubmit: (payload: {
    lockedBinIds: string[];
    addedItems: ItemSpec[];
    removedInstanceIds: string[];
  }) => void;
}

const QUICK_URGENT_TEMPLATES: { label: string; spec: ItemSpec }[] = [
  {
    label: '+ 紧急电源模块 (180×120×80 · 1.8kg)',
    spec: {
      sku_id: 'PWR-URG',
      name: '紧急补发电源模块',
      length: 180,
      width: 120,
      height: 80,
      weight_kg: 1.8,
      quantity: 1,
      fragile: false,
      up_only: false,
      max_load_above_kg: 10,
      must_link_group: null,
      sku_box_group: null,
      conflict_tag: null,
      color: '#06b6d4',
    },
  },
  {
    label: '+ 紧急易碎光模块 (160×110×65 · 0.6kg)',
    spec: {
      sku_id: 'OPT-URG',
      name: '紧急易碎光模块',
      length: 160,
      width: 110,
      height: 65,
      weight_kg: 0.6,
      quantity: 1,
      fragile: true,
      up_only: true,
      max_load_above_kg: 0,
      must_link_group: null,
      sku_box_group: null,
      conflict_tag: 'glass',
      color: '#f43f5e',
    },
  },
  {
    label: '+ 紧急连接线束包 (160×120×70 · 0.9kg)',
    spec: {
      sku_id: 'CBL-URG',
      name: '紧急补发线束包',
      length: 160,
      width: 120,
      height: 70,
      weight_kg: 0.9,
      quantity: 1,
      fragile: false,
      up_only: false,
      max_load_above_kg: 6,
      must_link_group: null,
      sku_box_group: null,
      conflict_tag: null,
      color: '#22d3ee',
    },
  },
];

export const ReoptimizeModal: React.FC<ReoptimizeModalProps> = ({
  isOpen,
  onClose,
  currentBins,
  initialLockedBinIds,
  loading,
  onSubmit,
}) => {
  const [lockedIds, setLockedIds] = useState<string[]>(initialLockedBinIds);
  const [addedItems, setAddedItems] = useState<ItemSpec[]>([QUICK_URGENT_TEMPLATES[0].spec]);
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const [showRemovals, setShowRemovals] = useState<boolean>(false);

  // Custom urgent item form state
  const [customName, setCustomName] = useState('紧急加塞备件');
  const [customL, setCustomL] = useState(180);
  const [customW, setCustomW] = useState(130);
  const [customH, setCustomH] = useState(80);
  const [customWeight, setCustomWeight] = useState(1.5);
  const [customQty, setCustomQty] = useState(1);
  const [customFragile, setCustomFragile] = useState(false);

  // Sync lock selection when modal opens
  React.useEffect(() => {
    if (isOpen) {
      setLockedIds(initialLockedBinIds);
      setRemovedIds([]);
    }
  }, [isOpen, initialLockedBinIds]);

  const allExistingPlacements = useMemo(
    () =>
      currentBins.flatMap((b) =>
        b.placements.map((p) => ({
          binId: b.bin_id,
          instanceId: p.instance_id,
          name: p.name,
          weightKg: p.weight_kg,
        })),
      ),
    [currentBins],
  );

  if (!isOpen) return null;

  const toggleLock = (binId: string) => {
    setLockedIds((prev) =>
      prev.includes(binId) ? prev.filter((id) => id !== binId) : [...prev, binId],
    );
  };

  const toggleRemove = (instanceId: string) => {
    setRemovedIds((prev) =>
      prev.includes(instanceId) ? prev.filter((id) => id !== instanceId) : [...prev, instanceId],
    );
  };

  const handleAddCustom = () => {
    if (!customName.trim()) return;
    setAddedItems((prev) => [
      ...prev,
      {
        sku_id: `CUSTOM-${prev.length + 1}`,
        name: customName.trim(),
        length: Math.max(40, Math.round(customL)),
        width: Math.max(40, Math.round(customW)),
        height: Math.max(30, Math.round(customH)),
        weight_kg: Math.max(0.1, Number(customWeight)),
        quantity: Math.max(1, Math.round(customQty)),
        fragile: customFragile,
        up_only: customFragile,
        max_load_above_kg: customFragile ? 0 : 8,
        must_link_group: null,
        sku_box_group: null,
        conflict_tag: customFragile ? 'glass' : null,
        color: customFragile ? '#fb7185' : '#06b6d4',
      },
    ]);
  };

  const canSubmit = addedItems.length > 0 || removedIds.length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/20 text-cyan-300">
              <Zap className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">急单插单 & 锁箱局部重优化</h2>
              <p className="text-[11px] text-slate-400">
                锁定已封箱体免拆箱，仅对未锁箱剩余空间或增量小箱进行局部重排，大幅减少返工
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {/* 1. Locked Bins */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">
                1. 选择锁定免拆的已封箱体（已锁 {lockedIds.length} / {currentBins.length}）
              </span>
              <div className="flex gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setLockedIds(currentBins.map((b) => b.bin_id))}
                  className="text-amber-300 hover:underline"
                >
                  全部锁定
                </button>
                <button
                  type="button"
                  onClick={() => setLockedIds([])}
                  className="text-slate-400 hover:underline"
                >
                  全部解锁
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {currentBins.map((b) => {
                const locked = lockedIds.includes(b.bin_id);
                return (
                  <button
                    key={b.bin_id}
                    type="button"
                    onClick={() => toggleLock(b.bin_id)}
                    className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left transition ${
                      locked
                        ? 'border-amber-400/70 bg-amber-500/15 text-amber-100'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold">{b.bin_id}</div>
                      <div className="text-[10px] opacity-80">
                        {b.bin_type_id} · {b.placements.length}件 ·{' '}
                        {(b.volume_utilization * 100).toFixed(0)}%
                      </div>
                    </div>
                    {locked ? (
                      <Lock className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                    ) : (
                      <Unlock className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. Urgent Added Items */}
          <section className="space-y-2.5 border-t border-slate-800 pt-3.5">
            <div className="font-semibold text-slate-200">2. 添加临时急单物料</div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_URGENT_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.spec.sku_id}
                  type="button"
                  onClick={() => setAddedItems((prev) => [...prev, { ...tpl.spec }])}
                  className="rounded-md border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/20"
                >
                  {tpl.label}
                </button>
              ))}
            </div>

            {/* Custom quick add row */}
            <div className="grid grid-cols-12 items-end gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="col-span-3">
                <label className="text-[10px] text-slate-400">物料名称</label>
                <input
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs"
                />
              </div>
              <div className="col-span-2">
                <label className="text-[10px] text-slate-400">长(mm)</label>
                <input
                  type="number"
                  value={customL}
                  onChange={(e) => setCustomL(Number(e.target.value))}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs"
                />
              </div>
              <div className="col-span-2">
                <label className="text-[10px] text-slate-400">宽(mm)</label>
                <input
                  type="number"
                  value={customW}
                  onChange={(e) => setCustomW(Number(e.target.value))}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs"
                />
              </div>
              <div className="col-span-2">
                <label className="text-[10px] text-slate-400">高(mm)</label>
                <input
                  type="number"
                  value={customH}
                  onChange={(e) => setCustomH(Number(e.target.value))}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs"
                />
              </div>
              <div className="col-span-1">
                <label className="text-[10px] text-slate-400">kg</label>
                <input
                  type="number"
                  step="0.1"
                  value={customWeight}
                  onChange={(e) => setCustomWeight(Number(e.target.value))}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-xs"
                />
              </div>
              <div className="col-span-1">
                <label className="text-[10px] text-slate-400">数量</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={customQty}
                  onChange={(e) => setCustomQty(Number(e.target.value))}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-xs"
                />
              </div>
              <div className="col-span-1 flex flex-col items-end justify-end">
                <button
                  type="button"
                  onClick={handleAddCustom}
                  className="flex h-7 w-full items-center justify-center rounded bg-cyan-500 text-slate-950 hover:bg-cyan-400"
                  title="加入待插单列表"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <label className="col-span-12 flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={customFragile}
                  onChange={(e) => setCustomFragile(e.target.checked)}
                  className="accent-rose-500"
                />
                标记为易碎且立放（顶面禁压）
              </label>
            </div>

            {/* Pending added items list */}
            {addedItems.length > 0 && (
              <div className="space-y-1.5">
                {addedItems.map((it, idx) => (
                  <div
                    key={`${it.sku_id}-${idx}`}
                    className="flex items-center justify-between rounded-lg border border-cyan-500/25 bg-cyan-500/10 px-3 py-1.5"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-sm"
                        style={{ backgroundColor: it.color }}
                      />
                      <span className="font-medium text-cyan-100">
                        {it.name} ×{it.quantity}
                      </span>
                      <span className="text-[10px] text-slate-300">
                        {it.length}×{it.width}×{it.height}mm · {it.weight_kg}kg
                        {it.fragile ? ' · 易碎' : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAddedItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-slate-400 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 3. Optional Removed Items (Out-of-stock) */}
          <section className="space-y-2 border-t border-slate-800 pt-3.5">
            <button
              type="button"
              onClick={() => setShowRemovals((s) => !s)}
              className="flex w-full items-center justify-between text-left font-semibold text-slate-300 hover:text-slate-100"
            >
              <span>3. 勾选缺货取消物料（可选，已选 {removedIds.length} 件）</span>
              <span className="text-[11px] text-sky-400">{showRemovals ? '收起' : '展开选择'}</span>
            </button>
            {showRemovals && (
              <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/60 p-2">
                {allExistingPlacements.map((p) => (
                  <label
                    key={p.instanceId}
                    className="flex cursor-pointer items-center justify-between rounded px-2 py-1 hover:bg-slate-900"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={removedIds.includes(p.instanceId)}
                        onChange={() => toggleRemove(p.instanceId)}
                        className="accent-rose-500"
                      />
                      <span className="text-slate-200">{p.name}</span>
                      <span className="font-mono text-[10px] text-slate-400">{p.instanceId}</span>
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {p.binId} · {p.weightKg}kg
                    </span>
                  </label>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-800 px-5 py-3 text-xs">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-3.5 py-2 text-slate-300 hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSubmit || loading}
            onClick={() =>
              onSubmit({
                lockedBinIds: lockedIds,
                addedItems,
                removedInstanceIds: removedIds,
              })
            }
            className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
            执行局部重优化
          </button>
        </div>
      </div>
    </div>
  );
};
