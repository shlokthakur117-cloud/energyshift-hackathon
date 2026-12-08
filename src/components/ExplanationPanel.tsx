'use client';

import React, { useMemo, useState } from 'react';
import { ArrowRight, Filter, Info } from 'lucide-react';
import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  MachineConfig,
  MoveCategory,
  OptimalityStatus,
  OptimizationResult,
} from '@/types/energyshift';
import {
  formatCurrency,
  formatShiftBadge,
  formatSignedCurrency,
  getMoveCategoryMeta,
  getOptimalityMeta,
} from './uiHelpers';

export interface ExplanationPanelProps {
  explanations: NonNullable<OptimizationResult['explanations']>;
  machine: MachineConfig;
  scheduler: SchedulerModuleContract;
  optimalityStatus: OptimalityStatus;
  selectedJobId: string | null;
  onSelectJob: (jobId: string | null) => void;
}

const ALL_CATEGORIES: MoveCategory[] = [
  'peak_avoidance',
  'cost_reduction',
  'displacement_tradeoff',
  'fixed_locked_or_started',
  'unchanged_optimal',
];

export function ExplanationPanel({
  explanations,
  machine,
  scheduler,
  optimalityStatus,
  selectedJobId,
  onSelectJob,
}: ExplanationPanelProps) {
  const [categoryFilter, setCategoryFilter] = useState<'all' | MoveCategory>(
    'all'
  );
  const currency = machine.currencySymbol || '$';
  const optimalityMeta = getOptimalityMeta(optimalityStatus);

  const counts = useMemo(() => {
    const map = new Map<MoveCategory, number>();
    for (const cat of ALL_CATEGORIES) map.set(cat, 0);
    for (const move of explanations.jobMoves) {
      map.set(move.category, (map.get(move.category) ?? 0) + 1);
    }
    return map;
  }, [explanations.jobMoves]);

  const visibleMoves = useMemo(() => {
    if (categoryFilter === 'all') return explanations.jobMoves;
    return explanations.jobMoves.filter((m) => m.category === categoryFilter);
  }, [explanations.jobMoves, categoryFilter]);

  return (
    <section
      aria-label="Deterministic schedule explanations"
      className="rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      {/* Header */}
      <div className="flex flex-col gap-2 border-b border-slate-200 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Deterministic Schedule Explanations
            </h2>
            <span
              className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-semibold ${optimalityMeta.badgeClass}`}
            >
              {optimalityMeta.shortLabel}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-600">
            Exact slot transitions and tariff cost deltas computed directly from
            solver placements.
          </p>
        </div>

        {selectedJobId && (
          <button
            type="button"
            onClick={() => onSelectJob(null)}
            className="self-start rounded border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 sm:self-auto"
          >
            Show all ({explanations.jobMoves.length})
          </button>
        )}
      </div>

      {/* Executive Summary Bullets */}
      {explanations.summaryBullets.length > 0 && (
        <div className="border-b border-slate-200 bg-slate-50/70 px-4 py-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
            <Info className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
            Executive Summary
          </div>
          <ul className="mt-2 grid grid-cols-1 gap-1.5 text-xs text-slate-700 md:grid-cols-2">
            {explanations.summaryBullets.map((bullet, idx) => (
              <li key={`summary-${idx}`} className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                <span className="leading-relaxed">{bullet}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Filter Bar */}
      <div
        role="group"
        aria-label="Filter job explanations by move category"
        className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 px-4 py-2.5"
      >
        <span className="mr-1 inline-flex items-center gap-1 text-xs font-medium text-slate-700">
          <Filter className="h-3.5 w-3.5" aria-hidden="true" />
          Filter:
        </span>
        <button
          type="button"
          onClick={() => setCategoryFilter('all')}
          aria-pressed={categoryFilter === 'all'}
          className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
            categoryFilter === 'all'
              ? 'border-slate-900 bg-slate-900 text-white'
              : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
          }`}
        >
          All ({explanations.jobMoves.length})
        </button>

        {ALL_CATEGORIES.map((cat) => {
          const count = counts.get(cat) ?? 0;
          if (count === 0) return null;
          const meta = getMoveCategoryMeta(cat, optimalityStatus);
          const active = categoryFilter === cat;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              aria-pressed={active}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                active
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              {meta.label} ({count})
            </button>
          );
        })}
      </div>

      {/* Per-Job Move Cards */}
      <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
        {visibleMoves.map((move) => {
          const catMeta = getMoveCategoryMeta(move.category, optimalityStatus);
          const isSelected = selectedJobId === move.jobId;
          const costDiff =
            move.baselineCost !== null
              ? move.proposedCost - move.baselineCost
              : move.costDelta;

          const proposedRange = scheduler.formatSlotRange(
            move.proposedStartSlot,
            move.proposedEndSlot,
            machine
          );
          const cardAriaLabel = `Inspect ${move.jobId} ${move.jobName}, ${catMeta.label}, proposed ${proposedRange}, cost ${formatCurrency(
            move.proposedCost,
            currency
          )}, delta ${formatSignedCurrency(costDiff, currency)}`;

          return (
            <article
              key={move.jobId}
              onClick={() => onSelectJob(isSelected ? null : move.jobId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectJob(isSelected ? null : move.jobId);
                }
              }}
              tabIndex={0}
              role="button"
              aria-pressed={isSelected}
              aria-label={cardAriaLabel}
              className={`flex cursor-pointer flex-col justify-between rounded-lg border p-3.5 text-left transition focus-visible:ring-2 focus-visible:ring-sky-600 ${
                isSelected
                  ? 'border-sky-600 bg-sky-50/50 ring-2 ring-sky-600/30'
                  : 'border-slate-200 bg-white hover:border-slate-400 hover:bg-slate-50/60'
              }`}
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white">
                      {move.jobId}
                    </span>
                    <span className="text-xs font-semibold text-slate-900">
                      {move.jobName}
                    </span>
                  </div>
                  <span
                    className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${catMeta.badgeClass}`}
                  >
                    {catMeta.label}
                  </span>
                </div>

                <p className="mt-2 text-xs font-semibold text-slate-800">
                  {move.headline}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  {move.detail}
                </p>
              </div>

              <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-2.5 text-xs tabular-nums">
                {/* Slot Range Comparison */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-slate-800">
                  <span className="text-slate-600">Schedule:</span>
                  <div className="flex items-center gap-1.5 font-medium">
                    {move.baselineStartSlot !== null &&
                    move.baselineEndSlot !== null ? (
                      <>
                        <span className="text-slate-700">
                          {scheduler.formatSlotRange(
                            move.baselineStartSlot,
                            move.baselineEndSlot,
                            machine
                          )}
                        </span>
                        <ArrowRight
                          className="h-3 w-3 text-slate-500"
                          aria-hidden="true"
                        />
                      </>
                    ) : null}
                    <span className="font-semibold text-slate-950">
                      {proposedRange}
                    </span>
                    {move.slotShift !== 0 && (
                      <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-950">
                        {formatShiftBadge(move.slotShift, machine)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Cost Delta Comparison */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-600">Cost impact:</span>
                  <div className="flex items-center gap-1.5 font-medium">
                    {move.baselineCost !== null && (
                      <>
                        <span className="text-slate-700">
                          {formatCurrency(move.baselineCost, currency)}
                        </span>
                        <ArrowRight
                          className="h-3 w-3 text-slate-500"
                          aria-hidden="true"
                        />
                      </>
                    )}
                    <span className="font-semibold text-slate-950">
                      {formatCurrency(move.proposedCost, currency)}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        costDiff < -0.005
                          ? 'bg-emerald-100 text-emerald-950'
                          : costDiff > 0.005
                            ? 'bg-amber-100 text-amber-950'
                            : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {formatSignedCurrency(costDiff, currency)}
                    </span>
                  </div>
                </div>
              </div>
            </article>
          );
        })}

        {visibleMoves.length === 0 && (
          <div className="col-span-full py-6 text-center text-xs text-slate-600">
            No jobs match the selected explanation category.
          </div>
        )}
      </div>
    </section>
  );
}
