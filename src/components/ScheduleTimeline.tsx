'use client';

import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Lock,
  Play,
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
} from '@/types/energyshift';
import {
  formatCurrency,
  formatKwh,
  formatShiftBadge,
  formatSlotShortLabel,
  getTierStyles,
} from './uiHelpers';

export interface ScheduleTimelineProps {
  scenario: ScenarioData;
  result: OptimizationResult;
  scheduler: SchedulerModuleContract;
  selectedJobId: string | null;
  onSelectJob: (jobId: string | null) => void;
}

const JOB_BLOCK_THEMES = [
  'bg-slate-50 border-slate-300 text-slate-900',
  'bg-sky-50 border-sky-300 text-sky-950',
  'bg-indigo-50 border-indigo-300 text-indigo-950',
  'bg-teal-50 border-teal-300 text-teal-950',
  'bg-cyan-50 border-cyan-300 text-cyan-950',
  'bg-violet-50 border-violet-300 text-violet-950',
];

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

  const jobThemeIndex = useMemo(() => {
    const map = new Map<string, number>();
    jobs.forEach((job, idx) => {
      map.set(job.id, idx % JOB_BLOCK_THEMES.length);
    });
    return map;
  }, [jobs]);

  const slots = useMemo(
    () => Array.from({ length: horizon }, (_, idx) => idx),
    [horizon]
  );

  const gridTemplateColumns = `180px repeat(${horizon}, minmax(44px, 1fr))`;

  const selectedJob = selectedJobId
    ? jobs.find((j) => j.id === selectedJobId) ?? null
    : null;
  const selectedBaseline = selectedJobId
    ? baselineByJob.get(selectedJobId) ?? null
    : null;
  const selectedProposed = selectedJobId
    ? proposedByJob.get(selectedJobId) ?? null
    : null;

  const proposedTrackTitle =
    result.optimalityStatus === 'proven_optimal'
      ? 'Proposed Optimal'
      : result.optimalityStatus === 'heuristic_recommendation'
        ? 'Proposed Heuristic'
        : 'Proposed Schedule';

  const minTimelineWidthPx = 180 + horizon * 44;

  return (
    <section
      aria-label="Hourly tariff and schedule timeline"
      className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      {/* Card Header + Legend */}
      <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Schedule &amp; Tariff Horizon Timeline ({horizon} slots ·{' '}
            {machine.slotMinutes}m/slot)
          </h2>
          <p className="text-xs text-slate-500">
            Click any job block to inspect baseline vs. proposed placement and
            cost drivers.
          </p>
        </div>

        {/* Compact Legend */}
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-600">
          <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-800">
            <span className="h-2 w-2 rounded-full bg-emerald-500" /> Off-Peak
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-2 py-0.5 text-sky-800">
            <span className="h-2 w-2 rounded-full bg-sky-500" /> Mid-Peak
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-900">
            <span className="h-2 w-2 rounded-full bg-amber-500" /> Shoulder
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-rose-800">
            <span className="h-2 w-2 rounded-full bg-rose-500" /> Peak
          </span>
          <span
            className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 text-slate-700"
            style={{
              backgroundImage:
                'repeating-linear-gradient(135deg, #f1f5f9, #f1f5f9 4px, #cbd5e1 4px, #cbd5e1 8px)',
            }}
          >
            Closed
          </span>
          <span
            className="inline-flex items-center gap-1 rounded border border-rose-300 px-2 py-0.5 text-rose-900"
            style={{
              backgroundImage:
                'repeating-linear-gradient(135deg, #fff1f2, #fff1f2 4px, #fecdd3 4px, #fecdd3 8px)',
            }}
          >
            Downtime
          </span>
        </div>
      </div>

      {/* Horizontal Scroll Container */}
      <div className="w-full overflow-x-auto" style={{ contain: 'layout' }}>
        <div
          className="w-full divide-y divide-slate-200"
          style={{ minWidth: `${minTimelineWidthPx}px` }}
        >
          {/* ROW 1: Energy Tariff Strip */}
          <div className="grid items-stretch" style={{ gridTemplateColumns }}>
            <div className="sticky left-0 z-20 flex flex-col justify-center border-r border-slate-200 bg-slate-50 px-3 py-2.5">
              <span className="text-xs font-semibold text-slate-800">
                Energy Tariff
              </span>
              <span className="text-[11px] text-slate-500 tabular-nums">
                Slot · {currency}/kWh
              </span>
            </div>

            {slots.map((slot) => {
              const tariff = tariffBySlot.get(slot);
              const tier = tariff?.tier ?? 'custom';
              const styles = getTierStyles(tier);
              const price = tariff ? tariff.pricePerKwh : 0;
              const clock = formatSlotShortLabel(slot, machine);
              return (
                <div
                  key={`tariff-${slot}`}
                  title={`Slot ${slot} (${scheduler.formatSlotTime(slot, machine)}) · ${
                    tariff?.periodLabel ?? 'Unset'
                  } · ${currency}${price.toFixed(3)}/kWh`}
                  className={`flex flex-col items-center justify-center border-r px-1 py-2 text-center tabular-nums ${styles.cellBg} ${styles.cellBorder} ${styles.cellText}`}
                >
                  <span className="text-[10px] font-semibold opacity-80">
                    {clock}
                  </span>
                  <span className="mt-0.5 text-[11px] font-bold">
                    {currency}
                    {price.toFixed(2)}
                  </span>
                </div>
              );
            })}
          </div>

          {/* ROW 2: Machine Availability Track */}
          <div className="grid items-stretch" style={{ gridTemplateColumns }}>
            <div
              style={{ gridColumn: '1', gridRow: '1' }}
              className="sticky left-0 z-20 flex flex-col justify-center border-r border-slate-200 bg-slate-50 px-3 py-2.5"
            >
              <span className="text-xs font-semibold text-slate-800">
                Machine Availability
              </span>
              <span className="text-[11px] text-slate-500">
                Windows &amp; Downtime
              </span>
            </div>

            {slots.map((slot) => {
              const dt = downtimeBySlot.get(slot);
              const isAvailable = availableMask[slot] ?? false;

              if (dt) {
                return (
                  <div
                    key={`avail-${slot}`}
                    style={{
                      gridColumn: `${slot + 2} / span 1`,
                      gridRow: '1',
                      backgroundImage:
                        'repeating-linear-gradient(135deg, #fff1f2, #fff1f2 5px, #fecdd3 5px, #fecdd3 10px)',
                    }}
                    title={`Planned Downtime: ${dt.reason} (${scheduler.formatSlotRange(
                      dt.startSlot,
                      dt.endSlot,
                      machine
                    )})`}
                    className="flex min-h-[42px] items-center justify-center border-r border-rose-200 px-0.5 text-[10px] font-semibold text-rose-800"
                  >
                    {slot === Math.max(0, dt.startSlot) ? 'DOWN' : ''}
                  </div>
                );
              }

              if (!isAvailable) {
                return (
                  <div
                    key={`avail-${slot}`}
                    style={{
                      gridColumn: `${slot + 2} / span 1`,
                      gridRow: '1',
                      backgroundImage:
                        'repeating-linear-gradient(135deg, #f8fafc, #f8fafc 5px, #e2e8f0 5px, #e2e8f0 10px)',
                    }}
                    title={`Closed Window (${scheduler.formatSlotTime(
                      slot,
                      machine
                    )})`}
                    className="flex min-h-[42px] items-center justify-center border-r border-slate-200 text-[10px] font-medium text-slate-500"
                  >
                    <span className="sr-only">Closed</span>
                  </div>
                );
              }

              return (
                <div
                  key={`avail-${slot}`}
                  style={{
                    gridColumn: `${slot + 2} / span 1`,
                    gridRow: '1',
                  }}
                  title={`Open Operating Slot (${scheduler.formatSlotTime(
                    slot,
                    machine
                  )})`}
                  className="flex min-h-[42px] items-center justify-center border-r border-slate-100 bg-white"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400/70" />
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
                  style={{
                    gridColumn: `${clampedStart + 2} / span ${span}`,
                    gridRow: '1',
                  }}
                  title={`Planned Downtime: ${dt.reason} (${scheduler.formatSlotRange(
                    dt.startSlot,
                    dt.endSlot,
                    machine
                  )})`}
                  className="pointer-events-none z-10 m-1 flex min-w-0 items-center justify-center overflow-hidden rounded border border-rose-300/90 bg-rose-100/90 px-1.5 text-[10px] font-semibold text-rose-900 shadow-2xs"
                >
                  <span className="truncate">{dt.reason}</span>
                </div>
              );
            })}
          </div>

          {/* ROW 3: Baseline Dispatch Track */}
          <div className="grid items-stretch" style={{ gridTemplateColumns }}>
            <div
              style={{ gridColumn: '1', gridRow: '1' }}
              className="sticky left-0 z-20 flex flex-col justify-center border-r border-slate-200 bg-slate-50 px-3 py-3"
            >
              <span className="text-xs font-semibold text-slate-800">
                Baseline Dispatch
              </span>
              <span className="truncate text-[11px] text-slate-500">
                {result.baseline
                  ? `${formatCurrency(
                      result.baseline.metrics.totalCost,
                      currency
                    )} · EDD`
                  : 'No valid baseline'}
              </span>
            </div>

            {/* Background Grid Cells */}
            {slots.map((slot) => {
              const isOpen = (availableMask[slot] ?? false) && !downtimeBySlot.has(slot);
              return (
                <div
                  key={`base-bg-${slot}`}
                  style={{
                    gridColumn: `${slot + 2} / span 1`,
                    gridRow: '1',
                  }}
                  className={`min-h-[64px] border-r border-slate-100 ${
                    isOpen ? 'bg-white' : 'bg-slate-100/70'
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
                const theme =
                  JOB_BLOCK_THEMES[jobThemeIndex.get(placement.jobId) ?? 0];

                return (
                  <button
                    key={`base-job-${placement.jobId}`}
                    type="button"
                    onClick={() =>
                      onSelectJob(isSelected ? null : placement.jobId)
                    }
                    style={{
                      gridColumn: `${start + 2} / span ${span}`,
                      gridRow: '1',
                    }}
                    title={`Baseline ${placement.jobId} (${placement.jobName}) · ${scheduler.formatSlotRange(
                      placement.startSlot,
                      placement.endSlot,
                      machine
                    )} · ${formatCurrency(placement.totalCost, currency)}`}
                    className={`z-10 m-1 flex min-w-0 flex-col justify-between overflow-hidden rounded-md border px-2 py-1.5 text-left transition ${theme} ${
                      isSelected
                        ? 'ring-2 ring-sky-600 ring-offset-1 shadow-sm'
                        : 'hover:border-slate-400 hover:shadow-xs'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[11px] font-bold">
                        {placement.jobId}
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        {placement.locked && (
                          <Lock
                            className="h-3 w-3 text-slate-600"
                            aria-label="Locked"
                          />
                        )}
                        {placement.started && (
                          <Play
                            className="h-3 w-3 text-slate-700"
                            aria-label="Started"
                          />
                        )}
                      </div>
                    </div>
                    <span className="truncate text-[10px] opacity-85">
                      {placement.jobName}
                    </span>
                    <div className="flex items-center justify-between gap-1 text-[10px] font-semibold tabular-nums">
                      <span>{formatCurrency(placement.totalCost, currency)}</span>
                      {!placement.onTime && (
                        <span className="rounded bg-rose-100 px-1 text-[9px] text-rose-800">
                          Late
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            ) : (
              <div
                style={{
                  gridColumn: `2 / span ${horizon}`,
                  gridRow: '1',
                }}
                className="z-10 m-1.5 flex items-center rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-600"
              >
                <span className="sticky left-[176px]">
                  No feasible baseline dispatch for current inputs.
                </span>
              </div>
            )}
          </div>

          {/* ROW 4: Proposed Optimal / Heuristic Schedule Track */}
          <div className="grid items-stretch" style={{ gridTemplateColumns }}>
            <div
              style={{ gridColumn: '1', gridRow: '1' }}
              className="sticky left-0 z-20 flex flex-col justify-center border-r border-slate-200 bg-slate-50 px-3 py-3"
            >
              <span className="text-xs font-semibold text-slate-900">
                {proposedTrackTitle}
              </span>
              <span
                className={`truncate text-[11px] font-medium tabular-nums ${
                  result.feasible ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {result.feasible && result.proposed
                  ? `${formatCurrency(
                      result.proposed.metrics.totalCost,
                      currency
                    )} · Proposed`
                  : 'Infeasible — see diagnostics'}
              </span>
            </div>

            {/* Background Grid Cells */}
            {slots.map((slot) => {
              const isOpen = (availableMask[slot] ?? false) && !downtimeBySlot.has(slot);
              return (
                <div
                  key={`prop-bg-${slot}`}
                  style={{
                    gridColumn: `${slot + 2} / span 1`,
                    gridRow: '1',
                  }}
                  className={`min-h-[68px] border-r border-slate-100 ${
                    isOpen ? 'bg-white' : 'bg-slate-100/70'
                  }`}
                />
              );
            })}

            {result.feasible && result.proposed ? (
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

                const blockSurface = isFixed
                  ? 'bg-slate-100 border-slate-400 text-slate-900'
                  : isMoved
                    ? 'bg-emerald-50/90 border-emerald-500 text-emerald-950'
                    : 'bg-sky-50/70 border-sky-300 text-slate-900';

                return (
                  <button
                    key={`prop-job-${placement.jobId}`}
                    type="button"
                    onClick={() =>
                      onSelectJob(isSelected ? null : placement.jobId)
                    }
                    style={{
                      gridColumn: `${start + 2} / span ${span}`,
                      gridRow: '1',
                    }}
                    title={`Proposed ${placement.jobId} (${placement.jobName}) · ${scheduler.formatSlotRange(
                      placement.startSlot,
                      placement.endSlot,
                      machine
                    )} · ${formatCurrency(placement.totalCost, currency)}${
                      isMoved
                        ? ` · Shifted ${formatShiftBadge(slotShift, machine)}`
                        : ''
                    }`}
                    className={`z-10 m-1 flex min-w-0 flex-col justify-between overflow-hidden rounded-md border-2 px-2 py-1.5 text-left transition ${blockSurface} ${
                      isSelected
                        ? 'ring-2 ring-sky-600 ring-offset-1 shadow-md'
                        : 'hover:shadow-sm'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[11px] font-bold">
                        {placement.jobId}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {isMoved && (
                          <span className="rounded bg-emerald-600 px-1 py-0.2 text-[9px] font-bold text-white tabular-nums">
                            {formatShiftBadge(slotShift, machine)}
                          </span>
                        )}
                        {placement.locked && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-slate-700 px-1 py-0.2 text-[9px] font-semibold text-white">
                            <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                            <span className="hidden sm:inline">Locked</span>
                          </span>
                        )}
                        {placement.started && !placement.locked && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-indigo-700 px-1 py-0.2 text-[9px] font-semibold text-white">
                            <Play className="h-2.5 w-2.5" aria-hidden="true" />
                            <span className="hidden sm:inline">Started</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <span className="truncate text-[10px] opacity-85">
                      {placement.jobName}
                    </span>

                    <div className="flex items-center justify-between gap-1 text-[10px] font-semibold tabular-nums">
                      <span>{formatCurrency(placement.totalCost, currency)}</span>
                      <span className="opacity-70">
                        {formatKwh(placement.totalEnergyKwh)}kWh
                      </span>
                    </div>
                  </button>
                );
              })
            ) : (
              <div
                style={{
                  gridColumn: `2 / span ${horizon}`,
                  gridRow: '1',
                }}
                className="z-10 m-1.5 flex items-center rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-900"
              >
                <span className="sticky left-[176px] inline-flex items-center gap-2">
                  <AlertTriangle
                    className="h-4 w-4 shrink-0 text-rose-600"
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
        <div className="flex flex-col gap-2 border-t border-slate-200 bg-sky-50/50 px-4 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
              Selected: {selectedJob.id} — {selectedJob.name}
            </span>
            <span className="text-slate-600 tabular-nums">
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
              <span className="text-slate-700 tabular-nums">
                Baseline:{' '}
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
              <span className="inline-flex items-center gap-1 text-emerald-800 tabular-nums">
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
            className="inline-flex items-center gap-1 self-start rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 sm:self-auto"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            Clear selection
          </button>
        </div>
      )}
    </section>
  );
}
