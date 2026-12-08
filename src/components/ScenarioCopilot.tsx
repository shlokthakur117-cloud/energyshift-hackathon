'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Cpu,
  Loader2,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { simulateCopilotProposal } from '@/lib/copilot';
import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  CopilotProposal,
  CopilotResponse,
  OptimizationResult,
  ScenarioData,
} from '@/types/energyshift';
import { formatCurrency, formatKwh, getOptimalityMeta, normalizeZero } from './uiHelpers';

export interface CopilotAppliedSummary {
  summary: string;
  source: 'gemini' | 'deterministic-fallback';
  modelUsed?: string;
  changePreviews: string[];
  before: OptimizationResult;
  after: OptimizationResult;
  isSampleData: boolean;
}

export interface ScenarioCopilotProps {
  scenario: ScenarioData;
  scheduler: SchedulerModuleContract;
  promptValue: string;
  onPromptChange: (value: string) => void;
  onApplyProposedScenario: (
    nextScenario: ScenarioData,
    appliedInfo: {
      summary: string;
      source: 'gemini' | 'deterministic-fallback';
      modelUsed?: string;
      changePreviews: string[];
    }
  ) => OptimizationResult;
  appliedSummary: CopilotAppliedSummary | null;
  onDismissAppliedSummary: () => void;
  promptInputRef?: React.RefObject<HTMLTextAreaElement | null>;
}

function formatCopilotSourceLabel(
  source: 'gemini' | 'deterministic-fallback',
  modelUsed?: string
): string {
  if (source !== 'gemini') return 'Deterministic Fallback';
  if (modelUsed === 'gemini-3.5-flash-lite') return 'Gemini 3.5 Flash-Lite';
  if (modelUsed === 'gemini-4-hydrogen') return 'Gemini 4 Hydrogen';
  return modelUsed ? `Gemini (${modelUsed})` : 'Gemini';
}

const DEFAULT_EXAMPLES = [
  'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
  "Change JOB-103's due time to 23:00.",
  'Add a three-hour job using 80 kWh per slot, due by 23:00.',
  'Set JOB-103 energy to 120 kWh per slot.',
];

const INFEASIBLE_EXAMPLES = [
  "Change JOB-304's due time to 23:00.",
  'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
  'Add a three-hour job using 80 kWh per slot, due by 23:00.',
  'Split JOB-303 across maintenance downtime.',
];

function summarizeResultCost(
  res: OptimizationResult,
  currencySymbol: string
): string {
  if (!res.feasible || !res.proposed) return 'Infeasible';
  return formatCurrency(res.proposed.metrics.totalCost, currencySymbol);
}

function summarizeBaselineCost(
  res: OptimizationResult,
  currencySymbol: string
): string {
  if (!res.baseline) return 'Unavailable';
  return formatCurrency(res.baseline.metrics.totalCost, currencySymbol);
}

function summarizeOnTime(
  res: OptimizationResult,
  fallbackTotalJobs: number
): string {
  if (res.proposed) {
    return `${res.proposed.metrics.onTimeJobs} / ${res.proposed.metrics.totalJobs}`;
  }
  if (res.baseline) {
    return `${res.baseline.metrics.onTimeJobs} / ${res.baseline.metrics.totalJobs}`;
  }
  return `0 / ${fallbackTotalJobs}`;
}

