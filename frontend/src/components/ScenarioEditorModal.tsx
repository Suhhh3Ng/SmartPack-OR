import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Download,
  FileUp,
  FolderPlus,
  PackagePlus,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { BinType, ItemSpec, PackingConstraints, PresetScenario } from '../types/packing';
import {
  DEFAULT_BIN_CATALOG,
  DEFAULT_CONSTRAINTS,
  ITEM_COLOR_PALETTE,
  downloadScenarioJson,
  generateCustomScenarioId,
  itemFitsAnyBin,
  parseItemsFromText,
} from '../utils/customScenarios';

interface ScenarioEditorModalProps {
  isOpen: boolean;
  editingScenario: PresetScenario | null; // null => create new; non-null with isClone => clone as new
  isClone?: boolean;
  allPresets: PresetScenario[];
  onClose: () => void;
  onSave: (scenario: PresetScenario, isNew: boolean) => void;
}

interface EditableBinRow extends BinType {
  enabled: boolean;
}

function makeBlankItem(index: number): ItemSpec {
  return {
    sku_id: `SKU-${String(index + 1).padStart(2, '0')}`,
    name: `新物料 ${index + 1}`,
    length: 200,
    width: 150,
    height: 100,
    weight_kg: 1.5,
    quantity: 2,
    fragile: false,
    up_only: false,
    max_load_above_kg: 10,
    must_link_group: null,
    sku_box_group: null,
    conflict_tag: null,
    color: ITEM_COLOR_PALETTE[index % ITEM_COLOR_PALETTE.length],
  };
}

function mergeCatalogWithSelected(selected: BinType[]): EditableBinRow[] {
  const selectedMap = new Map(selected.map((b) => [b.bin_type_id, b]));
  const rows: EditableBinRow[] = DEFAULT_BIN_CATALOG.map((std) => {
    const matched = selectedMap.get(std.bin_type_id);
    if (matched) {
      selectedMap.delete(std.bin_type_id);
      return { ...matched, enabled: true };
    }
    return { ...std, enabled: false };
  });
  // Append any extra custom carton types not in the standard 5
  for (const extra of selectedMap.values()) {
    rows.push({ ...extra, enabled: true });
  }
  return rows;
}

const CSV_PLACEHOLDER = `# 支持直接粘贴 CSV/TSV（名称,长,宽,高,重量kg,数量,易碎0/1,立放0/1,主配件组,互斥标签）或 JSON 数组
主控主机, 280, 200, 120, 3.8, 2, 0, 1, KIT-A,
配套电源, 180, 140, 90, 2.2, 2, 0, 0, KIT-A,
玻璃镜头盒, 220, 160, 80, 0.9, 1, 1, 1, , glass`;

