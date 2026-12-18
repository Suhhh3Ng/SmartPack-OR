import type { BinType, ItemSpec, PackingConstraints, PresetScenario } from '../types/packing';

const STORAGE_KEY = 'smartpack_or_custom_scenarios_v1';

export const ITEM_COLOR_PALETTE = [
  '#2563eb',
  '#0ea5e9',
  '#10b981',
  '#8b5cf6',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#14b8a6',
  '#6366f1',
  '#f97316',
];

export const DEFAULT_CONSTRAINTS: PackingConstraints = {
  enable_weight_limit: true,
  enable_support_check: true,
  min_support_ratio: 0.75,
  enable_fragile_check: true,
  enable_load_bearing_check: true,
  enable_up_only: true,
  enable_cog_check: true,
  max_cog_offset_ratio: 0.18,
  max_cog_height_ratio: 0.65,
  enable_must_link: true,
  enable_cannot_link: true,
  cannot_link_pairs: [['battery', 'glass']],
  weight_cost: 1.0,
  weight_waste_volume: 0.15,
  weight_cog_deviation: 5.0,
};

export const DEFAULT_BIN_CATALOG: BinType[] = [
  {
    bin_type_id: 'BOX-XS',
    name: 'XS号精密小箱',
    length: 320,
    width: 240,
    height: 180,
    max_weight_kg: 9.0,
    cost: 7.0,
    level: 'sku',
    max_count: 30,
  },
  {
    bin_type_id: 'BOX-S',
    name: 'S号标准小箱',
    length: 440,
    width: 320,
    height: 240,
    max_weight_kg: 18.0,
    cost: 12.0,
    level: 'sku',
    max_count: 30,
  },
  {
    bin_type_id: 'BOX-M',
    name: 'M号通用中箱',
    length: 540,
    width: 400,
    height: 300,
    max_weight_kg: 32.0,
    cost: 19.0,
    level: 'any',
    max_count: 30,
  },
  {
    bin_type_id: 'BOX-L',
    name: 'L号加固大箱',
    length: 660,
    width: 480,
    height: 360,
    max_weight_kg: 52.0,
    cost: 28.0,
    level: 'spu',
    max_count: 25,
  },
  {
    bin_type_id: 'BOX-XL',
    name: 'XL号托盘主箱',
    length: 780,
    width: 560,
    height: 500,
    max_weight_kg: 84.0,
    cost: 42.0,
    level: 'spu',
    max_count: 20,
  },
];

export function isCustomScenarioId(presetId: string): boolean {
  return presetId.startsWith('custom_');
}

