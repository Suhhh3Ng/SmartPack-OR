import type {
  ArenaResponse,
  BinType,
  ItemSpec,
  PackedBin,
  PackingConstraints,
  PackingSolution,
  Placement,
  PresetScenario,
  ReoptimizeResponse,
} from '../types/packing';

const API_BASE = '/api';

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export function fetchHealth() {
  return requestJson<{
    status: string;
    service: string;
    version: string;
    solvers_available: Record<string, boolean>;
  }>('/health');
}

export function fetchPresets() {
  return requestJson<PresetScenario[]>('/presets');
}

export function solveOrder(payload: {
  items: ItemSpec[];
  bin_types: BinType[];
  constraints: PackingConstraints;
  solver: 'greedy_ffd' | 'beam_setcover' | 'exact_cpsat';
  mode?: 'single' | 'two_level';
  time_limit_sec?: number;
}) {
  return requestJson<PackingSolution>('/solve', {
    method: 'POST',
    body: JSON.stringify({
      mode: 'single',
      time_limit_sec: 3.0,
      ...payload,
    }),
  });
}

export function validateBinLayout(payload: {
  bin_id: string;
  bin_type: BinType;
  placements: Placement[];
  constraints: PackingConstraints;
}) {
  return requestJson<PackedBin>('/validate-bin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function runArena(payload: {
  items: ItemSpec[];
  bin_types: BinType[];
  constraints: PackingConstraints;
  solvers?: ('greedy_ffd' | 'beam_setcover' | 'exact_cpsat')[];
  time_limit_sec?: number;
}) {
  return requestJson<ArenaResponse>('/arena', {
    method: 'POST',
    body: JSON.stringify({
      solvers: ['greedy_ffd', 'beam_setcover', 'exact_cpsat'],
      time_limit_sec: 3.0,
      ...payload,
    }),
  });
}

export function reoptimizeOrder(payload: {
  current_bins: PackedBin[];
  locked_bin_ids: string[];
  added_items: ItemSpec[];
  removed_instance_ids: string[];
  bin_types: BinType[];
  constraints: PackingConstraints;
  solver?: 'greedy_ffd' | 'beam_setcover';
}) {
  return requestJson<ReoptimizeResponse>('/reoptimize', {
    method: 'POST',
    body: JSON.stringify({
      solver: 'beam_setcover',
      ...payload,
    }),
  });
}