export const ScenarioEditorModal: React.FC<ScenarioEditorModalProps> = ({
  isOpen,
  editingScenario,
  isClone = false,
  allPresets,
  onClose,
  onSave,
}) => {
  const isNew = !editingScenario || isClone;

  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [description, setDescription] = useState('');
  const [recommendedMode, setRecommendedMode] = useState<'single' | 'two_level'>('single');
  const [recommendedSolver, setRecommendedSolver] = useState<
    'greedy_ffd' | 'beam_setcover' | 'exact_cpsat'
  >('beam_setcover');
  const [items, setItems] = useState<ItemSpec[]>([makeBlankItem(0)]);
  const [binRows, setBinRows] = useState<EditableBinRow[]>(() =>
    mergeCatalogWithSelected(DEFAULT_BIN_CATALOG),
  );
  const [constraints, setConstraints] = useState<PackingConstraints>(DEFAULT_CONSTRAINTS);

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setImportOpen(false);
    setImportText('');
    setImportError(null);
    setFormError(null);

    if (editingScenario) {
      setTitle(isClone ? `${editingScenario.title} (副本)` : editingScenario.title);
      setSubtitle(editingScenario.subtitle);
      setDescription(editingScenario.description);
      setRecommendedMode(editingScenario.recommended_mode);
      setRecommendedSolver(editingScenario.recommended_solver);
      setItems(editingScenario.items.map((it) => ({ ...it })));
      setBinRows(mergeCatalogWithSelected(editingScenario.bin_types));
      setConstraints({ ...editingScenario.constraints });
    } else {
      setTitle('自定义场景 · 新订单');
      setSubtitle('用户自定义物料与纸箱规格');
      setDescription('由用户通过自定义场景编辑器创建，已自动保存在本地浏览器。');
      setRecommendedMode('single');
      setRecommendedSolver('beam_setcover');
      setItems([
        {
          ...makeBlankItem(0),
          sku_id: 'DEV-01',
          name: '核心主机模块',
          length: 260,
          width: 200,
          height: 110,
          weight_kg: 3.5,
          quantity: 2,
          up_only: true,
          must_link_group: 'KIT-1',
        },
        {
          ...makeBlankItem(1),
          sku_id: 'PWR-01',
          name: '电源适配器',
          length: 180,
          width: 140,
          height: 85,
          weight_kg: 1.8,
          quantity: 2,
          must_link_group: 'KIT-1',
        },
        {
          ...makeBlankItem(5),
          sku_id: 'GLS-01',
          name: '易碎光学面板',
          length: 220,
          width: 160,
          height: 75,
          weight_kg: 0.9,
          quantity: 2,
          fragile: true,
          up_only: true,
          max_load_above_kg: 0,
        },
      ]);
      setBinRows(mergeCatalogWithSelected(DEFAULT_BIN_CATALOG));
      setConstraints({ ...DEFAULT_CONSTRAINTS });
    }
  }, [isOpen, editingScenario, isClone]);

  const enabledBins = useMemo(() => binRows.filter((b) => b.enabled), [binRows]);

  const totals = useMemo(() => {
    const count = items.reduce((acc, it) => acc + Math.max(0, Number(it.quantity) || 0), 0);
    const volL =
      items.reduce(
        (acc, it) =>
          acc +
          Math.max(0, it.length) *
            Math.max(0, it.width) *
            Math.max(0, it.height) *
            Math.max(0, it.quantity),
        0,
      ) / 1_000_000;
    const weightKg = items.reduce(
      (acc, it) => acc + Math.max(0, it.weight_kg) * Math.max(0, it.quantity),
      0,
    );
    return { count, volL, weightKg };
  }, [items]);

  const unfitItems = useMemo(() => {
    if (enabledBins.length === 0) return [];
    return items.filter(
      (it) =>
        it.length > 0 &&
        it.width > 0 &&
        it.height > 0 &&
        it.weight_kg > 0 &&
        !itemFitsAnyBin(it, enabledBins, constraints.enable_up_only, constraints.enable_weight_limit),
    );
  }, [items, enabledBins, constraints.enable_up_only, constraints.enable_weight_limit]);

  if (!isOpen) return null;

  const updateItem = (idx: number, patch: Partial<ItemSpec>) => {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const next = { ...it, ...patch };
        if (patch.fragile === true && (next.max_load_above_kg === null || next.max_load_above_kg > 0)) {
          next.max_load_above_kg = 0;
        }
        return next;
      }),
    );
  };

  const updateBinRow = (idx: number, patch: Partial<EditableBinRow>) => {
    setBinRows((prev) => prev.map((b, i) => (i === idx ? { ...b, ...patch } : b)));
  };

  const handleLoadFromTemplate = (presetId: string) => {
    if (!presetId) return;
    if (presetId === '__blank__') {
      setItems([makeBlankItem(0)]);
      setBinRows(mergeCatalogWithSelected(DEFAULT_BIN_CATALOG));
      return;
    }
    const found = allPresets.find((p) => p.preset_id === presetId);
    if (!found) return;
    setItems(found.items.map((it) => ({ ...it })));
    setBinRows(mergeCatalogWithSelected(found.bin_types));
    setConstraints({ ...found.constraints });
    setRecommendedMode(found.recommended_mode);
    setRecommendedSolver(found.recommended_solver);
  };

  const handleImportText = (mode: 'replace' | 'append') => {
    setImportError(null);
    try {
      const parsed = parseItemsFromText(importText);
      if (mode === 'replace') {
        setItems(parsed.items);
      } else {
        setItems((prev) => [...prev, ...parsed.items]);
      }
      if (parsed.binTypes && parsed.binTypes.length > 0 && mode === 'replace') {
        setBinRows(mergeCatalogWithSelected(parsed.binTypes));
      }
      if (parsed.title && mode === 'replace' && isNew) {
        setTitle(parsed.title);
      }
      if (parsed.description && mode === 'replace') {
        setDescription(parsed.description);
      }
      setImportOpen(false);
      setImportText('');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '导入解析失败');
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImportText(String(reader.result ?? ''));
      setImportOpen(true);
      setImportError(null);
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleAddCustomBin = () => {
    const customNum = binRows.filter((b) => b.bin_type_id.startsWith('CUSTOM-BOX')).length + 1;
    setBinRows((prev) => [
      ...prev,
      {
        bin_type_id: `CUSTOM-BOX-${customNum}`,
        name: `自定义纸箱 ${customNum}`,
        length: 500,
        width: 360,
        height: 280,
        max_weight_kg: 25,
        cost: 16,
        level: 'any',
        max_count: 20,
        enabled: true,
      },
    ]);
  };

  const buildScenarioObject = (): PresetScenario | null => {
    setFormError(null);
    if (!title.trim()) {
      setFormError('请填写场景名称');
      return null;
    }
    if (items.length === 0) {
      setFormError('请至少添加 1 条物料记录');
      return null;
    }
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.name.trim() || !it.sku_id.trim()) {
        setFormError(`第 ${i + 1} 行物料名称和 SKU 编码不能为空`);
        return null;
      }
      if (!(it.length > 0 && it.width > 0 && it.height > 0 && it.weight_kg > 0 && it.quantity >= 1)) {
        setFormError(`第 ${i + 1} 行「${it.name}」的尺寸、重量和数量必须大于 0`);
        return null;
      }
    }
    if (enabledBins.length === 0) {
      setFormError('请至少勾选启用 1 种纸箱规格');
      return null;
    }
    for (const bt of enabledBins) {
      if (!(bt.length > 0 && bt.width > 0 && bt.height > 0 && bt.max_weight_kg > 0 && bt.cost >= 0)) {
        setFormError(`纸箱「${bt.name}」的尺寸、限重必须大于 0，成本不能为负`);
        return null;
      }
    }
    if (unfitItems.length > 0) {
      setFormError(
        `以下物料单件无法装入任何已启用纸箱（请增大纸箱尺寸/限重或调小物料）：${unfitItems
          .map((u) => u.name)
          .join('、')}`,
      );
      return null;
    }

    const cleanedItems: ItemSpec[] = items.map((it) => ({
      ...it,
      sku_id: it.sku_id.trim(),
      name: it.name.trim(),
      length: Math.round(it.length),
      width: Math.round(it.width),
      height: Math.round(it.height),
      weight_kg: Number(Number(it.weight_kg).toFixed(3)),
      quantity: Math.round(it.quantity),
      must_link_group: it.must_link_group?.trim() || null,
      sku_box_group: it.sku_box_group?.trim() || it.must_link_group?.trim() || it.sku_id.trim(),
      conflict_tag: it.conflict_tag?.trim() || null,
    }));

    const cleanedBins: BinType[] = enabledBins.map(({ enabled: _e, ...bt }) => ({
      ...bt,
      bin_type_id: bt.bin_type_id.trim() || 'BOX-CUSTOM',
      name: bt.name.trim() || '自定义纸箱',
      length: Math.round(bt.length),
      width: Math.round(bt.width),
      height: Math.round(bt.height),
      max_weight_kg: Number(bt.max_weight_kg),
      cost: Number(bt.cost),
      max_count: Math.max(1, Math.round(bt.max_count)),
    }));

    const computedSubtitle =
      subtitle.trim() ||
      `${cleanedItems.length} 种 SKU · 共 ${totals.count} 件 · ${totals.volL.toFixed(1)}L / ${totals.weightKg.toFixed(1)}kg`;

    return {
      preset_id: isNew ? generateCustomScenarioId() : editingScenario.preset_id,
      title: title.trim(),
      subtitle: computedSubtitle,
      description: description.trim() || '用户自定义分箱场景。',
      recommended_mode: recommendedMode,
      recommended_solver: recommendedSolver,
      items: cleanedItems,
      bin_types: cleanedBins,
      constraints: { ...constraints },
    };
  };

  const handleSave = () => {
    const obj = buildScenarioObject();
    if (!obj) return;
    onSave(obj, isNew);
  };

  const handleExportScenario = () => {
    const obj = buildScenarioObject();
    if (!obj) return;
    downloadScenarioJson(obj);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/20 text-sky-300">
              <FolderPlus className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">
                {isNew ? (isClone ? '复制并新建自定义场景' : '新建自定义场景') : '编辑自定义场景'}
              </h2>
              <p className="text-[11px] text-slate-400">
                自定义物料清单与纸箱规格库，保存在本地浏览器（localStorage），工作台与算法竞技场同步可用
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              defaultValue=""
              onChange={(e) => {
                handleLoadFromTemplate(e.target.value);
                e.target.value = '';
              }}
              className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-200"
            >
              <option value="" disabled>
                从现有场景导入模板...
              </option>
              <option value="__blank__">清空为空白单行</option>
              {allPresets.map((p) => (
                <option key={p.preset_id} value={p.preset_id}>
                  {p.title}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setImportOpen((o) => !o)}
              className="flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1.5 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25"
            >
              <FileUp className="h-3.5 w-3.5" />
              批量导入 CSV/JSON
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.txt,.json,.tsv"
              onChange={handleFileUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {/* Batch CSV/JSON Import Drawer */}
          {importOpen && (
            <div className="space-y-2 rounded-xl border border-indigo-500/40 bg-indigo-500/10 p-3.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-indigo-200">
                  粘贴 CSV / TSV 物料行或场景 JSON（支持直接选择本地文件）
                </span>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded border border-indigo-400/50 bg-slate-950/70 px-2.5 py-1 text-[11px] text-indigo-200 hover:bg-slate-900"
                >
                  从本地文件读取...
                </button>
              </div>
              <textarea
                rows={5}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder={CSV_PLACEHOLDER}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 font-mono text-[11px] text-slate-100 focus:border-indigo-400 focus:outline-none"
              />
              {importError && (
                <div className="text-[11px] text-rose-300">解析失败：{importError}</div>
              )}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setImportText(CSV_PLACEHOLDER)}
                  className="rounded px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                >
                  填入示例
                </button>
                <button
                  type="button"
                  onClick={() => handleImportText('append')}
                  className="rounded-md border border-indigo-400/50 bg-slate-900 px-3 py-1 text-[11px] font-medium text-indigo-200 hover:bg-slate-800"
                >
                  导入并追加
                </button>
                <button
                  type="button"
                  onClick={() => handleImportText('replace')}
                  className="rounded-md bg-indigo-500 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-400"
                >
                  导入并替换当前列表
                </button>
              </div>
            </div>
          )}

          {/* 1. Basic Metadata */}
          <section className="grid grid-cols-12 gap-3 rounded-xl border border-slate-800 bg-slate-950/50 p-3.5">
            <div className="col-span-12 sm:col-span-4">
              <label className="text-[11px] font-medium text-slate-300">场景名称 *</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：电商礼盒混单（12件）"
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs focus:border-sky-400 focus:outline-none"
              />
            </div>
            <div className="col-span-12 sm:col-span-4">
              <label className="text-[11px] font-medium text-slate-300">简短副标题（留空自动生成）</label>
              <input
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="例如：含主配件绑定与易碎品"
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs focus:border-sky-400 focus:outline-none"
              />
            </div>
            <div className="col-span-6 sm:col-span-2">
              <label className="text-[11px] font-medium text-slate-300">默认包装模式</label>
              <select
                value={recommendedMode}
                onChange={(e) => setRecommendedMode(e.target.value as 'single' | 'two_level')}
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs"
              >
                <option value="single">单级分箱</option>
                <option value="two_level">两级 (SKU→SPU)</option>
              </select>
            </div>
            <div className="col-span-6 sm:col-span-2">
              <label className="text-[11px] font-medium text-slate-300">默认求解引擎</label>
              <select
                value={recommendedSolver}
                onChange={(e) =>
                  setRecommendedSolver(
                    e.target.value as 'greedy_ffd' | 'beam_setcover' | 'exact_cpsat',
                  )
                }
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs"
              >
                <option value="beam_setcover">束搜索+HiGHS</option>
                <option value="exact_cpsat">CP-SAT 精确</option>
                <option value="greedy_ffd">贪心 FFD</option>
              </select>
            </div>
          </section>

          {/* 2. Editable SKU Table */}
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-200">
                  1. 订单物料清单（共 {items.length} 种 SKU / {totals.count} 件 ·{' '}
                  {totals.volL.toFixed(1)} L · {totals.weightKg.toFixed(1)} kg）
                </span>
                {totals.count > 120 && (
                  <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[10px] text-amber-300">
                    件数较多，建议优先使用束搜索+HiGHS
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setItems((prev) => [...prev, makeBlankItem(prev.length)])}
                className="flex items-center gap-1 rounded-md bg-sky-500/20 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/30"
              >
                <Plus className="h-3.5 w-3.5" />
                添加物料行
              </button>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full min-w-[960px] border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/80 text-[10px] text-slate-400">
                    <th className="w-9 px-2 py-2 text-center">色</th>
                    <th className="w-24 px-1.5 py-2">SKU 编码</th>
                    <th className="w-36 px-1.5 py-2">物料名称</th>
                    <th className="w-20 px-1.5 py-2">长(mm)</th>
                    <th className="w-20 px-1.5 py-2">宽(mm)</th>
                    <th className="w-20 px-1.5 py-2">高(mm)</th>
                    <th className="w-20 px-1.5 py-2">重量(kg)</th>
                    <th className="w-16 px-1.5 py-2">数量</th>
                    <th className="w-10 px-1 py-2 text-center">易碎</th>
                    <th className="w-10 px-1 py-2 text-center">立放</th>
                    <th className="w-20 px-1.5 py-2">承重(kg)</th>
                    <th className="w-24 px-1.5 py-2">主配件组</th>
                    <th className="w-24 px-1.5 py-2">互斥标签</th>
                    <th className="w-16 px-1.5 py-2 text-center">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it, idx) => {
                    const isUnfit = unfitItems.includes(it);
                    return (
                      <tr
                        key={idx}
                        className={`border-b border-slate-800/70 last:border-b-0 ${
                          isUnfit ? 'bg-rose-500/10' : 'bg-slate-900/40'
                        }`}
                      >
                        <td className="px-2 py-1.5 text-center">
                          <input
                            type="color"
                            value={it.color}
                            onChange={(e) => updateItem(idx, { color: e.target.value })}
                            className="h-5 w-5 cursor-pointer rounded border border-slate-700 bg-transparent"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            value={it.sku_id}
                            onChange={(e) => updateItem(idx, { sku_id: e.target.value })}
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            value={it.name}
                            onChange={(e) => updateItem(idx, { name: e.target.value })}
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 text-[11px]"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            type="number"
                            min={10}
                            value={it.length}
                            onChange={(e) => updateItem(idx, { length: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            type="number"
                            min={10}
                            value={it.width}
                            onChange={(e) => updateItem(idx, { width: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            type="number"
                            min={10}
                            value={it.height}
                            onChange={(e) => updateItem(idx, { height: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            type="number"
                            step="0.1"
                            min={0.05}
                            value={it.weight_kg}
                            onChange={(e) => updateItem(idx, { weight_kg: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            type="number"
                            min={1}
                            max={500}
                            value={it.quantity}
                            onChange={(e) => updateItem(idx, { quantity: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                          />
                        </td>
                        <td className="px-1 py-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={it.fragile}
                            onChange={(e) => updateItem(idx, { fragile: e.target.checked })}
                            className="accent-rose-500"
                          />
                        </td>
                        <td className="px-1 py-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={it.up_only}
                            onChange={(e) => updateItem(idx, { up_only: e.target.checked })}
                            className="accent-amber-500"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            type="number"
                            step="1"
                            min={0}
                            placeholder="不限"
                            value={it.max_load_above_kg ?? ''}
                            onChange={(e) =>
                              updateItem(idx, {
                                max_load_above_kg:
                                  e.target.value === '' ? null : Number(e.target.value),
                              })
                            }
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            placeholder="如 KIT-A"
                            value={it.must_link_group ?? ''}
                            onChange={(e) =>
                              updateItem(idx, { must_link_group: e.target.value || null })
                            }
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 text-[11px]"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <input
                            placeholder="battery/glass"
                            value={it.conflict_tag ?? ''}
                            onChange={(e) =>
                              updateItem(idx, { conflict_tag: e.target.value || null })
                            }
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 text-[11px]"
                          />
                        </td>
                        <td className="px-1.5 py-1.5">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setItems((prev) => [
                                  ...prev.slice(0, idx + 1),
                                  {
                                    ...it,
                                    sku_id: `${it.sku_id}-C`,
                                    color: ITEM_COLOR_PALETTE[(idx + 3) % ITEM_COLOR_PALETTE.length],
                                  },
                                  ...prev.slice(idx + 1),
                                ])
                              }
                              title="复制此行"
                              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={items.length <= 1}
                              onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                              title="删除此行"
                              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-300 disabled:opacity-30"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* 3. Carton Catalog (Bin Types) */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">
                2. 可用纸箱规格库（已启用 {enabledBins.length} / {binRows.length} 种，可直接改尺寸或成本）
              </span>
              <button
                type="button"
                onClick={handleAddCustomBin}
                className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-400/60 hover:text-sky-200"
              >
                <PackagePlus className="h-3.5 w-3.5" />
                新增自定义纸箱
              </button>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full min-w-[780px] border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/80 text-[10px] text-slate-400">
                    <th className="w-10 px-2 py-2 text-center">启用</th>
                    <th className="w-28 px-1.5 py-2">箱型编码</th>
                    <th className="w-36 px-1.5 py-2">箱型名称</th>
                    <th className="w-20 px-1.5 py-2">内长(mm)</th>
                    <th className="w-20 px-1.5 py-2">内宽(mm)</th>
                    <th className="w-20 px-1.5 py-2">内高(mm)</th>
                    <th className="w-20 px-1.5 py-2">限重(kg)</th>
                    <th className="w-20 px-1.5 py-2">成本(¥)</th>
                    <th className="w-24 px-1.5 py-2">层级</th>
                    <th className="w-16 px-1.5 py-2">库存</th>
                    <th className="w-10 px-1.5 py-2 text-center">删</th>
                  </tr>
                </thead>
                <tbody>
                  {binRows.map((bt, idx) => (
                    <tr
                      key={`${bt.bin_type_id}-${idx}`}
                      className={`border-b border-slate-800/70 last:border-b-0 ${
                        bt.enabled ? 'bg-slate-900/50' : 'bg-slate-950/40 opacity-55'
                      }`}
                    >
                      <td className="px-2 py-1.5 text-center">
                        <input
                          type="checkbox"
                          checked={bt.enabled}
                          onChange={(e) => updateBinRow(idx, { enabled: e.target.checked })}
                          className="accent-sky-500"
                        />
                      </td>
                      <td className="px-1.5 py-1.5">
                        <input
                          value={bt.bin_type_id}
                          onChange={(e) => updateBinRow(idx, { bin_type_id: e.target.value })}
                          className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                        />
                      </td>
                      <td className="px-1.5 py-1.5">
                        <input
                          value={bt.name}
                          onChange={(e) => updateBinRow(idx, { name: e.target.value })}
                          className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 text-[11px]"
                        />
                      </td>
                      <td className="px-1.5 py-1.5">
                        <input
                          type="number"
                          min={50}
                          value={bt.length}
                          onChange={(e) => updateBinRow(idx, { length: Number(e.target.value) })}
                          className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                        />
                      </td>
                      <td className="px-1.5 py-1.5">
                        <input
                          type="number"
                          min={50}
                          value={bt.width}
                          onChange={(e) => updateBinRow(idx, { width: Number(e.target.value) })}
                          className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                        />
                      </td>
                      <td className="px-1.5 py-1.5">
                        <input
                          type="number"
                          min={50}
                          value={bt.height}
                          onChange={(e) => updateBinRow(idx, { height: Number(e.target.value) })}
                          className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                        />
                      </td>
                      <td className="px-1.5 py-1.5">
                        <input
                          type="number"
                          step="1"
                          min={0.5}
                          value={bt.max_weight_kg}
                          onChange={(e) =>
                            updateBinRow(idx, { max_weight_kg: Number(e.target.value) })
                          }
                          className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                        />
                      </td>
                      <td className="px-1.5 py-1.5">
                        <input
                          type="number"
                          step="0.5"
                          min={0}
                          value={bt.cost}
                          onChange={(e) => updateBinRow(idx, { cost: Number(e.target.value) })}
                          className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                        />
                      </td>
                      <td className="px-1.5 py-1.5">
                        <select
                          value={bt.level}
                          onChange={(e) =>
                            updateBinRow(idx, { level: e.target.value as 'sku' | 'spu' | 'any' })
                          }
                          className="w-full rounded border border-slate-700/80 bg-slate-950 px-1 py-1 text-[10px]"
                        >
                          <option value="any">通用</option>
                          <option value="sku">SKU小箱</option>
                          <option value="spu">SPU大箱</option>
                        </select>
                      </td>
                      <td className="px-1.5 py-1.5">
                        <input
                          type="number"
                          min={1}
                          max={200}
                          value={bt.max_count}
                          onChange={(e) => updateBinRow(idx, { max_count: Number(e.target.value) })}
                          className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                        />
                      </td>
                      <td className="px-1.5 py-1.5 text-center">
                        <button
                          type="button"
                          disabled={binRows.length <= 1}
                          onClick={() => setBinRows((prev) => prev.filter((_, i) => i !== idx))}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-300 disabled:opacity-30"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Live Feasibility Warning */}
          {(unfitItems.length > 0 || formError) && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/45 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {formError ??
                  `标红物料单件超出所有已启用纸箱的尺寸或限重：${unfitItems.map((u) => u.name).join('、')}`}
              </span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-5 py-3 text-xs">
          <button
            type="button"
            onClick={handleExportScenario}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-300 hover:border-slate-500 hover:text-white"
          >
            <Download className="h-3.5 w-3.5" />
            导出场景 JSON
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-slate-300 hover:bg-slate-800"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-1.5 font-semibold text-slate-950 hover:bg-sky-400"
            >
              <Save className="h-3.5 w-3.5" />
              保存并立即求解
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
