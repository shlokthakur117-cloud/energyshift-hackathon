'use client';

import React from 'react';
import {
  AlertOctagon,
  Award,
  CheckCircle2,
  Clock,
  DollarSign,
  ShieldAlert,
  TrendingDown,
  Zap,
} from 'lucide-react';
import type { OptimizationResult } from '@/types/energyshift';
import {
  formatCurrency,
  formatElapsedMs,
  formatKwh,
  formatPercent,
  getOptimalityMeta,
  normalizeZero,
} from './uiHelpers';

export interface MetricsCardsProps {
  result: OptimizationResult;
  currencySymbol: string;
  isSampleData: boolean;
  totalConfiguredJobs: number;
  totalConfiguredEnergyKwh: number;
}

export function MetricsCards({
  result,
  currencySymbol,
  isSampleData,
  totalConfiguredJobs,
  totalConfiguredEnergyKwh,
}: MetricsCardsProps) {
  const isScheduleFeasible =
    result.feasible &&
    result.optimalityStatus !== 'infeasible' &&
    result.proposed !== null;

  const baselineCost = result.baseline?.metrics.totalCost ?? null;
  const proposedCost =
    isScheduleFeasible && result.proposed
      ? result.proposed.metrics.totalCost
      : null;

  const calculatedSavings =
    isScheduleFeasible && baselineCost !== null && proposedCost !== null
      ? normalizeZero(baselineCost - proposedCost)
      : isScheduleFeasible && result.savings
        ? normalizeZero(result.savings.costDelta)
        : null;

  const calculatedSavingsPct =
    isScheduleFeasible &&
    baselineCost !== null &&
    baselineCost > 0 &&
    calculatedSavings !== null
      ? normalizeZero((calculatedSavings / baselineCost) * 100)
      : isScheduleFeasible && result.savings
        ? normalizeZero(result.savings.costSavingsPct)
        : null;

  const totalEnergyKwh =
    (isScheduleFeasible ? result.proposed?.metrics.totalEnergyKwh : null) ??
    result.baseline?.metrics.totalEnergyKwh ??
    totalConfiguredEnergyKwh;

  const peakAvoidedKwh = isScheduleFeasible
    ? (result.savings?.peakEnergyAvoidedKwh ?? 0)
    : 0;

  const onTimeJobs =
    (isScheduleFeasible ? result.proposed?.metrics.onTimeJobs : null) ?? 0;
  const totalJobs =
    (isScheduleFeasible ? result.proposed?.metrics.totalJobs : null) ??
    result.baseline?.metrics.totalJobs ??
    totalConfiguredJobs;

  const optimalityMeta = getOptimalityMeta(result.optimalityStatus);

  const OptimalityIcon =
    result.optimalityStatus === 'proven_optimal'
      ? Award
      : result.optimalityStatus === 'heuristic_recommendation'
        ? ShieldAlert
        : AlertOctagon;

  return (
    <section aria-label="Schedule key performance metrics" className="space-y-3">
      {/* Optimality / Solver Provenance Strip */}
      <div
        role="region"
        aria-label="Solver optimality and provenance status"
        className={`flex flex-col gap-2 rounded-lg border px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${optimalityMeta.panelClass}`}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold tracking-wide ${optimalityMeta.badgeClass}`}
          >
            <OptimalityIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {optimalityMeta.badgeText}
          </span>
          <span className="text-xs font-medium text-slate-800">
            Solver:{' '}
            <span className="font-semibold text-slate-950">
              {result.algorithmName}
            </span>
          </span>
          {result.optimalityStatus === 'heuristic_recommendation' && (
            <span className="text-xs font-medium text-amber-950">
              · Node/time budget reached before proving global optimality; lower-cost valid schedules may exist.
            </span>
          )}
          {result.optimalityStatus !== 'heuristic_recommendation' &&
            result.algorithmNotes && (
              <span className="hidden text-xs text-slate-700 lg:inline">
                · {result.algorithmNotes}
              </span>
            )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-700 tabular-nums">
          <span>
            Nodes:{' '}
            <strong className="font-semibold text-slate-950">
              {result.searchStats.nodesExplored.toLocaleString('en-US')}
            </strong>
            {!result.searchStats.exhaustive &&
              ` / ${result.searchStats.nodeBudget.toLocaleString('en-US')}`}
          </span>
          <span>
            Elapsed:{' '}
            <strong
              suppressHydrationWarning
              className="font-semibold text-slate-950"
            >
              {formatElapsedMs(result.searchStats.elapsedMs)}
            </strong>
          </span>
          {result.savings && isScheduleFeasible && (
            <span>
              Moved:{' '}
              <strong className="font-semibold text-slate-950">
                {result.savings.jobsMoved}
              </strong>{' '}
              · Fixed:{' '}
              <strong className="font-semibold text-slate-950">
                {result.savings.jobsLockedOrStarted}
              </strong>
            </span>
          )}
        </div>
      </div>

      {/* 6 Metric Cards for rapid supervisor inspection */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {/* Baseline Cost */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-700">
            <span>Baseline Cost</span>
            <Clock className="h-4 w-4 text-slate-600" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-950 tabular-nums">
            {baselineCost !== null
              ? formatCurrency(baselineCost, currencySymbol)
              : 'Unavailable'}
          </div>
          <p
            className="mt-1 truncate text-xs text-slate-600"
            title={result.baseline?.policyLabel}
          >
            {result.baseline
              ? result.baseline.policyLabel
              : 'Baseline dispatch infeasible'}
          </p>
        </div>

        {/* Proposed Cost */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-700">
            <span>Proposed Cost</span>
            <DollarSign
              className={`h-4 w-4 ${
                isScheduleFeasible ? 'text-sky-700' : 'text-rose-700'
              }`}
              aria-hidden="true"
            />
          </div>
          <div
            className={`mt-2 text-2xl font-semibold tracking-tight tabular-nums ${
              isScheduleFeasible ? 'text-slate-950' : 'text-rose-800'
            }`}
          >
            {proposedCost !== null
              ? formatCurrency(proposedCost, currencySymbol)
              : 'Infeasible'}
          </div>
          <p
            className="mt-1 truncate text-xs text-slate-600"
            title={result.proposed?.policyLabel}
          >
            {isScheduleFeasible && result.proposed
              ? result.proposed.policyLabel
              : 'No valid placement under constraints'}
          </p>
        </div>

        {/* Estimated Savings */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between gap-1 text-xs font-medium text-slate-700">
            <span>Estimated Savings</span>
            {isSampleData ? (
              <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-950">
                Sample Estimate
              </span>
            ) : (
              <TrendingDown
                className="h-4 w-4 text-emerald-700"
                aria-hidden="true"
              />
            )}
          </div>
          <div className="mt-2 flex items-baseline gap-2 tabular-nums">
            <span
              className={`text-2xl font-semibold tracking-tight ${
                !isScheduleFeasible || calculatedSavings === null
                  ? 'text-slate-700'
                  : calculatedSavings > 0
                    ? 'text-emerald-800'
                    : calculatedSavings < 0
                      ? 'text-rose-800'
                      : 'text-slate-950'
              }`}
            >
              {isScheduleFeasible && calculatedSavings !== null
                ? formatCurrency(calculatedSavings, currencySymbol)
                : '—'}
            </span>
            {isScheduleFeasible && calculatedSavingsPct !== null && (
              <span
                className={`text-sm font-semibold ${
                  calculatedSavingsPct > 0
                    ? 'text-emerald-800'
                    : calculatedSavingsPct < 0
                      ? 'text-rose-800'
                      : 'text-slate-700'
                }`}
              >
                ({formatPercent(calculatedSavingsPct)})
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {isScheduleFeasible && result.savings
              ? `${result.savings.jobsMoved} job${
                  result.savings.jobsMoved === 1 ? '' : 's'
                } shifted off high-cost slots`
              : 'No savings — schedule infeasible'}
          </p>
        </div>

        {/* Peak Energy Avoided */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-700">
            <span>Peak Energy Avoided</span>
            <TrendingDown
              className={`h-4 w-4 ${
                isScheduleFeasible ? 'text-emerald-700' : 'text-slate-600'
              }`}
              aria-hidden="true"
            />
          </div>
          <div
            className={`mt-2 text-2xl font-semibold tracking-tight tabular-nums ${
              isScheduleFeasible && peakAvoidedKwh > 0
                ? 'text-emerald-800'
                : 'text-slate-950'
            }`}
          >
            {isScheduleFeasible ? formatKwh(peakAvoidedKwh) : '—'}{' '}
            {isScheduleFeasible && (
              <span className="text-sm font-medium text-slate-700">kWh</span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {isScheduleFeasible
              ? peakAvoidedKwh > 0
                ? 'Moved out of top-tier peak hours vs. baseline'
                : 'No peak-hour energy reduction vs. baseline'
              : 'No feasible schedule to compare'}
          </p>
        </div>

        {/* Total Energy Use */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-700">
            <span>Total Energy Use</span>
            <Zap className="h-4 w-4 text-sky-700" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-950 tabular-nums">
            {formatKwh(totalEnergyKwh)}{' '}
            <span className="text-sm font-medium text-slate-700">kWh</span>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {isScheduleFeasible
              ? 'Load shifted across hours — total work unchanged'
              : 'Configured queue demand (unscheduled)'}
          </p>
        </div>

        {/* On-Time Jobs */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-700">
            <span>On-Time Jobs</span>
            <CheckCircle2
              className={`h-4 w-4 ${
                isScheduleFeasible && onTimeJobs === totalJobs
                  ? 'text-emerald-700'
                  : 'text-amber-700'
              }`}
              aria-hidden="true"
            />
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-950 tabular-nums">
            {isScheduleFeasible
              ? `${onTimeJobs} / ${totalJobs}`
              : `0 / ${totalJobs}`}{' '}
            <span className="text-sm font-medium text-slate-700">on-time</span>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {isScheduleFeasible
              ? onTimeJobs === totalJobs
                ? 'All deadlines and release times satisfied'
                : `${totalJobs - onTimeJobs} job(s) exceed deadline`
              : 'Resolve blocking constraints below'}
          </p>
        </div>
      </div>
    </section>
  );
}
