'use client';

import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileJson,
  History,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import type { DataModuleContract } from '@/lib/contracts';
import type {
  AcceptedScheduleRecord,
  OptimizationResult,
  ScenarioData,
} from '@/types/energyshift';
import {
  formatCurrency,
  formatKwh,
  getOptimalityMeta,
  triggerBrowserDownload,
} from './uiHelpers';

export interface AcceptExportBarProps {
  scenario: ScenarioData;
  result: OptimizationResult;
  data: DataModuleContract;
  activeAcceptedRecord: AcceptedScheduleRecord | null;
  acceptedHistory: AcceptedScheduleRecord[];
  isModifiedSinceAcceptance: boolean;
  hasUnsavedChanges: boolean;
  lastCalculatedMeta: {
    timestamp: string;
    elapsedMs: number;
    recalculatedFlash: boolean;
  } | null;
  onRecalculate: () => void;
  onSaveLocally: () => void;
  onAcceptSchedule: () => void;
  onClearHistory: () => void;
}

function formatIsoTimestamp(iso: string): string {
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

export function AcceptExportBar({
  scenario,
  result,
  data,
  activeAcceptedRecord,
  acceptedHistory,
  isModifiedSinceAcceptance,
  hasUnsavedChanges,
  lastCalculatedMeta,
  onRecalculate,
  onSaveLocally,
  onAcceptSchedule,
  onClearHistory,
}: AcceptExportBarProps) {
  const [isLogExpanded, setIsLogExpanded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const currency = scenario.machine.currencySymbol || '$';
  const canAccept = result.feasible && result.proposed !== null;

  const handleExportCsv = () => {
    const csv = data.exportScheduleCsv(scenario, result, activeAcceptedRecord);
    triggerBrowserDownload(
      `energyshift-schedule-${scenario.id}.csv`,
      csv,
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    const json = data.exportScheduleJson(scenario, result, activeAcceptedRecord);
    triggerBrowserDownload(
      `energyshift-schedule-${scenario.id}.json`,
      json,
      'application/json;charset=utf-8'
    );
  };

  return (
    <section
      aria-label="Schedule acceptance, export, and audit log"
      className="rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      {/* Primary Action Bar */}
      <div className="flex flex-col gap-4 p-4 lg:flex-row lg:items-center lg:justify-between">
        {/* Status Summary */}
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            {!result.feasible ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-300 bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                Infeasible — resolve conflicts before accepting
              </span>
            ) : isModifiedSinceAcceptance ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                Modified since acceptance — recalculate &amp; re-accept
              </span>
            ) : activeAcceptedRecord ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                Accepted ({formatIsoTimestamp(activeAcceptedRecord.acceptedAt)})
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                Draft Schedule — Pending Acceptance
              </span>
            )}

            {hasUnsavedChanges && (
              <span className="rounded bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800">
                Unsaved local edits
              </span>
            )}
          </div>

          <div className="text-xs text-slate-500 tabular-nums">
            {lastCalculatedMeta ? (
              <span>
                Last calculated at{' '}
                <strong className="font-semibold text-slate-700">
                  {lastCalculatedMeta.timestamp}
                </strong>{' '}
                ({lastCalculatedMeta.elapsedMs.toFixed(2)} ms)
                {lastCalculatedMeta.recalculatedFlash && (
                  <span className="ml-2 font-semibold text-emerald-700">
                    · Recalculated in {lastCalculatedMeta.elapsedMs.toFixed(2)} ms
                  </span>
                )}
              </span>
            ) : (
              <span>Calculating schedule...</span>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRecalculate}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Recalculate
          </button>

          <button
            type="button"
            onClick={onSaveLocally}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            Save Locally
          </button>

          <button
            type="button"
            onClick={onAcceptSchedule}
            disabled={!canAccept}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            {isModifiedSinceAcceptance ? 'Re-Accept Schedule' : 'Accept Schedule'}
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export CSV
          </button>

          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
          >
            <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
            Export JSON
          </button>
        </div>
      </div>

      {/* Collapsible Accepted Schedules Log */}
      <div className="border-t border-slate-200 bg-slate-50/70">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <button
            type="button"
            onClick={() => setIsLogExpanded((v) => !v)}
            aria-expanded={isLogExpanded}
            className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 hover:text-slate-950"
          >
            <History className="h-4 w-4 text-slate-600" aria-hidden="true" />
            <span>Accepted Schedules Log</span>
            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-800 tabular-nums">
              {acceptedHistory.length}
            </span>
            {isLogExpanded ? (
              <ChevronUp className="h-4 w-4 text-slate-500" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4 text-slate-500" aria-hidden="true" />
            )}
          </button>

          {isLogExpanded && acceptedHistory.length > 0 && (
            <div className="flex items-center gap-2">
              {!confirmClear ? (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  Clear History
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-medium text-rose-800">
                    Delete all {acceptedHistory.length} records?
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClearHistory();
                      setConfirmClear(false);
                    }}
                    className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                  >
                    Confirm Clear
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {isLogExpanded && (
          <div className="border-t border-slate-200 bg-white">
            {acceptedHistory.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-500">
                No accepted schedules logged yet. Click{' '}
                <strong>Accept Schedule</strong> above to create a persistent
                audit entry.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                      <th className="px-4 py-2">Accepted At</th>
                      <th className="px-4 py-2">Scenario</th>
                      <th className="px-4 py-2">Status</th>
                      <th className="px-4 py-2 text-right">Baseline</th>
                      <th className="px-4 py-2 text-right">Accepted</th>
                      <th className="px-4 py-2 text-right">Savings</th>
                      <th className="px-4 py-2 text-right">Energy / On-Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 tabular-nums">
                    {acceptedHistory.map((record) => {
                      const optMeta = getOptimalityMeta(record.optimalityStatus);
                      return (
                        <tr key={record.acceptanceId} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 text-slate-700">
                            {formatIsoTimestamp(record.acceptedAt)}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-slate-900">
                                {record.scenarioName}
                              </span>
                              {record.isSampleData && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                  SAMPLE
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`inline-flex rounded px-2 py-0.5 text-[10px] font-semibold ${optMeta.badgeClass}`}
                            >
                              {optMeta.badgeText}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right text-slate-700">
                            {formatCurrency(record.baselineCost, currency)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold text-slate-900">
                            {formatCurrency(record.acceptedCost, currency)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold text-emerald-700">
                            {formatCurrency(record.costSavings, currency)} (
                            {record.costSavingsPct.toFixed(1)}%)
                          </td>
                          <td className="px-4 py-2.5 text-right text-slate-700">
                            {formatKwh(record.totalEnergyKwh)} kWh ·{' '}
                            {record.onTimeJobs}/{record.totalJobs}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
