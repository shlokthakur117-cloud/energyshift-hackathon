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
  ShieldCheck,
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
  formatElapsedMs,
  formatIsoTimestamp,
  formatKwh,
  formatPercent,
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
  hasAppliedCopilotChanges?: boolean;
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

export function AcceptExportBar({
  scenario,
  result,
  data,
  activeAcceptedRecord,
  acceptedHistory,
  isModifiedSinceAcceptance,
  hasUnsavedChanges,
  hasAppliedCopilotChanges = false,
  lastCalculatedMeta,
  onRecalculate,
  onSaveLocally,
  onAcceptSchedule,
  onClearHistory,
}: AcceptExportBarProps) {
  const [isLogExpanded, setIsLogExpanded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const currency = scenario.machine.currencySymbol || '$';
  const isScheduleFeasible =
    result.feasible &&
    result.optimalityStatus !== 'infeasible' &&
    result.proposed !== null;
  const canAccept = isScheduleFeasible;
  const exportableAcceptedRecord =
    isScheduleFeasible && !isModifiedSinceAcceptance
      ? activeAcceptedRecord
      : null;

  const containerBorderClass = !isScheduleFeasible
    ? 'border-rose-300 bg-rose-50/30'
    : isModifiedSinceAcceptance
      ? 'border-amber-400 bg-amber-50/40'
      : activeAcceptedRecord
        ? 'border-emerald-400 bg-emerald-50/40'
        : 'border-slate-200 bg-white';

  const handleExportCsv = () => {
    const csv = data.exportScheduleCsv(scenario, result, exportableAcceptedRecord);
    triggerBrowserDownload(
      `energyshift-schedule-${scenario.id}.csv`,
      csv,
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    const json = data.exportScheduleJson(scenario, result, exportableAcceptedRecord);
    triggerBrowserDownload(
      `energyshift-schedule-${scenario.id}.json`,
      json,
      'application/json;charset=utf-8'
    );
  };

  return (
    <section
      aria-label="Schedule acceptance, export, and audit log"
      className={`rounded-xl border shadow-xs ${containerBorderClass}`}
    >
      {/* Primary Action Bar */}
      <div className="flex flex-col gap-4 p-4 lg:flex-row lg:items-center lg:justify-between">
        {/* Operational Acceptance Status Summary */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {!isScheduleFeasible ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400 bg-rose-100 px-2.5 py-0.5 text-xs font-bold text-rose-950">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                Infeasible — Resolve Conflicts Before Accepting
              </span>
            ) : isModifiedSinceAcceptance ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400 bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-950">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                Modified Since Acceptance — Re-Acceptance Required
              </span>
            ) : activeAcceptedRecord ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400 bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-950">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Accepted Schedule ({formatIsoTimestamp(activeAcceptedRecord.acceptedAt)})
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-900">
                Working Scenario — Pending Manual Acceptance
              </span>
            )}

            {scenario.isSampleData ? (
              <span className="rounded border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-950">
                SAMPLE DATA
              </span>
            ) : (
              <span className="rounded border border-sky-300 bg-sky-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-950">
                PLANT DATA
              </span>
            )}

            {hasAppliedCopilotChanges && !activeAcceptedRecord && (
              <span className="rounded border border-indigo-300 bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-950">
                Applied Copilot Edits (Unaccepted)
              </span>
            )}

            {hasUnsavedChanges && (
              <span className="rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-900">
                Unsaved local edits
              </span>
            )}
          </div>

          <div className="space-y-0.5 text-xs text-slate-700 tabular-nums">
            {lastCalculatedMeta ? (
              <div>
                Last calculated at{' '}
                <strong className="font-semibold text-slate-900">
                  {lastCalculatedMeta.timestamp}
                </strong>{' '}
                ({formatElapsedMs(lastCalculatedMeta.elapsedMs)})
                {lastCalculatedMeta.recalculatedFlash && (
                  <span className="ml-2 font-semibold text-emerald-800">
                    · Recalculated in {formatElapsedMs(lastCalculatedMeta.elapsedMs)}
                  </span>
                )}
              </div>
            ) : (
              <div>Deterministic solver state ready.</div>
            )}

            <div className="text-[11px] text-slate-600">
              Manual supervisor approval and CSV/JSON export only — EnergyShift does not auto-dispatch to any live MES, SCADA, or PLC.
            </div>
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
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600"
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
      <div className="border-t border-slate-200 bg-slate-50/80">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <button
            type="button"
            onClick={() => setIsLogExpanded((v) => !v)}
            aria-expanded={isLogExpanded}
            aria-controls="accepted-schedules-log"
            className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 hover:text-slate-950"
          >
            <History className="h-4 w-4 text-slate-700" aria-hidden="true" />
            <span>Accepted Schedules Log</span>
            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-900 tabular-nums">
              {acceptedHistory.length}
            </span>
            {isLogExpanded ? (
              <ChevronUp className="h-4 w-4 text-slate-600" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4 text-slate-600" aria-hidden="true" />
            )}
          </button>

          {isLogExpanded && acceptedHistory.length > 0 && (
            <div className="flex items-center gap-2">
              {!confirmClear ? (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="inline-flex items-center gap-1 rounded border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-50"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  Clear History
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-medium text-rose-900">
                    Delete all {acceptedHistory.length} records?
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClearHistory();
                      setConfirmClear(false);
                    }}
                    className="rounded bg-rose-700 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-800"
                  >
                    Confirm Clear
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {isLogExpanded && (
          <div id="accepted-schedules-log" className="border-t border-slate-200 bg-white">
            {acceptedHistory.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-600">
                No accepted schedules logged yet. Click{' '}
                <strong>Accept Schedule</strong> above to create a persistent
                audit entry.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-700">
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
                          <td className="px-4 py-2.5 text-slate-800">
                            {formatIsoTimestamp(record.acceptedAt)}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-slate-950">
                                {record.scenarioName}
                              </span>
                              {record.isSampleData && (
                                <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-950">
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
                          <td className="px-4 py-2.5 text-right text-slate-800">
                            {formatCurrency(record.baselineCost, currency)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold text-slate-950">
                            {formatCurrency(record.acceptedCost, currency)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold text-emerald-800">
                            {formatCurrency(record.costSavings, currency)} (
                            {formatPercent(record.costSavingsPct)})
                          </td>
                          <td className="px-4 py-2.5 text-right text-slate-800">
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
