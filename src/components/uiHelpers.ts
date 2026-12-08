import type {
  MachineConfig,
  MoveCategory,
  OptimalityStatus,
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

export function formatKwh(value: number): string {
  const clean = Math.abs(value) < 0.05 ? 0 : value;
  return Number.isInteger(clean)
    ? clean.toLocaleString('en-US')
    : clean.toLocaleString('en-US', {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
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

export interface TierStyleSet {
  label: string;
  cellBg: string;
  cellBorder: string;
  cellText: string;
  pill: string;
  dot: string;
}

const TIER_STYLE_MAP: Record<TariffTier, TierStyleSet> = {
  'off-peak': {
    label: 'Off-Peak',
    cellBg: 'bg-emerald-50/90',
    cellBorder: 'border-emerald-200',
    cellText: 'text-emerald-900',
    pill: 'bg-emerald-100 text-emerald-800 border-emerald-300',
    dot: 'bg-emerald-500',
  },
  'mid-peak': {
    label: 'Mid-Peak',
    cellBg: 'bg-sky-50/90',
    cellBorder: 'border-sky-200',
    cellText: 'text-sky-900',
    pill: 'bg-sky-100 text-sky-800 border-sky-300',
    dot: 'bg-sky-500',
  },
  shoulder: {
    label: 'Shoulder',
    cellBg: 'bg-amber-50/90',
    cellBorder: 'border-amber-200',
    cellText: 'text-amber-900',
    pill: 'bg-amber-100 text-amber-900 border-amber-300',
    dot: 'bg-amber-500',
  },
  peak: {
    label: 'Peak',
    cellBg: 'bg-rose-50/95',
    cellBorder: 'border-rose-200',
    cellText: 'text-rose-900',
    pill: 'bg-rose-100 text-rose-800 border-rose-300',
    dot: 'bg-rose-500',
  },
  custom: {
    label: 'Custom',
    cellBg: 'bg-indigo-50/90',
    cellBorder: 'border-indigo-200',
    cellText: 'text-indigo-900',
    pill: 'bg-indigo-100 text-indigo-800 border-indigo-300',
    dot: 'bg-indigo-500',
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
          'bg-emerald-100 text-emerald-900 border border-emerald-300',
        panelClass: 'border-emerald-200 bg-emerald-50/60',
      };
    case 'heuristic_recommendation':
      return {
        badgeText: 'Heuristic Recommendation (Not Proven Optimal)',
        shortLabel: 'Heuristic Recommendation',
        badgeClass: 'bg-amber-100 text-amber-950 border border-amber-300',
        panelClass: 'border-amber-300 bg-amber-50/60',
      };
    case 'infeasible':
      return {
        badgeText: 'Infeasible — No Valid Schedule',
        shortLabel: 'Infeasible',
        badgeClass: 'bg-rose-100 text-rose-900 border border-rose-300',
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
        badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      };
    case 'cost_reduction':
      return {
        label: 'Cost Reduction',
        badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
      };
    case 'displacement_tradeoff':
      return {
        label: 'Displacement Tradeoff',
        badgeClass: 'bg-amber-100 text-amber-900 border-amber-200',
      };
    case 'fixed_locked_or_started':
      return {
        label: 'Locked / Started Fixed',
        badgeClass: 'bg-slate-200 text-slate-800 border-slate-300',
      };
    case 'unchanged_optimal':
      return {
        label:
          optimalityStatus === 'heuristic_recommendation'
            ? 'Unchanged Position'
            : 'Unchanged Optimal',
        badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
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
