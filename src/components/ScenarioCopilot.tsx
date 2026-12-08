'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Cpu,
  Info,
  Loader2,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { simulateCopilotProposal } from '@/lib/copilot';
import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  CopilotProposal,
  OptimizationResult,
  ScenarioData,
} from '@/types/energyshift';
import {
  formatAiSourceLabel,
  formatCurrency,
  formatKwh,
  getOptimalityMeta,
  normalizeZero,
  parseCopilotResponse,
  summarizeBaselineCost,
  summarizeOnTimeRatio,
  summarizeResultCost,
} from './uiHelpers';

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

  useEffect(() => {
    setPendingResponse(null);
    setRejectionMessage(null);
  }, [scenario.id]);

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

      const rawJson: unknown = await response.json();
      const payload = parseCopilotResponse(rawJson);

      if (!payload || !response.ok || !payload.ok || !payload.proposal) {
        setRejectionMessage({
          text:
            payload?.error ||
            'Could not produce a valid scenario change proposal for that request.',
          unsupported: payload?.unsupported,
          source: payload?.source,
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
        <div className="flex min-w-0 items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-sky-300">
            <Bot className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                AI Scenario Copilot (What-If Assistant)
              </h2>
              <span className="rounded border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-800">
                Preview Before Apply · Deterministic Solver Computes Schedule
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              Propose tariff or job input edits for this single bottleneck machine ({scenario.machine.machineName}). All changes require explicit review and never auto-accept or auto-dispatch.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-controls="scenario-copilot-body"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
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
          {/* Scope & Unsupported Boundaries Disclosure */}
          <div
            role="note"
            aria-label="Single bottleneck machine scope and unsupported constraint boundaries"
            className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700"
          >
            <div className="flex items-start gap-2">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-700" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-semibold text-slate-900">
                  Single-Machine Scope &amp; Model Guardrails
                </div>
                <p className="leading-relaxed">
                  <strong>Supported:</strong> tariff price ranges, job deadlines/release slots/durations/kWh, adding jobs, and locking/pinning jobs.{' '}
                  <strong>Out of scope (safely rejected):</strong> multi-machine routing, splitting a job across downtime or closed windows (all runs are continuous and non-preemptive), and live utility tariff feeds or MES/PLC connections.
                </p>
              </div>
            </div>
          </div>

          {/* Example Prompts */}
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
              Sample What-If Requests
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
                  className="rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-left text-xs font-medium text-slate-800 transition hover:border-sky-500 hover:bg-sky-50"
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
              className="block text-xs font-semibold text-slate-900"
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
                className="min-h-[60px] w-full flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 focus:border-sky-600 focus:ring-2 focus:ring-sky-600/20"
              />
              <button
                type="submit"
                disabled={loading}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700 sm:min-w-[165px]"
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
              className="rounded-lg border-2 border-rose-300 bg-rose-50 px-3.5 py-3 text-xs text-rose-950"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-rose-950">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
                  <span>
                    {rejectionMessage.unsupported
                      ? 'Unsupported Request / Optimizer Boundary'
                      : 'Proposal Rejected'}
                  </span>
                </div>
                {rejectionMessage.source && (
                  <span className="rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] font-bold uppercase text-rose-950">
                    {rejectionMessage.source === 'gemini'
                      ? 'Gemini Validated'
                      : 'Deterministic Fallback'}
                  </span>
                )}
              </div>
              <p className="mt-1 leading-relaxed text-rose-950">
                {rejectionMessage.text}
              </p>
            </div>
          )}

          {/* STATE 1: Pending Proposal Review + Deterministic Simulation Preview (Unapplied) */}
          {pendingResponse && simulation && (
            <div
              role="region"
              aria-label="Pending copilot proposal and deterministic simulation preview (unapplied)"
              className="space-y-3 rounded-xl border-2 border-dashed border-sky-500 bg-sky-50/70 p-4"
            >
              {/* Workflow Step Pills */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200 pb-2.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide">
                  <span className="rounded border border-sky-400 bg-white px-2 py-0.5 text-sky-950">
                    1. Pending Proposal
                  </span>
                  <ArrowRight className="h-3 w-3 text-sky-700" aria-hidden="true" />
                  <span className="rounded border border-sky-500 bg-sky-100 px-2 py-0.5 text-sky-950">
                    2. Simulation Preview (Unapplied)
                  </span>
                  <ArrowRight className="h-3 w-3 text-sky-700" aria-hidden="true" />
                  <span className="rounded border border-amber-400 bg-amber-100 px-2 py-0.5 text-amber-950">
                    3. Awaiting Apply or Discard
                  </span>
                </div>

                <span
                  className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${
                    pendingResponse.source === 'gemini'
                      ? 'border-sky-300 bg-sky-100 text-sky-950'
                      : 'border-amber-400 bg-amber-100 text-amber-950'
                  }`}
                >
                  <Cpu className="h-3 w-3" aria-hidden="true" />
                  {formatAiSourceLabel(
                    pendingResponse.source,
                    pendingResponse.modelUsed
                  )}
                </span>
              </div>

              <div>
                <div className="text-[11px] font-bold uppercase tracking-wide text-sky-950">
                  UNAPPLIED PROPOSAL PREVIEW — Working scenario has not changed yet
                </div>
                <h3 className="mt-0.5 text-sm font-semibold text-slate-950">
                  {pendingResponse.proposal.summary}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-700">
                  {pendingResponse.proposal.explanation}
                </p>
              </div>

              {pendingResponse.source === 'deterministic-fallback' && (
                <div
                  role="note"
                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
                >
                  <strong>Deterministic Fallback Mode:</strong> Live Gemini AI was unavailable or bypassed, so the built-in deterministic rule parser generated this structured edit. All schedule costs and feasibility are computed by the deterministic solver.
                </div>
              )}

              {/* Structured Input Diffs */}
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                  Proposed Input Changes
                </div>
                <ul className="mt-1.5 space-y-1 text-xs text-slate-900">
                  {simulation.changePreviews.map((item, idx) => (
                    <li
                      key={`preview-change-${idx}`}
                      className="flex min-w-0 items-start gap-2"
                    >
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-700" />
                      <span className="min-w-0 break-words font-mono text-[11px]">
                        {item}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              {pendingResponse.proposal.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-800" aria-hidden="true" />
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
              <div
                role="region"
                aria-label="Deterministic simulation preview before vs if applied"
                className="rounded-lg border border-sky-300 bg-white p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-800">
                    Deterministic Solver Simulation Preview (Current vs. If Applied)
                  </span>
                  {scenario.isSampleData && (
                    <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-950">
                      Sample Data Estimate
                    </span>
                  )}
                </div>

                {!simulation.projectedResult.feasible && (
                  <div className="mt-2 flex items-center gap-1.5 rounded border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-950">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-700" aria-hidden="true" />
                    <span>
                      Simulated outcome is infeasible — applying these changes will block schedule acceptance until conflicts are resolved.
                    </span>
                  </div>
                )}

                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded border border-slate-200 bg-slate-50 p-2">
                    <div className="text-[10px] font-semibold uppercase text-slate-600">
                      Proposed Cost
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-950 tabular-nums">
                      <span>{summarizeResultCost(simulation.currentResult, currency)}</span>
                      <ArrowRight className="h-3 w-3 text-slate-600" aria-hidden="true" />
                      <span
                        className={
                          simulation.projectedResult.feasible
                            ? 'text-sky-900'
                            : 'text-rose-800'
                        }
                      >
                        {summarizeResultCost(simulation.projectedResult, currency)}
                      </span>
                    </div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 p-2">
                    <div className="text-[10px] font-semibold uppercase text-slate-600">
                      Baseline Cost (EDD)
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-950 tabular-nums">
                      <span>{summarizeBaselineCost(simulation.currentResult, currency)}</span>
                      <ArrowRight className="h-3 w-3 text-slate-600" aria-hidden="true" />
                      <span>
                        {summarizeBaselineCost(simulation.projectedResult, currency)}
                      </span>
                    </div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 p-2">
                    <div className="text-[10px] font-semibold uppercase text-slate-600">
                      On-Time &amp; Feasibility
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-slate-950 tabular-nums">
                      {summarizeOnTimeRatio(simulation.currentResult, scenario.jobs.length)}{' '}
                      {'->'}{' '}
                      {simulation.projectedResult.feasible
                        ? `${summarizeOnTimeRatio(
                            simulation.projectedResult,
                            simulation.previewScenario.jobs.length
                          )} (Feasible)`
                        : 'Infeasible'}
                    </div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 p-2">
                    <div className="text-[10px] font-semibold uppercase text-slate-600">
                      Optimizer Status
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-slate-950">
                      {getOptimalityMeta(simulation.projectedResult.optimalityStatus).shortLabel}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <p className="text-[11px] font-medium text-slate-700">
                  Applying updates your working scenario and runs the deterministic optimizer immediately. Acceptance and export remain manual.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDiscard}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-900 hover:bg-rose-50"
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

          {/* STATE 2: Applied Working Scenario (Recalculated, Not Accepted) */}
          {appliedSummary && !pendingResponse && (
            <div
              role="region"
              aria-label="Applied working scenario recalculation (not yet accepted)"
              className="rounded-xl border-2 border-indigo-400 bg-indigo-50/50 p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded border border-indigo-400 bg-indigo-100 px-2 py-0.5 text-[10px] font-bold uppercase text-indigo-950">
                      <Check className="h-3 w-3" aria-hidden="true" />
                      Applied &amp; Recalculated · Not Yet Accepted
                    </span>
                    <span className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-800">
                      {formatAiSourceLabel(
                        appliedSummary.source,
                        appliedSummary.modelUsed
                      )}
                    </span>
                    {appliedSummary.isSampleData && (
                      <span className="rounded border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-950">
                        Sample Data Estimate
                      </span>
                    )}
                  </div>
                  <h3 className="mt-1 text-sm font-semibold text-slate-950">
                    {appliedSummary.summary}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-700">
                    Working scenario updated and recalculated by the deterministic solver. Review the schedule above and use <strong>Accept Schedule</strong> below when ready to log or dispatch.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onDismissAppliedSummary}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
                >
                  Dismiss
                </button>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-600">
                    Proposed Cost
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-950 tabular-nums">
                    {summarizeResultCost(appliedSummary.before, currency)} {'->'}{' '}
                    <span
                      className={
                        appliedSummary.after.feasible
                          ? 'text-indigo-900'
                          : 'text-rose-800'
                      }
                    >
                      {summarizeResultCost(appliedSummary.after, currency)}
                    </span>
                  </div>
                  {appliedSummary.before.feasible &&
                    appliedSummary.before.proposed &&
                    appliedSummary.after.feasible &&
                    appliedSummary.after.proposed && (
                      <div className="mt-0.5 text-[10px] text-slate-700 tabular-nums">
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
                  <div className="text-[10px] font-semibold uppercase text-slate-600">
                    Baseline Cost (EDD)
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-950 tabular-nums">
                    {summarizeBaselineCost(appliedSummary.before, currency)} {'->'}{' '}
                    {summarizeBaselineCost(appliedSummary.after, currency)}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-600">
                    On-Time Jobs
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-950 tabular-nums">
                    {summarizeOnTimeRatio(appliedSummary.before, scenario.jobs.length)}{' '}
                    {'->'}{' '}
                    {summarizeOnTimeRatio(appliedSummary.after, scenario.jobs.length)}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-600">
                    Feasibility
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-950">
                    {appliedSummary.before.feasible ? 'Feasible' : 'Infeasible'} {'->'}{' '}
                    <span
                      className={
                        appliedSummary.after.feasible
                          ? 'text-emerald-800'
                          : 'text-rose-800'
                      }
                    >
                      {appliedSummary.after.feasible ? 'Feasible' : 'Infeasible'}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-600">
                    Optimizer Status
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-slate-950">
                    {getOptimalityMeta(appliedSummary.after.optimalityStatus).shortLabel}
                  </div>
                  {appliedSummary.after.savings && appliedSummary.after.feasible && (
                    <div className="mt-0.5 text-[10px] text-slate-700 tabular-nums">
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
