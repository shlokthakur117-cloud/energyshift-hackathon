import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  CopilotResponse,
  DraftJobResponse,
  JobInput,
  MachineConfig,
  MoveCategory,
  OptimalityStatus,
  OptimizationResult,
  TariffTier,
} from '@/types/energyshift';

export function normalizeZero(value: number): number {
  return Math.abs(value) < 0.005 ? 0 : value;
}

export function formatCurrency(amount: number, currencySymbol = '$'): string {
  const clean = normalizeZero(amount);
  const sign = clean < 0 ? '-' : '';
  return `${sign}${currencySymbol}${Math.abs(clean).toFixed(2)}`;
}

export function formatSignedCurrency(
  amount: number,
  currencySymbol = '$'
): string {
  const clean = normalizeZero(amount);
  if (clean === 0) return `${currencySymbol}0.00`;
  const sign = clean > 0 ? '+' : '-';
  return `${sign}${currencySymbol}${Math.abs(clean).toFixed(2)}`;
}

export function formatUnitPrice(
  price: number,
  currencySymbol = '$',
  decimals = 2
): string {
  const clean = Math.abs(price) < 1e-6 ? 0 : price;
  return `${currencySymbol}${clean.toFixed(decimals)}`;
}

export function formatPercent(value: number): string {
  const clean = normalizeZero(value);
  return `${clean.toFixed(1)}%`;
}

export function formatElapsedMs(elapsedMs: number): string {
  const clean = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  return `${clean.toFixed(2)} ms`;
}

export function formatKwh(value: number): string {
  const clean = Math.abs(value) < 0.05 ? 0 : value;
  return Number.isInteger(clean)
    ? clean.toLocaleString('en-US')
    : clean.toLocaleString('en-US', {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      });
}

