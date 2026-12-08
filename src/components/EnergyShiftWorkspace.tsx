'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  HelpCircle,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { DataModuleContract, SchedulerModuleContract } from '@/lib/contracts';
import type {
  AcceptedScheduleRecord,
  JobInput,
  MachineConfig,
  ScenarioData,
  TariffSlot,
} from '@/types/energyshift';
import { AcceptExportBar } from './AcceptExportBar';
import { CsvModal } from './CsvModal';
import { DraftJobModal } from './DraftJobModal';
import { ExplanationPanel } from './ExplanationPanel';
import { GuidedDemoBar } from './GuidedDemoBar';
import { InfeasibilityPanel } from './InfeasibilityPanel';
import { JobsEditor } from './JobsEditor';
import { MethodologyDrawer } from './MethodologyDrawer';
import { MetricsCards } from './MetricsCards';
import {
  ScenarioCopilot,
  type CopilotAppliedSummary,
} from './ScenarioCopilot';
import { ScheduleTimeline } from './ScheduleTimeline';
import { TariffAndMachineEditor } from './TariffAndMachineEditor';
import { formatCurrency } from './uiHelpers';

export interface EnergyShiftWorkspaceProps {
  scheduler: SchedulerModuleContract;
  data: DataModuleContract;
}

export function EnergyShiftWorkspace({
  scheduler,
  data,
}: EnergyShiftWorkspaceProps) {
  const [scenario, setScenario] = useState<ScenarioData>(() =>
    data.cloneScenario(data.getDefaultScenario())
  );
  const [persistedFingerprint, setPersistedFingerprint] = useState<string>(() =>
    data.computeInputFingerprint(data.getDefaultScenario())
  );
  const [acceptedHistory, setAcceptedHistory] = useState<
    AcceptedScheduleRecord[]
  >([]);
  const [activeAcceptedRecord, setActiveAcceptedRecord] =
    useState<AcceptedScheduleRecord | null>(null);

  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [recalcNonce, setRecalcNonce] = useState(0);
  const [hasHydrated, setHasHydrated] = useState(false);
  const [lastCalculatedMeta, setLastCalculatedMeta] = useState<{
    timestamp: string;
    elapsedMs: number;
    recalculatedFlash: boolean;
  } | null>(null);

  const [toast, setToast] = useState<{
    text: string;
    tone: 'emerald' | 'amber' | 'sky' | 'rose';
  } | null>(null);

  const [isCsvModalOpen, setIsCsvModalOpen] = useState(false);
  const [isDraftModalOpen, setIsDraftModalOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [copilotPrompt, setCopilotPrompt] = useState('');
  const [appliedCopilotSummary, setAppliedCopilotSummary] =
    useState<CopilotAppliedSummary | null>(null);

  const explicitRecalcRef = useRef(false);
  const copilotInputRef = useRef<HTMLTextAreaElement | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (
    text: string,
    tone: 'emerald' | 'amber' | 'sky' | 'rose' = 'sky'
  ) => {
    setToast({ text, tone });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 4500);
  };

  useEffect(() => {
    const persisted = data.loadPersistedScenario();
    const initial = persisted ?? data.cloneScenario(data.getDefaultScenario());
    const history = data.loadAcceptedHistory();
    const initialFp = data.computeInputFingerprint(initial);

    if (persisted) {
      setScenario(initial);
    }
    setPersistedFingerprint(initialFp);
    setAcceptedHistory(history);

    const matchingLatest =
      history.find((rec) => rec.scenarioId === initial.id) ?? null;
    if (matchingLatest) {
      setActiveAcceptedRecord(matchingLatest);
    }

    setHasHydrated(true);

    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [data]);

  const result = useMemo(() => {
    void recalcNonce;
    return scheduler.optimizeSchedule(scenario);
  }, [scheduler, scenario, recalcNonce]);

  useEffect(() => {
    if (!hasHydrated) return;
    const timestamp = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const isFlash = explicitRecalcRef.current;
    explicitRecalcRef.current = false;

    setLastCalculatedMeta({
      timestamp,
      elapsedMs: result.searchStats.elapsedMs,
      recalculatedFlash: isFlash,
    });

    if (isFlash) {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => {
        setLastCalculatedMeta((prev) =>
          prev ? { ...prev, recalculatedFlash: false } : prev
        );
      }, 4000);
    }
  }, [result, hasHydrated]);

  const currentFingerprint = useMemo(
    () => data.computeInputFingerprint(scenario),
    [data, scenario]
  );

  const isModifiedSinceAcceptance =
    activeAcceptedRecord !== null &&
    activeAcceptedRecord.inputFingerprint !== currentFingerprint;

  const hasUnsavedChanges =
    hasHydrated && currentFingerprint !== persistedFingerprint;

  const totalConfiguredEnergyKwh = useMemo(
    () =>
      scenario.jobs.reduce(
        (sum, j) => sum + Math.max(0, j.duration) * Math.max(0, j.energyPerSlot),
        0
      ),
    [scenario.jobs]
  );

  const updateScenario = (updater: (prev: ScenarioData) => ScenarioData) => {
    setAppliedCopilotSummary(null);
    setScenario((prev) => {
      const next = updater(prev);
      return {
        ...next,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  const handleSelectPreset = (scenarioId: string) => {
    const preset = data.SAMPLE_SCENARIOS.find((s) => s.id === scenarioId);
    if (!preset) return;
    const cloned = data.cloneScenario(preset);
    const fp = data.computeInputFingerprint(cloned);
    setScenario(cloned);
    setSelectedJobId(null);
    setAppliedCopilotSummary(null);
    const exactAccepted =
      acceptedHistory.find(
        (rec) => rec.scenarioId === cloned.id && rec.inputFingerprint === fp
      ) ?? null;
    setActiveAcceptedRecord(exactAccepted);
    showToast(`Loaded preset: ${cloned.name}`, 'sky');
  };

  const handleResetScenario = () => {
    const preset =
      data.SAMPLE_SCENARIOS.find((s) => s.id === scenario.id) ??
      data.getDefaultScenario();
    const cloned = data.cloneScenario(preset);
    const fp = data.computeInputFingerprint(cloned);
    data.clearPersistedScenario();
    setScenario(cloned);
    setPersistedFingerprint(fp);
    setSelectedJobId(null);
    setAppliedCopilotSummary(null);
    const exactAccepted =
      acceptedHistory.find(
        (rec) => rec.scenarioId === cloned.id && rec.inputFingerprint === fp
      ) ?? null;
    setActiveAcceptedRecord(exactAccepted);
    showToast(`Reset scenario to ${cloned.name}`, 'sky');
  };

  const handleRecalculate = () => {
    explicitRecalcRef.current = true;
    setRecalcNonce((n) => n + 1);
  };

  const handleSaveLocally = () => {
    data.savePersistedScenario(scenario);
    setPersistedFingerprint(currentFingerprint);
    showToast('Scenario saved locally in browser storage.', 'emerald');
  };

  const handleAcceptSchedule = () => {
    if (!result.feasible || !result.proposed) return;
    const baselineCost =
      result.baseline?.metrics.totalCost ?? result.proposed.metrics.totalCost;
    const acceptedCost = result.proposed.metrics.totalCost;
    const costSavings = Number((baselineCost - acceptedCost).toFixed(2));
    const costSavingsPct =
      baselineCost > 0
        ? Number((((baselineCost - acceptedCost) / baselineCost) * 100).toFixed(2))
        : 0;

    const record: AcceptedScheduleRecord = {
      acceptanceId: `acc-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 6)}`,
      acceptedAt: new Date().toISOString(),
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      isSampleData: scenario.isSampleData,
      optimalityStatus: result.optimalityStatus,
      baselineCost,
      acceptedCost,
      costSavings,
      costSavingsPct,
      totalEnergyKwh: result.proposed.metrics.totalEnergyKwh,
      onTimeJobs: result.proposed.metrics.onTimeJobs,
      totalJobs: result.proposed.metrics.totalJobs,
      placements: result.proposed.placements,
      summaryBullets: result.explanations?.summaryBullets ?? [],
      inputFingerprint: currentFingerprint,
    };

    const nextHistory = data.saveAcceptedRecord(record);
    data.savePersistedScenario(scenario);
    setPersistedFingerprint(currentFingerprint);
    setAcceptedHistory(nextHistory);
    setActiveAcceptedRecord(record);
    setAppliedCopilotSummary(null);
    showToast(
      `Schedule accepted & logged (${formatCurrency(
        acceptedCost,
        scenario.machine.currencySymbol
      )}).`,
      'emerald'
    );
  };

  const handleClearHistory = () => {
    data.clearAcceptedHistory();
    setAcceptedHistory([]);
    setActiveAcceptedRecord(null);
    showToast('Cleared accepted schedules log.', 'amber');
  };

  const handleUpdateJobs = (nextJobs: JobInput[]) => {
    updateScenario((prev) => ({ ...prev, jobs: nextJobs }));
  };

  const handleUpdateMachine = (nextMachine: MachineConfig) => {
    updateScenario((prev) => ({ ...prev, machine: nextMachine }));
  };

  const handleUpdateTariffs = (nextTariffs: TariffSlot[]) => {
    updateScenario((prev) => ({ ...prev, tariffs: nextTariffs }));
  };

  const handleApplyCsvJobs = (jobs: JobInput[], clearSampleFlag: boolean) => {
    updateScenario((prev) => ({
      ...prev,
      jobs,
      isSampleData: clearSampleFlag ? false : prev.isSampleData,
    }));
    setSelectedJobId(null);
    showToast(`Imported ${jobs.length} jobs from CSV.`, 'emerald');
  };

  const handleApplyCsvTariffs = (
    tariffs: TariffSlot[],
    clearSampleFlag: boolean
  ) => {
    updateScenario((prev) => ({
      ...prev,
      tariffs,
      isSampleData: clearSampleFlag ? false : prev.isSampleData,
    }));
    showToast(`Imported ${tariffs.length} tariff slots from CSV.`, 'emerald');
  };

  const handleConfirmDraftJob = (job: JobInput) => {
    updateScenario((prev) => ({
      ...prev,
      jobs: [...prev.jobs, job],
    }));
    setSelectedJobId(job.id);
    showToast(`Added drafted job ${job.id} (${job.name}).`, 'emerald');
  };

  const handleApplyCopilotProposal = (
    nextScenario: ScenarioData,
    appliedInfo: {
      summary: string;
      source: 'gemini' | 'deterministic-fallback';
      modelUsed?: string;
      changePreviews: string[];
    }
  ) => {
    const beforeResult = result;
    const afterResult = scheduler.optimizeSchedule(nextScenario);
    explicitRecalcRef.current = true;
    setScenario(nextScenario);
    setAppliedCopilotSummary({
      summary: appliedInfo.summary,
      source: appliedInfo.source,
      modelUsed: appliedInfo.modelUsed,
      changePreviews: appliedInfo.changePreviews,
      before: beforeResult,
      after: afterResult,
      isSampleData: nextScenario.isSampleData,
    });
    showToast(
      'Applied copilot edits and recalculated deterministically. Acceptance remains manual.',
      afterResult.feasible ? 'emerald' : 'amber'
    );
    return afterResult;
  };

  const handleFocusCopilot = (suggestedPrompt?: string) => {
    if (suggestedPrompt) {
      setCopilotPrompt(suggestedPrompt);
    }
    const el = copilotInputRef.current;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => el.focus(), 200);
    } else {
      document
        .getElementById('scenario-copilot-panel')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const isPresetKnown = data.SAMPLE_SCENARIOS.some((s) => s.id === scenario.id);

  return (
    <div className="min-h-screen overflow-x-clip bg-slate-100/80 text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-slate-900 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-white"
      >
        Skip to scheduler workspace
      </a>
      {/* Top Industrial Operations Bar */}
      <header className="z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs md:sticky md:top-0">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-3 px-4 py-3 sm:px-6 xl:flex-row xl:items-center xl:justify-between">
          {/* Brand & Status Badges */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-emerald-400 shadow-xs">
                <Zap className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-base font-bold tracking-tight text-slate-900">
                    EnergyShift
                  </h1>
                  {scenario.isSampleData ? (
                    <span className="rounded border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-900">
                      SAMPLE DATA
                    </span>
                  ) : (
                    <span className="rounded border border-sky-300 bg-sky-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-sky-900">
                      PLANT DATA
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600">
                  Bottleneck Machine Energy-Cost Scheduler · Supervisor Decision
                  Support (No Live MES/PLC Connection)
                </p>
              </div>
            </div>
          </div>

          {/* Top Controls */}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
              <label
                htmlFor="scenario-preset-select"
                className="shrink-0 text-xs font-medium text-slate-600"
              >
                Scenario:
              </label>
              <select
                id="scenario-preset-select"
                name="scenario-preset-select"
                value={scenario.id}
                onChange={(e) => handleSelectPreset(e.target.value)}
                className="min-w-0 flex-1 truncate rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-sky-600 sm:flex-initial"
              >
                {!isPresetKnown && (
                  <option value={scenario.id}>{scenario.name} (Custom)</option>
                )}
                {data.SAMPLE_SCENARIOS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={handleResetScenario}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset Scenario
            </button>

            <button
              type="button"
              onClick={handleRecalculate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Recalculate
            </button>

            <button
              type="button"
              onClick={() => setIsCsvModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-sky-700" aria-hidden="true" />
              Import CSV
            </button>

            <button
              type="button"
              onClick={() => setIsDraftModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Sparkles className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
              AI Draft Job (Optional)
            </button>

            <button
              type="button"
              onClick={() => setIsHelpOpen(true)}
              aria-label="Open Help and Methodology"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              Help / Methodology
            </button>
          </div>
        </div>

        {/* Disclaimer & Machine Context Strip */}
        <div className="border-t border-slate-200 bg-slate-50 px-4 py-2 sm:px-6">
          <div className="mx-auto flex max-w-[1440px] flex-col gap-1.5 text-xs sm:flex-row sm:items-center sm:justify-between">
            <p
              className={
                scenario.isSampleData
                  ? 'font-medium text-amber-900'
                  : 'text-slate-600'
              }
            >
              {scenario.isSampleData
                ? 'Sample tariffs, jobs, and calculated results shown for demonstration. Does not guarantee real-world savings; verify plant constraints before dispatch.'
                : 'Plant configuration active. Verify machine availability, changeover times, and utility tariffs before shop-floor dispatch.'}
            </p>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 tabular-nums">
              <span>
                Machine:{' '}
                <strong className="font-semibold text-slate-800">
                  {scenario.machine.machineName}
                </strong>{' '}
                ({scenario.machine.machineId})
              </span>
              {lastCalculatedMeta && (
                <span>
                  Calculated: <strong>{lastCalculatedMeta.timestamp}</strong>
                </span>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-[1440px] space-y-5 px-4 py-5 sm:px-6"
      >
        {/* Guided Judge Walkthrough */}
        <GuidedDemoBar
          currentScenarioId={scenario.id}
          onSelectDefaultScenario={() => handleSelectPreset('sample-press-shift')}
          onFocusCopilot={handleFocusCopilot}
          onSelectInfeasibleScenario={() =>
            handleSelectPreset('sample-infeasible-conflict')
          }
        />
        {/* Toast Confirmation */}
        {toast && (
          <div
            role="status"
            className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-xs font-medium shadow-xs ${
              toast.tone === 'emerald'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                : toast.tone === 'amber'
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : toast.tone === 'rose'
                    ? 'border-rose-300 bg-rose-50 text-rose-900'
                    : 'border-sky-300 bg-sky-50 text-sky-900'
            }`}
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{toast.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-[11px] font-semibold underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Modified Since Acceptance Banner */}
        {isModifiedSinceAcceptance && (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle
                className="h-4 w-4 shrink-0 text-amber-700"
                aria-hidden="true"
              />
              <span>
                Modified since acceptance — recalculate &amp; re-accept
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRecalculate}
                className="rounded-md border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-950 hover:bg-amber-100"
              >
                Recalculate
              </button>
              <button
                type="button"
                onClick={handleAcceptSchedule}
                disabled={!result.feasible || !result.proposed}
                className="rounded-md bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:bg-slate-200 disabled:text-slate-600"
              >
                Re-Accept Schedule
              </button>
            </div>
          </div>
        )}

        {/* 5-Step Operational Workflow Status Bar */}
        <section
          aria-label="Operational workflow status"
          className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs shadow-xs lg:flex-row lg:items-center lg:justify-between"
        >
          <ol className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-slate-700">
            <li className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5">
              1. Configure Jobs &amp; Tariffs
            </li>
            <li aria-hidden="true" className="text-slate-400">
              /
            </li>
            <li className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5">
              2. Compare Baseline vs. Proposed
            </li>
            <li aria-hidden="true" className="text-slate-400">
              /
            </li>
            <li className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5">
              3. Inspect Cost &amp; Tradeoffs
            </li>
            <li aria-hidden="true" className="text-slate-400">
              /
            </li>
            <li
              className={`rounded border px-2 py-0.5 ${
                appliedCopilotSummary
                  ? 'border-indigo-300 bg-indigo-50 font-semibold text-indigo-950'
                  : 'border-slate-200 bg-slate-50'
              }`}
            >
              4. Review Copilot Proposal
            </li>
            <li aria-hidden="true" className="text-slate-400">
              /
            </li>
            <li
              className={`rounded border px-2 py-0.5 ${
                activeAcceptedRecord && !isModifiedSinceAcceptance && result.feasible
                  ? 'border-emerald-300 bg-emerald-50 font-semibold text-emerald-950'
                  : 'border-slate-200 bg-slate-50'
              }`}
            >
              5. Manual Accept &amp; Export
            </li>
          </ol>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              State:
            </span>
            {!result.feasible ? (
              <span className="rounded border border-rose-300 bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-950">
                Infeasible — Blocked
              </span>
            ) : isModifiedSinceAcceptance ? (
              <span className="rounded border border-amber-400 bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-950">
                Modified Since Acceptance — Re-Accept Required
              </span>
            ) : activeAcceptedRecord ? (
              <span className="rounded border border-emerald-400 bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-950">
                Accepted Schedule (Verified Match)
              </span>
            ) : appliedCopilotSummary ? (
              <span className="rounded border border-indigo-400 bg-indigo-100 px-2 py-0.5 text-[11px] font-bold text-indigo-950">
                Applied Working Scenario (Not Accepted)
              </span>
            ) : (
              <span className="rounded border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-900">
                Working Draft (Pending Acceptance)
              </span>
            )}
          </div>
        </section>

        {/* Scenario Description Bar */}
        {scenario.description && (
          <div className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-700 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <span className="font-semibold text-slate-900">
                {scenario.name}:
              </span>{' '}
              {scenario.description}
            </div>
          </div>
        )}

        {/* 1. KPI Metrics & Solver Provenance */}
        <MetricsCards
          result={result}
          currencySymbol={scenario.machine.currencySymbol || '$'}
          isSampleData={scenario.isSampleData}
          totalConfiguredJobs={scenario.jobs.length}
          totalConfiguredEnergyKwh={totalConfiguredEnergyKwh}
        />

        {/* 2. Interactive Horizon Timeline */}
        <ScheduleTimeline
          scenario={scenario}
          result={result}
          scheduler={scheduler}
          selectedJobId={selectedJobId}
          onSelectJob={setSelectedJobId}
        />

        {/* 3. Conditional Infeasibility Diagnostics OR Deterministic Explanations */}
        {!result.feasible && result.infeasibility ? (
          <InfeasibilityPanel
            infeasibility={result.infeasibility}
            validationIssues={result.validationIssues}
            machine={scenario.machine}
            scheduler={scheduler}
            onSelectJob={(jobId) => setSelectedJobId(jobId)}
          />
        ) : (
          result.feasible &&
          result.explanations && (
            <ExplanationPanel
              explanations={result.explanations}
              machine={scenario.machine}
              scheduler={scheduler}
              optimalityStatus={result.optimalityStatus}
              selectedJobId={selectedJobId}
              onSelectJob={setSelectedJobId}
            />
          )
        )}

        {/* 3b. Safe AI Scenario Copilot (What-If Assistant) */}
        <ScenarioCopilot
          scenario={scenario}
          scheduler={scheduler}
          promptValue={copilotPrompt}
          onPromptChange={setCopilotPrompt}
          onApplyProposedScenario={handleApplyCopilotProposal}
          appliedSummary={appliedCopilotSummary}
          onDismissAppliedSummary={() => setAppliedCopilotSummary(null)}
          promptInputRef={copilotInputRef}
        />

        {/* 4. Interactive Jobs Queue Editor */}
        <JobsEditor
          jobs={scenario.jobs}
          machine={scenario.machine}
          result={result}
          scheduler={scheduler}
          selectedJobId={selectedJobId}
          onSelectJob={setSelectedJobId}
          onUpdateJobs={handleUpdateJobs}
        />

        {/* 5. Tariff Schedule & Machine Windows / Downtime Editor */}
        <TariffAndMachineEditor
          machine={scenario.machine}
          tariffs={scenario.tariffs}
          scheduler={scheduler}
          onUpdateMachine={handleUpdateMachine}
          onUpdateTariffs={handleUpdateTariffs}
        />

        {/* 6. Acceptance, Export & Audit Log */}
        <AcceptExportBar
          scenario={scenario}
          result={result}
          data={data}
          activeAcceptedRecord={activeAcceptedRecord}
          acceptedHistory={acceptedHistory}
          isModifiedSinceAcceptance={isModifiedSinceAcceptance}
          hasUnsavedChanges={hasUnsavedChanges}
          hasAppliedCopilotChanges={appliedCopilotSummary !== null}
          lastCalculatedMeta={lastCalculatedMeta}
          onRecalculate={handleRecalculate}
          onSaveLocally={handleSaveLocally}
          onAcceptSchedule={handleAcceptSchedule}
          onClearHistory={handleClearHistory}
        />
      </main>

      {/* Modals & Drawers */}
      <CsvModal
        isOpen={isCsvModalOpen}
        onClose={() => setIsCsvModalOpen(false)}
        scenario={scenario}
        data={data}
        onApplyJobs={handleApplyCsvJobs}
        onApplyTariffs={handleApplyCsvTariffs}
      />

      <DraftJobModal
        isOpen={isDraftModalOpen}
        onClose={() => setIsDraftModalOpen(false)}
        scenario={scenario}
        scheduler={scheduler}
        onConfirmAddJob={handleConfirmDraftJob}
      />

      <MethodologyDrawer
        isOpen={isHelpOpen}
        onClose={() => setIsHelpOpen(false)}
      />
    </div>
  );
}

export default EnergyShiftWorkspace;