export function ScenarioCopilot({
  scenario,
  scheduler,
  promptValue,
  onPromptChange,
  onApplyProposedScenario,
  appliedSummary,
  onDismissAppliedSummary,
  promptInputRef,
}: ScenarioCopilotProps) {
  const [expanded, setExpanded] = useState(true);
  const [loading, setLoading] = useState(false);
  const [pendingResponse, setPendingResponse] = useState<{
    source: 'gemini' | 'deterministic-fallback';
    modelUsed?: string;
    proposal: CopilotProposal;
  } | null>(null);
  const [rejectionMessage, setRejectionMessage] = useState<{
    text: string;
    unsupported?: boolean;
    source?: 'gemini' | 'deterministic-fallback';
  } | null>(null);

  const currency = scenario.machine.currencySymbol || '$';
  const examplePrompts =
    scenario.id === 'sample-infeasible-conflict'
      ? INFEASIBLE_EXAMPLES
      : DEFAULT_EXAMPLES;

  const simulation = useMemo(() => {
    if (!pendingResponse) return null;
    return simulateCopilotProposal(
      scenario,
      pendingResponse.proposal,
      (s) => scheduler.optimizeSchedule(s)
    );
  }, [pendingResponse, scenario, scheduler]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = promptValue.trim();
    if (!trimmed) {
      setRejectionMessage({
        text: 'Enter a plain-language scenario change request first (for example, changing a tariff range, updating a job deadline, or adding a job).',
      });
      return;
    }

    setLoading(true);
    setPendingResponse(null);
    setRejectionMessage(null);

    try {
      const response = await fetch('/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: trimmed,
          scenario,
        }),
      });

      const payload = (await response.json()) as CopilotResponse;
      if (!response.ok || !payload.ok || !payload.proposal) {
        setRejectionMessage({
          text:
            payload.error ||
            'Could not produce a valid scenario change proposal for that request.',
          unsupported: payload.unsupported,
          source: payload.source,
        });
        return;
      }

      setPendingResponse({
        source: payload.source,
        modelUsed: payload.modelUsed,
        proposal: payload.proposal,
      });
    } catch {
      setRejectionMessage({
        text: 'Network error while requesting scenario copilot proposal. Please try again.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleApply = () => {
    if (!pendingResponse || !simulation) return;
    onApplyProposedScenario(simulation.previewScenario, {
      summary: pendingResponse.proposal.summary,
      source: pendingResponse.source,
      modelUsed: pendingResponse.modelUsed,
      changePreviews: simulation.changePreviews,
    });
    setPendingResponse(null);
    setRejectionMessage(null);
  };

  const handleDiscard = () => {
    setPendingResponse(null);
    setRejectionMessage(null);
  };

  return (
    <section
      id="scenario-copilot-panel"
      aria-label="AI Scenario Copilot what-if assistant"
      className="rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3.5">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-sky-300">
            <Bot className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                AI Scenario Copilot (What-If Assistant)
              </h2>
              <span className="rounded border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                Preview Before Apply · Deterministic Solver Always Computes Schedule
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              Ask in plain English to propose tariff or job input edits. Changes require explicit review and never auto-accept or export schedules.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-controls="scenario-copilot-body"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          {expanded ? (
            <>
              Collapse <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            </>
          ) : (
            <>
              Open Copilot <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            </>
          )}
        </button>
      </div>

      {expanded && (
        <div id="scenario-copilot-body" className="space-y-4 p-4">
          {/* Example Prompts */}
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Try an Example Request
            </span>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {examplePrompts.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => {
                    onPromptChange(example);
                    setRejectionMessage(null);
                  }}
                  className="rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 text-left text-xs font-medium text-slate-800 transition hover:border-sky-400 hover:bg-sky-50"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>

          {/* Prompt Form */}
          <form onSubmit={handleSubmit} className="space-y-2.5">
            <label
              htmlFor="copilot-prompt-input"
              className="block text-xs font-semibold text-slate-800"
            >
              What-If Scenario Request (max 1,000 characters)
            </label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
              <textarea
                ref={promptInputRef}
                id="copilot-prompt-input"
                name="copilot-prompt-input"
                rows={2}
                maxLength={1000}
                value={promptValue}
                onChange={(e) => onPromptChange(e.target.value)}
                placeholder='e.g. "Set the tariff from 16:00 to 20:00 to $0.50 per kWh." or "Add a three-hour job using 80 kWh per slot, due by 23:00."'
                className="min-h-[60px] w-full flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={loading}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-400 sm:min-w-[165px]"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Proposing...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                    Propose Changes
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Validation / Unsupported Limitation Feedback */}
          {rejectionMessage && (
            <div
              role="alert"
              className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-3 text-xs text-rose-950"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-rose-900">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
                  <span>
                    {rejectionMessage.unsupported
                      ? 'Unsupported Request / Optimizer Limitation'
                      : 'Proposal Rejected'}
                  </span>
                </div>
                {rejectionMessage.source && (
                  <span className="rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] font-semibold uppercase text-rose-900">
                    {rejectionMessage.source === 'gemini'
                      ? 'Gemini Validated'
                      : 'Deterministic Fallback'}
                  </span>
                )}
              </div>
              <p className="mt-1 leading-relaxed text-rose-900">
                {rejectionMessage.text}
              </p>
            </div>
          )}

          {/* Unapplied Pending Proposal Preview */}
          {pendingResponse && simulation && (
            <div
              role="region"
              aria-label="Review proposed scenario changes"
              className="space-y-3 rounded-xl border-2 border-sky-300 bg-sky-50/50 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-sky-950">
                    <Sparkles className="h-3.5 w-3.5 text-sky-700" aria-hidden="true" />
                    Review Proposed Scenario Patch (Not Yet Applied)
                  </span>
                  <h3 className="mt-0.5 text-sm font-semibold text-slate-900">
                    {pendingResponse.proposal.summary}
                  </h3>
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${
                    pendingResponse.source === 'gemini'
                      ? 'border-sky-300 bg-sky-100 text-sky-950'
                      : 'border-slate-300 bg-white text-slate-800'
                  }`}
                >
                  <Cpu className="h-3 w-3" aria-hidden="true" />
                  {formatCopilotSourceLabel(
                    pendingResponse.source,
                    pendingResponse.modelUsed
                  )}
                </span>
              </div>

              <p className="text-xs leading-relaxed text-slate-700">
                {pendingResponse.proposal.explanation}
              </p>

              {/* Structured Input Diffs */}
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                  Proposed Input Changes
                </div>
                <ul className="mt-1.5 space-y-1 text-xs text-slate-800">
                  {simulation.changePreviews.map((item, idx) => (
                    <li key={`preview-change-${idx}`} className="flex items-start gap-2">
                      <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-600" />
                      <span className="font-mono text-[11px]">{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {pendingResponse.proposal.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                    Parser / Validation Notes
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px]">
                    {pendingResponse.proposal.warnings.map((w, i) => (
                      <li key={`pw-${i}`}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Pre-Apply Deterministic Simulation Comparison */}
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                    Deterministic Solver Simulation Preview (Before vs. If Applied)
                  </span>
                  {scenario.isSampleData && (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-900">
                      Sample Data Estimate
                    </span>
                  )}
                </div>

                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <div className="rounded border border-slate-200 bg-slate-50 p-2">
                    <div className="text-[10px] font-medium uppercase text-slate-600">
                      Proposed Cost
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs font-semibold text-slate-900 tabular-nums">
                      <span>{summarizeResultCost(simulation.currentResult, currency)}</span>
                      <ArrowRight className="h-3 w-3 text-slate-500" aria-hidden="true" />
                      <span
                        className={
                          simulation.projectedResult.feasible
                            ? 'text-sky-800'
                            : 'text-rose-700'
                        }
                      >
                        {summarizeResultCost(simulation.projectedResult, currency)}
                      </span>
                    </div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 p-2">
                    <div className="text-[10px] font-medium uppercase text-slate-600">
                      Baseline Cost
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs font-semibold text-slate-900 tabular-nums">
                      <span>{summarizeBaselineCost(simulation.currentResult, currency)}</span>
                      <ArrowRight className="h-3 w-3 text-slate-500" aria-hidden="true" />
                      <span>
                        {summarizeBaselineCost(simulation.projectedResult, currency)}
                      </span>
                    </div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 p-2">
                    <div className="text-[10px] font-medium uppercase text-slate-600">
                      On-Time &amp; Feasibility
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-slate-900 tabular-nums">
                      {summarizeOnTime(simulation.currentResult, scenario.jobs.length)} {'->'}{' '}
                      {simulation.projectedResult.feasible
                        ? `${summarizeOnTime(
                            simulation.projectedResult,
                            simulation.previewScenario.jobs.length
                          )} (Feasible)`
                        : 'Infeasible'}
                    </div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 p-2">
                    <div className="text-[10px] font-medium uppercase text-slate-600">
                      Optimizer Status
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-slate-900">
                      {getOptimalityMeta(simulation.projectedResult.optimalityStatus).shortLabel}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <p className="text-[11px] text-slate-600">
                  Applying updates your working scenario and runs the deterministic optimizer immediately. Acceptance and export remain manual.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDiscard}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    Discard Proposal
                  </button>
                  <button
                    type="button"
                    onClick={handleApply}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    Apply Proposed Changes
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Post-Apply Before vs. After Outcome Card */}
          {appliedSummary && !pendingResponse && (
            <div
              role="status"
              aria-label="Applied copilot proposal comparison"
              className="rounded-xl border border-emerald-300 bg-emerald-50/60 p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-950">
                      <Check className="h-3 w-3" aria-hidden="true" />
                      Applied &amp; Recalculated
                    </span>
                    <span className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-800">
                      {formatCopilotSourceLabel(
                        appliedSummary.source,
                        appliedSummary.modelUsed
                      )}
                    </span>
                    {appliedSummary.isSampleData && (
                      <span className="rounded bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-900">
                        Sample Data Estimate
                      </span>
                    )}
                  </div>
                  <h3 className="mt-1 text-sm font-semibold text-slate-900">
                    {appliedSummary.summary}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={onDismissAppliedSummary}
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Dismiss
                </button>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="text-[10px] font-medium uppercase text-slate-600">
                    Proposed Cost
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-900 tabular-nums">
                    {summarizeResultCost(appliedSummary.before, currency)} {'->'}{' '}
                    <span
                      className={
                        appliedSummary.after.feasible
                          ? 'text-emerald-800'
                          : 'text-rose-700'
                      }
                    >
                      {summarizeResultCost(appliedSummary.after, currency)}
                    </span>
                  </div>
                  {appliedSummary.before.feasible &&
                    appliedSummary.before.proposed &&
                    appliedSummary.after.feasible &&
                    appliedSummary.after.proposed && (
                      <div className="mt-0.5 text-[10px] text-slate-600 tabular-nums">
                        Delta:{' '}
                        {(() => {
                          const diff = normalizeZero(
                            appliedSummary.after.proposed.metrics.totalCost -
                              appliedSummary.before.proposed.metrics.totalCost
                          );
                          return `${diff > 0 ? '+' : ''}${formatCurrency(diff, currency)}`;
                        })()}
                      </div>
                    )}
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="text-[10px] font-medium uppercase text-slate-600">
                    Baseline Cost
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-900 tabular-nums">
                    {summarizeBaselineCost(appliedSummary.before, currency)} {'->'}{' '}
                    {summarizeBaselineCost(appliedSummary.after, currency)}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="text-[10px] font-medium uppercase text-slate-600">
                    On-Time Jobs
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-900 tabular-nums">
                    {summarizeOnTime(appliedSummary.before, scenario.jobs.length)} {'->'}{' '}
                    {summarizeOnTime(appliedSummary.after, scenario.jobs.length)}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="text-[10px] font-medium uppercase text-slate-600">
                    Feasibility
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-900">
                    {appliedSummary.before.feasible ? 'Feasible' : 'Infeasible'} {'->'}{' '}
                    <span
                      className={
                        appliedSummary.after.feasible
                          ? 'text-emerald-800'
                          : 'text-rose-700'
                      }
                    >
                      {appliedSummary.after.feasible ? 'Feasible' : 'Infeasible'}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="text-[10px] font-medium uppercase text-slate-600">
                    Optimizer Status
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-900">
                    {getOptimalityMeta(appliedSummary.after.optimalityStatus).shortLabel}
                  </div>
                  {appliedSummary.after.savings && appliedSummary.after.feasible && (
                    <div className="mt-0.5 text-[10px] text-slate-600 tabular-nums">
                      Peak avoided: {formatKwh(appliedSummary.after.savings.peakEnergyAvoidedKwh)} kWh
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