export function formatIsoTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatSlotShortLabel(
  slot: number,
  machine: MachineConfig
): string {
  const totalMinutes = machine.startHourOfDay * 60 + slot * machine.slotMinutes;
  const wrappedMinutes = ((totalMinutes % 1440) + 1440) % 1440;
  const hh = Math.floor(wrappedMinutes / 60);
  const mm = wrappedMinutes % 60;
  if (mm === 0) {
    return String(hh).padStart(2, '0');
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function formatSafeSlotTime(
  slot: number,
  machine: MachineConfig,
  scheduler: Pick<SchedulerModuleContract, 'formatSlotTime'>
): string {
  if (!Number.isFinite(slot) || slot < 0 || slot > machine.horizonSlots) {
    return 'Invalid';
  }
  return scheduler.formatSlotTime(slot, machine);
}

export function formatShiftBadge(
  slotShift: number,
  machine: MachineConfig
): string {
  if (slotShift === 0) return '0';
  const sign = slotShift > 0 ? '+' : '-';
  const absSlots = Math.abs(slotShift);
  if (machine.slotMinutes === 60) {
    return `${sign}${absSlots}h`;
  }
  const mins = absSlots * machine.slotMinutes;
  if (mins % 60 === 0) {
    return `${sign}${mins / 60}h`;
  }
  return `${sign}${absSlots}s`;
}

export function formatSlotListCompact(slots: number[]): string {
  if (slots.length === 0) return 'None';
  const sorted = [...new Set(slots)].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];

  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}–${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}–${prev}`);
  return ranges.join(', ');
}

export function formatAiSourceLabel(
  source: 'gemini' | 'deterministic-fallback',
  modelUsed?: string
): string {
  if (source !== 'gemini') return 'Deterministic Fallback';
  if (modelUsed === 'gemini-3.5-flash-lite') return 'Gemini 3.5 Flash-Lite';
  if (modelUsed === 'gemini-4-hydrogen') return 'Gemini 4 Hydrogen';
  return modelUsed ? `Gemini (${modelUsed})` : 'Gemini';
}

export function generateUniqueJobId(
  existingJobs: readonly JobInput[],
  basePrefix = 'JOB'
): string {
  const existing = new Set(existingJobs.map((j) => j.id.trim().toUpperCase()));
  for (let i = existingJobs.length + 1; i < existingJobs.length + 500; i += 1) {
    const candidate = `${basePrefix}-${String(i).padStart(2, '0')}`;
    if (!existing.has(candidate.toUpperCase())) {
      return candidate;
    }
  }
  return `${basePrefix}-${Date.now().toString().slice(-4)}`;
}

export function summarizeResultCost(
  res: OptimizationResult,
  currencySymbol: string
): string {
  if (!res.feasible || res.optimalityStatus === 'infeasible' || !res.proposed) {
    return 'Infeasible';
  }
  return formatCurrency(res.proposed.metrics.totalCost, currencySymbol);
}

export function summarizeBaselineCost(
  res: OptimizationResult,
  currencySymbol: string
): string {
  if (!res.baseline) return 'Unavailable';
  return formatCurrency(res.baseline.metrics.totalCost, currencySymbol);
}

export function summarizeOnTimeRatio(
  res: OptimizationResult,
  fallbackTotalJobs: number
): string {
  if (res.feasible && res.proposed) {
    return `${res.proposed.metrics.onTimeJobs} / ${res.proposed.metrics.totalJobs}`;
  }
  if (res.baseline) {
    return `${res.baseline.metrics.onTimeJobs} / ${res.baseline.metrics.totalJobs}`;
  }
  return `0 / ${fallbackTotalJobs}`;
}

export function parseTariffTier(value: string): TariffTier {
  switch (value) {
    case 'off-peak':
    case 'mid-peak':
    case 'shoulder':
    case 'peak':
    case 'custom':
      return value;
    default:
      return 'custom';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseSourceTag(
  value: unknown
): 'gemini' | 'deterministic-fallback' | null {
  if (value === 'gemini' || value === 'deterministic-fallback') {
    return value;
  }
  return null;
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

function isJobInputLike(value: unknown): value is JobInput {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.duration === 'number' &&
    typeof value.energyPerSlot === 'number' &&
    typeof value.earliestStart === 'number' &&
    typeof value.dueTime === 'number' &&
    typeof value.locked === 'boolean' &&
    typeof value.started === 'boolean' &&
    (value.fixedStartSlot === null || typeof value.fixedStartSlot === 'number')
  );
}

/**
 * Runtime guard for `/api/draft-job` JSON responses (avoids unsafe type casts).
 */
export function parseDraftJobResponse(raw: unknown): DraftJobResponse | null {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') return null;
  const source = parseSourceTag(raw.source) ?? 'deterministic-fallback';

  return {
    ok: raw.ok,
    source,
    modelUsed: typeof raw.modelUsed === 'string' ? raw.modelUsed : undefined,
    draft: isJobInputLike(raw.draft) ? raw.draft : undefined,
    reasoning: typeof raw.reasoning === 'string' ? raw.reasoning : undefined,
    warnings: parseStringArray(raw.warnings),
    error: typeof raw.error === 'string' ? raw.error : undefined,
  };
}

function isCopilotProposalLike(
  value: unknown
): value is NonNullable<CopilotResponse['proposal']> {
  if (!isRecord(value)) return false;
  return (
    typeof value.summary === 'string' &&
    typeof value.explanation === 'string' &&
    Array.isArray(value.operations) &&
    value.operations.every(
      (op) =>
        isRecord(op) &&
        (op.type === 'update_tariff_range' ||
          op.type === 'update_job' ||
          op.type === 'add_job')
    ) &&
    Array.isArray(value.changePreviews) &&
    value.changePreviews.every((item) => typeof item === 'string') &&
    Array.isArray(value.warnings) &&
    value.warnings.every((item) => typeof item === 'string')
  );
}

/**
 * Runtime guard for `/api/copilot` JSON responses (avoids unsafe type casts).
 */
export function parseCopilotResponse(raw: unknown): CopilotResponse | null {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') return null;
  const source = parseSourceTag(raw.source) ?? 'deterministic-fallback';

  return {
    ok: raw.ok,
    source,
    modelUsed: typeof raw.modelUsed === 'string' ? raw.modelUsed : undefined,
    unsupported:
      typeof raw.unsupported === 'boolean' ? raw.unsupported : undefined,
    proposal: isCopilotProposalLike(raw.proposal) ? raw.proposal : undefined,
    warnings: parseStringArray(raw.warnings),
    error: typeof raw.error === 'string' ? raw.error : undefined,
  };
}

export interface TierStyleSet {
  label: string;
  shortCode: 'OFF' | 'MID' | 'SHD' | 'PEAK' | 'CUST';
  cellBg: string;
  cellBorder: string;
  accentBorder: string;
  cellText: string;
  pill: string;
  dot: string;
}

const TIER_STYLE_MAP: Record<TariffTier, TierStyleSet> = {
  'off-peak': {
    label: 'Off-Peak',
    shortCode: 'OFF',
    cellBg: 'bg-emerald-50',
    cellBorder: 'border-emerald-300',
    accentBorder: 'border-t-2 border-t-emerald-700',
    cellText: 'text-emerald-950',
    pill: 'bg-emerald-100 text-emerald-950 border-emerald-400',
    dot: 'bg-emerald-700',
  },
  'mid-peak': {
    label: 'Mid-Peak',
    shortCode: 'MID',
    cellBg: 'bg-sky-50',
    cellBorder: 'border-sky-300',
    accentBorder: 'border-t-2 border-t-sky-700',
    cellText: 'text-sky-950',
    pill: 'bg-sky-100 text-sky-950 border-sky-400',
    dot: 'bg-sky-700',
  },
  shoulder: {
    label: 'Shoulder',
    shortCode: 'SHD',
    cellBg: 'bg-amber-50',
    cellBorder: 'border-amber-300',
    accentBorder: 'border-t-2 border-t-amber-700',
    cellText: 'text-amber-950',
    pill: 'bg-amber-100 text-amber-950 border-amber-400',
    dot: 'bg-amber-700',
  },
  peak: {
    label: 'Peak',
    shortCode: 'PEAK',
    cellBg: 'bg-rose-50',
    cellBorder: 'border-rose-300',
    accentBorder: 'border-t-4 border-t-rose-700',
    cellText: 'text-rose-950',
    pill: 'bg-rose-100 text-rose-950 border-rose-400',
    dot: 'bg-rose-700',
  },
  custom: {
    label: 'Custom',
    shortCode: 'CUST',
    cellBg: 'bg-indigo-50',
    cellBorder: 'border-indigo-300',
    accentBorder: 'border-t-2 border-t-indigo-700 border-dashed',
    cellText: 'text-indigo-950',
    pill: 'bg-indigo-100 text-indigo-950 border-indigo-400',
    dot: 'bg-indigo-700',
  },
};

export function getTierStyles(tier: TariffTier): TierStyleSet {
  return TIER_STYLE_MAP[tier] ?? TIER_STYLE_MAP.custom;
}

export function getOptimalityMeta(status: OptimalityStatus): {
  badgeText: string;
  shortLabel: string;
  badgeClass: string;
  panelClass: string;
} {
  switch (status) {
    case 'proven_optimal':
      return {
        badgeText: 'Proven Optimal',
        shortLabel: 'Proven Optimal',
        badgeClass:
          'bg-emerald-100 text-emerald-950 border border-emerald-400',
        panelClass: 'border-emerald-300 bg-emerald-50/70',
      };
    case 'heuristic_recommendation':
      return {
        badgeText: 'Heuristic Recommendation (Not Proven Optimal)',
        shortLabel: 'Heuristic (Not Proven Optimal)',
        badgeClass: 'bg-amber-100 text-amber-950 border border-amber-400',
        panelClass: 'border-amber-300 bg-amber-50/70',
      };
    case 'infeasible':
      return {
        badgeText: 'Infeasible — No Valid Schedule',
        shortLabel: 'Infeasible',
        badgeClass: 'bg-rose-100 text-rose-950 border border-rose-400',
        panelClass: 'border-rose-300 bg-rose-50/70',
      };
  }
}

export function getMoveCategoryMeta(
  category: MoveCategory,
  optimalityStatus: OptimalityStatus
): {
  label: string;
  badgeClass: string;
} {
  switch (category) {
    case 'peak_avoidance':
      return {
        label: 'Peak Avoidance',
        badgeClass: 'bg-emerald-100 text-emerald-950 border-emerald-300',
      };
    case 'cost_reduction':
      return {
        label: 'Cost Reduction',
        badgeClass: 'bg-sky-100 text-sky-950 border-sky-300',
      };
    case 'displacement_tradeoff':
      return {
        label: 'Displacement Tradeoff',
        badgeClass: 'bg-amber-100 text-amber-950 border-amber-300',
      };
    case 'fixed_locked_or_started':
      return {
        label: 'Locked / Started Fixed',
        badgeClass: 'bg-slate-200 text-slate-900 border-slate-400',
      };
    case 'unchanged_optimal':
      return {
        label:
          optimalityStatus === 'heuristic_recommendation'
            ? 'Unchanged Position'
            : 'Unchanged Optimal',
        badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
      };
  }
}

export function triggerBrowserDownload(
  filename: string,
  content: string,
  mimeType: string
): void {
  if (typeof window === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
