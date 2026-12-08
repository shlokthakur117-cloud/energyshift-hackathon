'use client';

import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Lock,
  Play,
  Wrench,
  X,
} from 'lucide-react';
import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  DowntimeWindow,
  JobMoveExplanation,
  OptimizationResult,
  ScenarioData,
  ScheduledJobPlacement,
  TariffSlot,
  TariffTier,
} from '@/types/energyshift';
import {
  formatCurrency,
  formatKwh,
  formatShiftBadge,
  formatSlotShortLabel,
  formatUnitPrice,
  getTierStyles,
} from './uiHelpers';

export interface ScheduleTimelineProps {
  scenario: ScenarioData;
  result: OptimizationResult;
  scheduler: SchedulerModuleContract;
  selectedJobId: string | null;
  onSelectJob: (jobId: string | null) => void;
}

const LEGEND_TIERS: readonly TariffTier[] = [
  'off-peak',
  'mid-peak',
  'shoulder',
  'peak',
  'custom',
];

const CLOSED_HATCH_BG =
  'repeating-linear-gradient(135deg, #f1f5f9, #f1f5f9 4px, #cbd5e1 4px, #cbd5e1 8px)';
const DOWNTIME_HATCH_BG =
  'repeating-linear-gradient(135deg, #fff1f2, #fff1f2 4px, #fecdd3 4px, #fecdd3 8px)';