export function generateCustomScenarioId(): string {
  return `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export function loadCustomScenarios(): PresetScenario[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (s): s is PresetScenario =>
        Boolean(
          s &&
            typeof s.preset_id === 'string' &&
            typeof s.title === 'string' &&
            Array.isArray(s.items) &&
            Array.isArray(s.bin_types),
        ),
    );
  } catch {
    return [];
  }
}

export function saveCustomScenarios(scenarios: PresetScenario[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(scenarios));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function parseBoolFlag(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val ?? '')
    .trim()
    .toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'y' || s === '是';
}

function normalizeItem(raw: Record<string, unknown>, idx: number): ItemSpec {
  const length = Math.round(Number(raw.length ?? raw.l ?? 0));
  const width = Math.round(Number(raw.width ?? raw.w ?? 0));
  const height = Math.round(Number(raw.height ?? raw.h ?? 0));
  const weight = Number(raw.weight_kg ?? raw.weight ?? 0);
  const quantity = Math.round(Number(raw.quantity ?? raw.qty ?? 1));
  if (!(length > 0 && width > 0 && height > 0 && weight > 0 && quantity >= 1)) {
    throw new Error(`第 ${idx + 1} 行尺寸/重量/数量必须为正数`);
  }
  const fragile = parseBoolFlag(raw.fragile);
  const upOnly = parseBoolFlag(raw.up_only ?? raw.upOnly ?? fragile);
  const rawMaxLoad = raw.max_load_above_kg ?? raw.maxLoad;
  const maxLoad =
    rawMaxLoad === '' || rawMaxLoad === null || rawMaxLoad === undefined
      ? fragile
        ? 0
        : null
      : Math.max(0, Number(rawMaxLoad));
  const name = String(raw.name ?? raw.sku_id ?? `物料 ${idx + 1}`).trim();
  const skuId = String(raw.sku_id ?? `SKU-${String(idx + 1).padStart(2, '0')}`).trim();
  const mustLink = raw.must_link_group ? String(raw.must_link_group).trim() : null;
  const conflict = raw.conflict_tag ? String(raw.conflict_tag).trim() : null;
  const color =
    typeof raw.color === 'string' && raw.color.startsWith('#')
      ? raw.color
      : fragile
        ? '#ef4444'
        : ITEM_COLOR_PALETTE[idx % ITEM_COLOR_PALETTE.length];

  return {
    sku_id: skuId || `SKU-${idx + 1}`,
    name: name || `物料 ${idx + 1}`,
    length,
    width,
    height,
    weight_kg: Number(weight.toFixed(3)),
    quantity: Math.min(500, quantity),
    fragile,
    up_only: upOnly,
    max_load_above_kg: maxLoad !== null && Number.isFinite(maxLoad) ? maxLoad : null,
    must_link_group: mustLink || null,
    sku_box_group: raw.sku_box_group ? String(raw.sku_box_group).trim() : mustLink || skuId,
    conflict_tag: conflict || null,
    color,
  };
}

/**
 * Parse pasted JSON (ItemSpec[] or {items: ItemSpec[]}) or CSV/TSV text into ItemSpec[].
 * CSV format per line:
 *   name, length, width, height, weight_kg, quantity[, fragile(0/1), up_only(0/1), must_link_group, conflict_tag]
 */
export function parseItemsFromText(text: string): {
  items: ItemSpec[];
  binTypes?: BinType[];
  title?: string;
  description?: string;
} {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('请输入要导入的 CSV 或 JSON 内容');
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed) ? parsed : parsed?.items;
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error('JSON 中未找到非空的 items 物料数组');
    }
    const items = list.map((row, idx) => normalizeItem(row as Record<string, unknown>, idx));
    const binTypes = Array.isArray(parsed?.bin_types)
      ? (parsed.bin_types as BinType[])
      : undefined;
    return {
      items,
      binTypes,
      title: typeof parsed?.title === 'string' ? parsed.title : undefined,
      description: typeof parsed?.description === 'string' ? parsed.description : undefined,
    };
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length === 0) {
    throw new Error('未检测到有效数据行');
  }

  const items: ItemSpec[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].split(/[,\t，]/).map((c) => c.trim());
    // Skip optional header row if 2nd column is non-numeric
    if (i === 0 && Number.isNaN(Number(cols[1]))) {
      continue;
    }
    if (cols.length < 5) {
      throw new Error(`第 ${i + 1} 行列数不足（至少需要：名称, 长, 宽, 高, 重量[, 数量]）`);
    }
    const [name, l, w, h, weight, qty, fragile, upOnly, mustLink, conflict] = cols;
    items.push(
      normalizeItem(
        {
          sku_id: `IMP-${String(items.length + 1).padStart(2, '0')}`,
          name,
          length: l,
          width: w,
          height: h,
          weight_kg: weight,
          quantity: qty ?? '1',
          fragile: fragile ?? '0',
          up_only: upOnly ?? '0',
          must_link_group: mustLink || null,
          conflict_tag: conflict || null,
        },
        i,
      ),
    );
  }

  if (items.length === 0) {
    throw new Error('除表头外未检测到有效物料行');
  }
  return { items };
}

/** Check if one item can individually fit inside at least one enabled carton type. */
export function itemFitsAnyBin(
  item: ItemSpec,
  binTypes: BinType[],
  enableUpOnly: boolean,
  enableWeightLimit: boolean,
): boolean {
  const { length: l, width: w, height: h } = item;
  const orients: [number, number, number][] =
    enableUpOnly && item.up_only
      ? [
          [l, w, h],
          [w, l, h],
        ]
      : [
          [l, w, h],
          [w, l, h],
          [l, h, w],
          [h, l, w],
          [w, h, l],
          [h, w, l],
        ];

  return binTypes.some((bt) => {
    if (enableWeightLimit && item.weight_kg > bt.max_weight_kg + 1e-6) return false;
    return orients.some(([dl, dw, dh]) => dl <= bt.length && dw <= bt.width && dh <= bt.height);
  });
}

export function downloadScenarioJson(scenario: PresetScenario): void {
  const blob = new Blob([JSON.stringify(scenario, null, 2)], {
    type: 'application/json;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const safe = scenario.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 32) || 'scenario';
  const a = document.createElement('a');
  a.href = url;
  a.download = `SmartPack_Scenario_${safe}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
