export interface ItemSpec {
  sku_id: string;
  name: string;
  length: number;
  width: number;
  height: number;
  weight_kg: number;
  quantity: number;
  fragile: boolean;
  up_only: boolean;
  max_load_above_kg: number | null;
  must_link_group: string | null;
  sku_box_group: string | null;
  conflict_tag: string | null;
  color: string;
}

export interface BinType {
  bin_type_id: string;
  name: string;
  length: number;
  width: number;
  height: number;
  max_weight_kg: number;
  cost: number;
  level: 'sku' | 'spu' | 'any';
  max_count: number;
}

export interface PackingConstraints {
  enable_weight_limit: boolean;
  enable_support_check: boolean;
  min_support_ratio: number;
  enable_fragile_check: boolean;
  enable_load_bearing_check: boolean;
  enable_up_only: boolean;
  enable_cog_check: boolean;
  max_cog_offset_ratio: number;
  max_cog_height_ratio: number;
  enable_must_link: boolean;
  enable_cannot_link: boolean;
  cannot_link_pairs: [string, string][];
  weight_cost: number;
  weight_waste_volume: number;
  weight_cog_deviation: number;
}

export interface Placement {
  instance_id: string;
  sku_id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  placed_l: number;
  placed_w: number;
  placed_h: number;
  orientation: number;
  weight_kg: number;
  fragile: boolean;
  up_only: boolean;
  max_load_above_kg: number | null;
  must_link_group: string | null;
  conflict_tag: string | null;
  color: string;
  step_order: number;
  support_ratio: number;
  load_above_kg: number;
  sop_instruction: string;
  children_summary?: string[] | null;
}

export interface CoGReport {
  x: number;
  y: number;
  z: number;
  dx_ratio: number;
  dy_ratio: number;
  z_ratio: number;
  is_within_safe_zone: boolean;
}

export interface BinValidationReport {
  is_feasible: boolean;
  boundary_ok: boolean;
  no_overlap_ok: boolean;
  orientation_ok: boolean;
  weight_ok: boolean;
  support_ok: boolean;
  fragile_ok: boolean;
  load_bearing_ok: boolean;
  cog_ok: boolean;
  cannot_link_ok: boolean;
  violations: string[];
}

export interface PackedBin {
  bin_id: string;
  bin_type_id: string;
  bin_name: string;
  level: 'sku' | 'spu' | 'single';
  length: number;
  width: number;
  height: number;
  max_weight_kg: number;
  cost: number;
  locked: boolean;
  placements: Placement[];
  used_volume_l: number;
  total_volume_l: number;
  volume_utilization: number;
  total_weight_kg: number;
  weight_utilization: number;
  cog: CoGReport;
  validation: BinValidationReport;
}

export interface LowerBoundReport {
  min_bins_volume: number;
  min_bins_weight: number;
  min_bins_1d_milp: number;
  min_cost_lower_bound: number;
  total_item_volume_l: number;
  total_item_weight_kg: number;
  notes: string;
}

export interface SolutionSummary {
  total_bins: number;
  total_items_packed: number;
  unpacked_item_ids: string[];
  total_cost: number;
  total_waste_volume_l: number;
  avg_volume_utilization: number;
  max_cog_offset_ratio: number;
  objective_value: number;
  solve_time_ms: number;
  optimality_gap_cost_pct: number | null;
  must_link_ok: boolean;
  all_feasible: boolean;
  global_violations: string[];
}

export interface PackingSolution {
  solver_name: string;
  solver_label: string;
  status: 'optimal' | 'feasible' | 'time_limit_feasible' | 'infeasible' | 'partial';
  mode: 'single' | 'two_level';
  bins: PackedBin[];
  stage1_sku_bins?: PackedBin[] | null;
  summary: SolutionSummary;
  lower_bound?: LowerBoundReport | null;
  metadata: Record<string, unknown>;
}

export interface PresetScenario {
  preset_id: string;
  title: string;
  subtitle: string;
  description: string;
  recommended_mode: 'single' | 'two_level';
  recommended_solver: 'greedy_ffd' | 'beam_setcover' | 'exact_cpsat';
  items: ItemSpec[];
  bin_types: BinType[];
  constraints: PackingConstraints;
}

export interface ArenaResponse {
  lower_bound: LowerBoundReport;
  solutions: PackingSolution[];
  best_solver_name: string | null;
}

export interface ReoptimizeResponse {
  reoptimized_solution: PackingSolution;
  locked_bins_preserved: number;
  reworked_bins_count: number;
  new_bins_opened: number;
  baseline_full_repack_reworked_bins: number;
  notes: string;
}