export function ScheduleTimeline({
  scenario,
  result,
  scheduler,
  selectedJobId,
  onSelectJob,
}: ScheduleTimelineProps) {
  const { machine, tariffs, jobs } = scenario;
  const horizon = Math.max(1, machine.horizonSlots);
  const currency = machine.currencySymbol || '$';

  const tariffBySlot = useMemo(() => {
    const map = new Map<number, TariffSlot>();
    for (const t of tariffs) {
      map.set(t.slot, t);
    }
    return map;
  }, [tariffs]);

  const availableMask = useMemo(
    () => scheduler.getAvailableSlotMask(machine),
    [scheduler, machine]
  );

  const downtimeBySlot = useMemo(() => {
    const map = new Map<number, DowntimeWindow>();
    for (const dt of machine.downtimeWindows) {
      for (
        let s = Math.max(0, dt.startSlot);
        s < Math.min(horizon, dt.endSlot);
        s += 1
      ) {
        map.set(s, dt);
      }
    }
    return map;
  }, [machine.downtimeWindows, horizon]);

  const baselineByJob = useMemo(() => {
    const map = new Map<string, ScheduledJobPlacement>();
    for (const p of result.baseline?.placements ?? []) {
      map.set(p.jobId, p);
    }
    return map;
  }, [result.baseline]);

  const proposedByJob = useMemo(() => {
    const map = new Map<string, ScheduledJobPlacement>();
    for (const p of result.proposed?.placements ?? []) {
      map.set(p.jobId, p);
    }
    return map;
  }, [result.proposed]);

  const moveByJob = useMemo(() => {
    const map = new Map<string, JobMoveExplanation>();
    for (const m of result.explanations?.jobMoves ?? []) {
      map.set(m.jobId, m);
    }
    return map;
  }, [result.explanations]);

  const slots = useMemo(
    () => Array.from({ length: horizon }, (_, idx) => idx),
    [horizon]
  );

  const gridTemplateColumns = `var(--timeline-label-col, 168px) repeat(${horizon}, minmax(48px, 1fr))`;
  const minTimelineWidth = `calc(var(--timeline-label-col, 168px) + ${horizon * 48}px)`;

  const selectedJob = selectedJobId
    ? jobs.find((j) => j.id === selectedJobId) ?? null
    : null;
  const selectedBaseline = selectedJobId
    ? baselineByJob.get(selectedJobId) ?? null
    : null;
  const selectedProposed = selectedJobId
    ? proposedByJob.get(selectedJobId) ?? null
    : null;

  const isScheduleFeasible =
    result.feasible &&
    result.optimalityStatus !== 'infeasible' &&
    result.proposed !== null;

  const proposedTrackTitle =
    result.optimalityStatus === 'proven_optimal'
      ? 'Proposed Optimal'
      : result.optimalityStatus === 'heuristic_recommendation'
        ? 'Proposed Heuristic'
        : 'Proposed Schedule';

  const proposedStatusBadge =
    result.optimalityStatus === 'proven_optimal'
      ? 'OPT'
      : result.optimalityStatus === 'heuristic_recommendation'
        ? 'HEUR'
        : 'BLOCKED';

  return (
    <section
      aria-label="Hourly tariff and schedule timeline"
      className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      {/* Card Header + Non-Color-Only Legend */}
      <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3.5 xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Schedule &amp; Tariff Horizon Timeline ({horizon} slots ·{' '}
            {machine.slotMinutes}m/slot)
          </h2>
          <p className="text-xs text-slate-600">
            Select any job block to inspect Baseline (EDD) vs. Proposed placement, shifts, and cost drivers.
          </p>
        </div>

        {/* High-Contrast Non-Color-Only Legend */}
        <div
          aria-label="Timeline symbol and tier legend"
          className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-slate-800"
        >
          {LEGEND_TIERS.map((tier) => {
            const styles = getTierStyles(tier);
            return (
              <span
                key={`legend-tier-${tier}`}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${styles.pill} ${styles.accentBorder}`}
              >
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 rounded-full ${styles.dot}`}
                />
                <span className="font-mono text-[10px]">{styles.shortCode}</span>
                <span>{styles.label}</span>
              </span>
            );
          })}

          <span
            className="inline-flex items-center gap-1 rounded border border-slate-400 px-1.5 py-0.5 text-slate-900"
            style={{ backgroundImage: CLOSED_HATCH_BG }}
          >
            <Ban className="h-3 w-3 text-slate-700" aria-hidden="true" />
            <span>CLSD Closed</span>
          </span>

          <span
            className="inline-flex items-center gap-1 rounded border border-rose-400 px-1.5 py-0.5 text-rose-950"
            style={{ backgroundImage: DOWNTIME_HATCH_BG }}
          >
            <Wrench className="h-3 w-3 text-rose-800" aria-hidden="true" />
            <span>DOWN Downtime</span>
          </span>

          <span className="inline-flex items-center gap-1 rounded border-2 border-dashed border-slate-500 bg-slate-50 px-1.5 py-0.5 text-slate-900">
            Baseline (EDD)
          </span>

          <span className="inline-flex items-center gap-1 rounded border-2 border-emerald-700 bg-emerald-50 px-1.5 py-0.5 text-emerald-950">
            Proposed
          </span>

          <span className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-white">
            <Lock className="h-2.5 w-2.5" aria-hidden="true" />
            Locked
          </span>

          <span className="inline-flex items-center gap-1 rounded border border-indigo-700 bg-indigo-700 px-1.5 py-0.5 text-white">
            <Play className="h-2.5 w-2.5" aria-hidden="true" />
            Started
          </span>
        </div>
      </div>

      {/* Horizontal Scroll Container */}
      <div className="w-full overflow-x-auto" style={{ contain: 'layout' }}>
        <div
          role="grid"
          aria-label="Hourly energy tariff, machine availability, baseline dispatch, and proposed schedule grid"
          className="w-full divide-y divide-slate-200"
          style={{ minWidth: minTimelineWidth }}
        >
          {/* ROW 1: Energy Tariff Strip */}
          <div
            role="row"
            aria-label="Hourly energy tariff prices and tiers"
            className="grid items-stretch"
            style={{ gridTemplateColumns }}
          >
            <div
              role="rowheader"
              className="sticky left-0 z-20 flex flex-col justify-center border-r border-slate-200 bg-slate-50 px-2.5 py-2.5 sm:px-3"
            >
              <span className="text-xs font-semibold text-slate-900">
                Energy Tariff
              </span>
              <span className="text-[11px] text-slate-600 tabular-nums">
                Time · {currency}/kWh · Tier
              </span>
            </div>

            {slots.map((slot) => {
              const tariff = tariffBySlot.get(slot);
              const tier = tariff?.tier ?? 'custom';
              const styles = getTierStyles(tier);
              const price = tariff ? tariff.pricePerKwh : 0;
              const clock = formatSlotShortLabel(slot, machine);
              const slotTimeLabel = scheduler.formatSlotTime(slot, machine);
              const priceDetailed = formatUnitPrice(price, currency, 3);
              const ariaLabel = `Slot ${slot} at ${slotTimeLabel}: ${styles.label} tier (${styles.shortCode}), ${priceDetailed} per kilowatt-hour`;

              return (
                <div
                  key={`tariff-${slot}`}
                  role="gridcell"
                  aria-label={ariaLabel}
                  title={`Slot ${slot} (${slotTimeLabel}) · ${
                    tariff?.periodLabel ?? styles.label
                  } [${styles.shortCode}] · ${priceDetailed}/kWh`}
                  className={`flex flex-col items-center justify-center border-r px-1 py-2 text-center tabular-nums ${styles.cellBg} ${styles.cellBorder} ${styles.accentBorder} ${styles.cellText}`}
                >
                  <span className="text-[10px] font-semibold">
                    {clock}
                  </span>
                  <span className="mt-0.5 text-[11px] font-bold">
                    {formatUnitPrice(price, currency, 2)}
                  </span>
                  <span className="mt-0.5 rounded bg-white/80 px-1 font-mono text-[9px] font-bold tracking-tight">
                    {styles.shortCode}
                  </span>
                </div>
              );
            })}
          </div>

          {/* ROW 2: Machine Availability Track */}
          <div
            role="row"
            aria-label="Machine operating windows and planned downtime"
            className="grid items-stretch"
            style={{ gridTemplateColumns }}
          >
            <div
              role="rowheader"
              style={{ gridColumn: '1', gridRow: '1' }}
              className="sticky left-0 z-20 flex flex-col justify-center border-r border-slate-200 bg-slate-50 px-2.5 py-2.5 sm:px-3"
            >
              <span className="text-xs font-semibold text-slate-900">
                Machine Availability
              </span>
              <span className="text-[11px] text-slate-600">
                Open · Closed · Downtime
              </span>
            </div>

            {slots.map((slot) => {
              const dt = downtimeBySlot.get(slot);
              const isAvailable = availableMask[slot] ?? false;
              const slotTimeLabel = scheduler.formatSlotTime(slot, machine);

              if (dt) {
                return (
                  <div
                    key={`avail-${slot}`}
                    role="gridcell"
                    aria-label={`Slot ${slot} (${slotTimeLabel}): Planned downtime — ${dt.reason}`}
                    style={{
                      gridColumn: `${slot + 2} / span 1`,
                      gridRow: '1',
                      backgroundImage: DOWNTIME_HATCH_BG,
                    }}
                    title={`Planned Downtime: ${dt.reason} (${scheduler.formatSlotRange(
                      dt.startSlot,
                      dt.endSlot,
                      machine
                    )})`}
                    className="flex min-h-[44px] items-center justify-center border-r border-rose-300 px-0.5 text-[9px] font-bold text-rose-950"
                  >
                    <span className="rounded bg-white/85 px-1 py-0.5 font-mono">
                      DOWN
                    </span>
                  </div>
                );
              }

              if (!isAvailable) {
                return (
                  <div
                    key={`avail-${slot}`}
                    role="gridcell"
                    aria-label={`Slot ${slot} (${slotTimeLabel}): Closed operating window`}
                    style={{
                      gridColumn: `${slot + 2} / span 1`,
                      gridRow: '1',
                      backgroundImage: CLOSED_HATCH_BG,
                    }}
                    title={`Closed Window (${slotTimeLabel})`}
                    className="flex min-h-[44px] items-center justify-center border-r border-slate-300 text-[9px] font-bold text-slate-800"
                  >
                    <span className="rounded bg-white/85 px-1 py-0.5 font-mono">
                      CLSD
                    </span>
                  </div>
                );
              }

              return (
                <div
                  key={`avail-${slot}`}
                  role="gridcell"
                  aria-label={`Slot ${slot} (${slotTimeLabel}): Open operating slot`}
                  style={{
                    gridColumn: `${slot + 2} / span 1`,
                    gridRow: '1',
                  }}
                  title={`Open Operating Slot (${slotTimeLabel})`}
                  className="flex min-h-[44px] items-center justify-center border-r border-slate-200 bg-white text-[9px] font-semibold text-emerald-900"
                >
                  <span>OPEN</span>
                </div>
              );
            })}

            {/* Spanned Downtime Reason Labels */}
            {machine.downtimeWindows.map((dt) => {
              const clampedStart = Math.max(0, dt.startSlot);
              const clampedEnd = Math.min(horizon, dt.endSlot);
              const span = clampedEnd - clampedStart;
              if (span <= 0) return null;
              return (
                <div
                  key={`dt-label-${dt.id}`}
                  aria-hidden="true"
                  style={{
                    gridColumn: `${clampedStart + 2} / span ${span}`,
                    gridRow: '1',
                  }}
                  title={`Planned Downtime: ${dt.reason} (${scheduler.formatSlotRange(
                    dt.startSlot,
                    dt.endSlot,
                    machine
                  )})`}
                  className="pointer-events-none z-10 m-1 flex min-w-0 items-center justify-center gap-1 overflow-hidden rounded border border-rose-400 bg-rose-100/95 px-1.5 text-[10px] font-bold text-rose-950 shadow-2xs"
                >
                  <Wrench className="h-3 w-3 shrink-0 text-rose-800" aria-hidden="true" />
                  <span className="truncate">DOWN · {dt.reason}</span>
                </div>
              );
            })}
          </div>

          {/* ROW 3: Baseline Dispatch (EDD) Track */}
          <div
            role="row"
            aria-label="Baseline Earliest Due Date dispatch schedule"
            className="grid items-stretch"
            style={{ gridTemplateColumns }}
          >
            <div
              role="rowheader"
              style={{ gridColumn: '1', gridRow: '1' }}
              className="sticky left-0 z-20 flex flex-col justify-center border-r border-slate-200 bg-slate-50 px-2.5 py-3 sm:px-3"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-900">
                  Baseline (EDD)
                </span>
                <span className="rounded border border-dashed border-slate-500 bg-white px-1 py-0.2 font-mono text-[9px] font-bold text-slate-800">
                  BASE
                </span>
              </div>
              <span className="truncate text-[11px] font-medium text-slate-700 tabular-nums">
                {result.baseline
                  ? `${formatCurrency(
                      result.baseline.metrics.totalCost,
                      currency
                    )} · Unoptimized`
                  : 'No valid baseline'}
              </span>
            </div>

            {/* Background Grid Cells */}
            {slots.map((slot) => {
              const isOpen =
                (availableMask[slot] ?? false) && !downtimeBySlot.has(slot);
              return (
                <div
                  key={`base-bg-${slot}`}
                  aria-hidden="true"
                  style={{
                    gridColumn: `${slot + 2} / span 1`,
                    gridRow: '1',
                  }}
                  className={`min-h-[68px] border-r border-slate-200 ${
                    isOpen ? 'bg-white' : 'bg-slate-100/80'
                  }`}
                />
              );
            })}

            {result.baseline && result.baseline.placements.length > 0 ? (
              result.baseline.placements.map((placement) => {
                const start = Math.max(0, placement.startSlot);
                const end = Math.min(horizon, placement.endSlot);
                const span = end - start;
                if (span <= 0) return null;

                const isSelected = selectedJobId === placement.jobId;
                const timeRange = scheduler.formatSlotRange(
                  placement.startSlot,
                  placement.endSlot,
                  machine
                );
                const costLabel = formatCurrency(placement.totalCost, currency);
                const pinParts = [
                  placement.locked ? 'Locked' : '',
                  placement.started ? 'Started' : '',
                ]
                  .filter(Boolean)
                  .join(' and ');
                const ariaLabel = `Baseline EDD placement: ${placement.jobId} ${placement.jobName}, ${timeRange}, cost ${costLabel}, ${
                  placement.onTime ? 'On time' : 'Late'
                }${pinParts ? `, ${pinParts}` : ''}`;

                return (
                  <div
                    key={`base-job-${placement.jobId}`}
                    role="gridcell"
                    style={{
                      gridColumn: `${start + 2} / span ${span}`,
                      gridRow: '1',
                    }}
                    className="z-10 m-1 flex min-w-0"
                  >
                    <button
                      type="button"
                      aria-label={ariaLabel}
                      aria-pressed={isSelected}
                      onClick={() =>
                        onSelectJob(isSelected ? null : placement.jobId)
                      }
                      title={`Baseline (EDD) ${placement.jobId} (${placement.jobName}) · ${timeRange} · ${costLabel}`}
                      className={`flex w-full min-w-0 flex-col justify-between overflow-hidden rounded-md border-2 border-dashed ${
                        span === 1 ? 'px-1 py-1' : 'px-2 py-1.5'
                      } text-left transition ${
                        placement.locked || placement.started
                          ? 'border-slate-600 bg-slate-100 text-slate-950'
                          : 'border-slate-400 bg-slate-50 text-slate-950'
                      } ${
                        isSelected
                          ? 'ring-2 ring-sky-700 ring-offset-1 shadow-sm'
                          : 'hover:border-slate-600 hover:shadow-xs'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={`truncate font-bold ${
                            span === 1 ? 'text-[10px]' : 'text-[11px]'
                          }`}
                        >
                          {placement.jobId}
                        </span>
                        <div className="flex shrink-0 items-center gap-0.5">
                          {placement.locked && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1 py-0.2 text-[9px] font-bold text-white">
                              <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                              <span className={span >= 2 ? 'inline' : 'sr-only'}>
                                Locked
                              </span>
                            </span>
                          )}
                          {placement.started && !placement.locked && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-indigo-700 px-1 py-0.2 text-[9px] font-bold text-white">
                              <Play className="h-2.5 w-2.5" aria-hidden="true" />
                              <span className={span >= 2 ? 'inline' : 'sr-only'}>
                                Started
                              </span>
                            </span>
                          )}
                        </div>
                      </div>

                      <span className="truncate text-[10px] font-medium text-slate-800">
                        {placement.jobName}
                      </span>

                      <div className="flex items-center justify-between gap-1 text-[10px] font-semibold text-slate-900 tabular-nums">
                        <span className="truncate">{costLabel}</span>
                        {!placement.onTime ? (
                          <span className="rounded border border-rose-300 bg-rose-100 px-1 text-[9px] font-bold text-rose-900">
                            LATE
                          </span>
                        ) : (
                          span >= 2 && (
                            <span className="font-mono text-[9px] font-semibold text-slate-700">
                              EDD
                            </span>
                          )
                        )}
                      </div>
                    </button>
                  </div>
                );
              })
            ) : (
              <div
                role="gridcell"
                style={{
                  gridColumn: `2 / span ${horizon}`,
                  gridRow: '1',
                }}
                className="z-10 m-1.5 flex items-center rounded-md border border-dashed border-slate-400 bg-slate-50 px-3 py-2 text-xs text-slate-700"
              >
                <span className="sticky left-[140px] sm:left-[184px]">
                  No feasible baseline dispatch for current inputs.
                </span>
              </div>
            )}
          </div>

          {/* ROW 4: Proposed Optimal / Heuristic Schedule Track */}
          <div
            role="row"
            aria-label="Proposed optimized schedule placements"
            className="grid items-stretch"
            style={{ gridTemplateColumns }}
          >
            <div
              role="rowheader"
              style={{ gridColumn: '1', gridRow: '1' }}
              className="sticky left-0 z-20 flex flex-col justify-center border-r border-slate-200 bg-slate-50 px-2.5 py-3 sm:px-3"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-950">
                  {proposedTrackTitle}
                </span>
                <span
                  className={`rounded border px-1 py-0.2 font-mono text-[9px] font-bold ${
                    result.optimalityStatus === 'proven_optimal'
                      ? 'border-emerald-400 bg-emerald-100 text-emerald-950'
                      : result.optimalityStatus === 'heuristic_recommendation'
                        ? 'border-amber-400 bg-amber-100 text-amber-950'
                        : 'border-rose-400 bg-rose-100 text-rose-950'
                  }`}
                >
                  {proposedStatusBadge}
                </span>
              </div>
              <span
                className={`truncate text-[11px] font-semibold tabular-nums ${
                  isScheduleFeasible ? 'text-emerald-800' : 'text-rose-800'
                }`}
              >
                {isScheduleFeasible && result.proposed
                  ? `${formatCurrency(
                      result.proposed.metrics.totalCost,
                      currency
                    )} · Proposed`
                  : 'Infeasible — see diagnostics'}
              </span>
            </div>

            {/* Background Grid Cells */}
            {slots.map((slot) => {
              const isOpen =
                (availableMask[slot] ?? false) && !downtimeBySlot.has(slot);
              return (
                <div
                  key={`prop-bg-${slot}`}
                  aria-hidden="true"
                  style={{
                    gridColumn: `${slot + 2} / span 1`,
                    gridRow: '1',
                  }}
                  className={`min-h-[72px] border-r border-slate-200 ${
                    isOpen ? 'bg-white' : 'bg-slate-100/80'
                  }`}
                />
              );
            })}

            {isScheduleFeasible && result.proposed ? (
              result.proposed.placements.map((placement) => {
                const start = Math.max(0, placement.startSlot);
                const end = Math.min(horizon, placement.endSlot);
                const span = end - start;
                if (span <= 0) return null;

                const basePlacement = baselineByJob.get(placement.jobId);
                const moveInfo = moveByJob.get(placement.jobId);
                const slotShift =
                  moveInfo?.slotShift ??
                  (basePlacement
                    ? placement.startSlot - basePlacement.startSlot
                    : 0);
                const isMoved = slotShift !== 0;
                const isFixed = placement.locked || placement.started;
                const isSelected = selectedJobId === placement.jobId;
                const timeRange = scheduler.formatSlotRange(
                  placement.startSlot,
                  placement.endSlot,
                  machine
                );
                const costLabel = formatCurrency(placement.totalCost, currency);
                const shiftText = formatShiftBadge(slotShift, machine);

                const blockSurface = isFixed
                  ? 'bg-slate-100 border-2 border-slate-700 text-slate-950'
                  : isMoved
                    ? 'bg-emerald-50 border-2 border-l-4 border-emerald-700 text-emerald-950'
                    : 'bg-sky-50 border-2 border-sky-600 text-slate-950';

                const statusSummary = [
                  placement.locked ? 'Locked' : '',
                  placement.started ? 'Started' : '',
                  isMoved ? `Shifted ${shiftText} from baseline` : 'Unchanged from baseline',
                ]
                  .filter(Boolean)
                  .join(', ');

                const ariaLabel = `Proposed placement: ${placement.jobId} ${placement.jobName}, ${timeRange}, cost ${costLabel}, ${formatKwh(
                  placement.totalEnergyKwh
                )} kilowatt-hours, ${statusSummary}`;

                return (
                  <div
                    key={`prop-job-${placement.jobId}`}
                    role="gridcell"
                    style={{
                      gridColumn: `${start + 2} / span ${span}`,
                      gridRow: '1',
                    }}
                    className="z-10 m-1 flex min-w-0"
                  >
                    <button
                      type="button"
                      aria-label={ariaLabel}
                      aria-pressed={isSelected}
                      onClick={() =>
                        onSelectJob(isSelected ? null : placement.jobId)
                      }
                      title={`Proposed ${placement.jobId} (${placement.jobName}) · ${timeRange} · ${costLabel}${
                        isMoved ? ` · Shifted ${shiftText}` : ''
                      }`}
                      className={`flex w-full min-w-0 flex-col justify-between overflow-hidden rounded-md ${
                        span === 1 ? 'px-1 py-1' : 'px-2 py-1.5'
                      } text-left transition ${blockSurface} ${
                        isSelected
                          ? 'ring-2 ring-sky-700 ring-offset-1 shadow-md'
                          : 'hover:shadow-sm'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={`truncate font-bold ${
                            span === 1 ? 'text-[10px]' : 'text-[11px]'
                          }`}
                        >
                          {placement.jobId}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {isMoved && span >= 2 && (
                            <span className="rounded bg-emerald-700 px-1 py-0.2 text-[9px] font-bold text-white tabular-nums">
                              {shiftText}
                            </span>
                          )}
                          {placement.locked && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1 py-0.2 text-[9px] font-bold text-white">
                              <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                              <span className={span >= 2 ? 'inline' : 'sr-only'}>
                                Locked
                              </span>
                            </span>
                          )}
                          {placement.started && !placement.locked && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-indigo-700 px-1 py-0.2 text-[9px] font-bold text-white">
                              <Play className="h-2.5 w-2.5" aria-hidden="true" />
                              <span className={span >= 2 ? 'inline' : 'sr-only'}>
                                Started
                              </span>
                            </span>
                          )}
                          {!isMoved && !isFixed && span >= 2 && (
                            <span className="rounded border border-sky-300 bg-sky-100 px-1 py-0.2 text-[9px] font-bold text-sky-950">
                              KEPT
                            </span>
                          )}
                        </div>
                      </div>

                      <span className="truncate text-[10px] font-medium text-slate-800">
                        {placement.jobName}
                      </span>

                      <div className="flex items-center justify-between gap-1 text-[10px] font-semibold text-slate-900 tabular-nums">
                        <span className="truncate">{costLabel}</span>
                        {span === 1 && isMoved ? (
                          <span className="rounded bg-emerald-700 px-1 py-0.2 text-[8px] font-bold text-white">
                            {shiftText}
                          </span>
                        ) : (
                          span >= 2 && (
                            <span>{formatKwh(placement.totalEnergyKwh)} kWh</span>
                          )
                        )}
                      </div>
                    </button>
                  </div>
                );
              })
            ) : (
              <div
                role="gridcell"
                style={{
                  gridColumn: `2 / span ${horizon}`,
                  gridRow: '1',
                }}
                className="z-10 m-1.5 flex items-center rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-950"
              >
                <span className="sticky left-[140px] inline-flex items-center gap-2 sm:left-[184px]">
                  <AlertTriangle
                    className="h-4 w-4 shrink-0 text-rose-700"
                    aria-hidden="true"
                  />
                  <span>
                    No valid schedule exists under current constraints. Review the{' '}
                    <strong>Infeasibility Diagnostics</strong> below to resolve
                    conflicts.
                  </span>
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Selected Job Quick Comparison Strip */}
      {selectedJob && (
        <div
          role="region"
          aria-label={`Selected job ${selectedJob.id} baseline vs proposed summary`}
          className="flex flex-col gap-2 border-t border-slate-200 bg-sky-50/70 px-4 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-950">
              Selected: {selectedJob.id} — {selectedJob.name}
            </span>
            <span className="text-slate-700 tabular-nums">
              Window:{' '}
              {scheduler.formatSlotRange(
                selectedJob.earliestStart,
                selectedJob.dueTime,
                machine
              )}{' '}
              · {selectedJob.duration} slot(s) ·{' '}
              {formatKwh(selectedJob.energyPerSlot * selectedJob.duration)} kWh
            </span>
            {selectedBaseline && (
              <span className="text-slate-800 tabular-nums">
                Baseline (EDD):{' '}
                <strong>
                  {scheduler.formatSlotRange(
                    selectedBaseline.startSlot,
                    selectedBaseline.endSlot,
                    machine
                  )}
                </strong>{' '}
                ({formatCurrency(selectedBaseline.totalCost, currency)})
              </span>
            )}
            {selectedProposed && (
              <span className="inline-flex items-center gap-1 text-emerald-900 tabular-nums">
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
                Proposed:{' '}
                <strong>
                  {scheduler.formatSlotRange(
                    selectedProposed.startSlot,
                    selectedProposed.endSlot,
                    machine
                  )}
                </strong>{' '}
                ({formatCurrency(selectedProposed.totalCost, currency)})
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onSelectJob(null)}
            className="inline-flex items-center gap-1 self-start rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 sm:self-auto"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            Clear selection
          </button>
        </div>
      )}
    </section>
  );
}
