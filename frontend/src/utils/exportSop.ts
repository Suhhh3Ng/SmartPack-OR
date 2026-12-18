import type { PackedBin, PackingSolution } from '../types/packing';

function csvEscape(val: string | number | boolean | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function collectRowsForBins(bins: PackedBin[], stageLabel: string): string[] {
  const rows: string[] = [];
  for (const b of bins) {
    for (const p of b.placements) {
      rows.push(
        [
          stageLabel,
          b.bin_id,
          b.bin_type_id,
          b.bin_name,
          `${b.length}x${b.width}x${b.height}`,
          b.cost.toFixed(2),
          `${(b.volume_utilization * 100).toFixed(1)}%`,
          b.total_weight_kg.toFixed(2),
          b.locked ? '是' : '否',
          p.step_order,
          p.instance_id,
          p.sku_id,
          p.name,
          `(${p.x},${p.y},${p.z})`,
          `${p.placed_l}x${p.placed_w}x${p.placed_h}`,
          p.orientation,
          p.weight_kg.toFixed(2),
          `${(p.support_ratio * 100).toFixed(0)}%`,
          p.load_above_kg.toFixed(2),
          p.fragile ? '是' : '否',
          p.up_only ? '是' : '否',
          p.must_link_group ?? '',
          p.sop_instruction,
        ]
          .map(csvEscape)
          .join(','),
      );
    }
  }
  return rows;
}

/** Export complete packing SOP manifest as UTF-8 BOM CSV (Excel-friendly for Chinese). */
export function downloadSopCsv(solution: PackingSolution, scenarioTitle: string) {
  const header = [
    '包装阶段',
    '箱号',
    '箱型编码',
    '箱型名称',
    '纸箱内径(mm)',
    '单箱成本(RMB)',
    '空间利用率',
    '单箱总重(kg)',
    '已锁封箱',
    '装箱步序',
    '物料实例ID',
    'SKU编码',
    '物料名称',
    '放置坐标(X,Y,Z)',
    '放置后尺寸(mm)',
    '姿态编号',
    '单件重量(kg)',
    '底面支撑率',
    '上方承重(kg)',
    '易碎',
    '立放',
    '主配件组',
    '打包SOP指令',
  ]
    .map(csvEscape)
    .join(',');

  const lines = [header];
  if (solution.mode === 'two_level' && solution.stage1_sku_bins?.length) {
    lines.push(...collectRowsForBins(solution.stage1_sku_bins, '阶段1-SKU小箱'));
    lines.push(...collectRowsForBins(solution.bins, '阶段2-SPU大箱'));
  } else {
    lines.push(...collectRowsForBins(solution.bins, '单级分箱'));
  }

  const bom = '\uFEFF';
  const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const safeName = scenarioTitle.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 32);
  const a = document.createElement('a');
  a.href = url;
  a.download = `SmartPack_SOP_${safeName}_${solution.solver_name}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** Export raw structured JSON solution for archiving or audit. */
export function downloadSopJson(solution: PackingSolution, scenarioTitle: string) {
  const blob = new Blob([JSON.stringify(solution, null, 2)], {
    type: 'application/json;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const safeName = scenarioTitle.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 32);
  const a = document.createElement('a');
  a.href = url;
  a.download = `SmartPack_Plan_${safeName}_${solution.solver_name}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
