'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  DraftJobResponse,
  JobInput,
  ScenarioData,
  ValidationIssue,
} from '@/types/energyshift';
import {
  formatAiSourceLabel,
  formatSafeSlotTime,
  generateUniqueJobId,
  parseDraftJobResponse,
} from './uiHelpers';
import { useDialogFocusTrap } from './useDialogFocusTrap';

export interface DraftJobModalProps {
  isOpen: boolean;
  onClose: () => void;
  scenario: ScenarioData;
  scheduler: SchedulerModuleContract;
  onConfirmAddJob: (job: JobInput) => void;
}

const EXAMPLE_PROMPTS = [
  '3-slot heat treat job, 65 kWh per slot, earliest 10:00, due by 22:00',
  '2-slot precision CNC finishing batch, 42 kWh/slot, available from slot 4, due slot 18',
  '4-slot curing oven cycle, 80 kWh per slot, cannot start before 06:00, finish before 23:00',
];

export function DraftJobModal({
  isOpen,
  onClose,
  scenario,
  scheduler,
  onConfirmAddJob,
}: DraftJobModalProps) {
  const [prompt, setPrompt] = useState(EXAMPLE_PROMPTS[0]);
  const [isLoading, setIsLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [apiResponse, setApiResponse] = useState<DraftJobResponse | null>(null);
  const [draft, setDraft] = useState<JobInput | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  useDialogFocusTrap(isOpen, dialogRef, onClose, promptRef);

  const horizon = scenario.machine.horizonSlots;

  const draftIssues = useMemo((): ValidationIssue[] => {
    if (!draft) return [];
    const issues = [...scheduler.validateJobInput(draft, horizon)];
    if (
      scenario.jobs.some(
        (j) => j.id.trim().toLowerCase() === draft.id.trim().toLowerCase()
      )
    ) {
      issues.push({
        field: 'id',
        jobId: draft.id,
        message: `Job ID "${draft.id}" already exists in the scenario. Update the Job ID below before adding.`,
      });
    }
    return issues;
  }, [draft, scheduler, horizon, scenario.jobs]);

  if (!isOpen) return null;

  const ensureUniqueDraftId = (candidateId: string): string => {
    const existing = new Set(
      scenario.jobs.map((j) => j.id.trim().toLowerCase())
    );
    if (candidateId && !existing.has(candidateId.trim().toLowerCase())) {
      return candidateId;
    }
    return generateUniqueJobId(scenario.jobs, 'DRAFT');
  };

  const handleGenerateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || isLoading) return;
    setIsLoading(true);
    setApiError(null);

    try {
      const res = await fetch('/api/draft-job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          horizonSlots: horizon,
          slotMinutes: scenario.machine.slotMinutes,
          startHourOfDay: scenario.machine.startHourOfDay,
        }),
      });

      const rawJson: unknown = await res.json();
      const payload = parseDraftJobResponse(rawJson);
      setApiResponse(payload);

      if (!payload || !res.ok || !payload.ok || !payload.draft) {
        setApiError(
          payload?.error ?? `Request failed with status ${res.status}.`
        );
        setDraft(null);
      } else {
        setDraft({
          ...payload.draft,
          id: ensureUniqueDraftId(payload.draft.id),
        });
      }
    } catch (err) {
      setApiError(
        err instanceof Error
          ? err.message
          : 'Failed to reach /api/draft-job endpoint.'
      );
      setDraft(null);
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmAdd = () => {
    if (!draft || draftIssues.length > 0) return;
    onConfirmAddJob({
      ...draft,
      id: draft.id.trim(),
      name: draft.name.trim() || draft.id.trim(),
      fixedStartSlot:
        draft.locked || draft.started
          ? draft.fixedStartSlot ?? draft.earliestStart
          : null,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="draft-job-modal-title"
        aria-describedby="draft-job-modal-desc"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 shrink-0 text-sky-700" aria-hidden="true" />
            <div>
              <h2
                id="draft-job-modal-title"
                className="text-base font-semibold text-slate-900"
              >
                AI Draft Job (Optional Supervisor Intake)
              </h2>
              <p id="draft-job-modal-desc" className="text-xs text-slate-600">
                Convert a plain-English production note into a validated job
                draft. Requires explicit review before adding.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close draft job modal"
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <form onSubmit={handleGenerateDraft} className="space-y-3">
            <div>
              <label
                htmlFor="draft-job-prompt"
                className="block text-xs font-semibold text-slate-800"
              >
                Supervisor Job Description
              </label>
              <textarea
                ref={promptRef}
                id="draft-job-prompt"
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="3-slot heat treat job, 65 kWh per slot, earliest 10:00, due by 22:00"
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white p-3 text-xs text-slate-900 focus:border-sky-600 focus:ring-2 focus:ring-sky-600/20"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-600">
                Examples:
              </span>
              {EXAMPLE_PROMPTS.map((example, idx) => (
                <button
                  key={`example-${idx}`}
                  type="button"
                  onClick={() => setPrompt(example)}
                  className="rounded border border-slate-300 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-100"
                >
                  Example {idx + 1}
                </button>
              ))}
            </div>

            <div className="flex items-center justify-end">
              <button
                type="submit"
                disabled={isLoading || !prompt.trim()}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Generating Draft...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    Generate Draft
                  </>
                )}
              </button>
            </div>
          </form>

          {apiError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-950"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
              <span>{apiError}</span>
            </div>
          )}

          {/* Editable Draft Review Panel */}
          {draft && apiResponse && (
            <div
              role="region"
              aria-label="Draft job review fields"
              className="space-y-3 rounded-xl border border-slate-300 bg-slate-50/70 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  Review &amp; Edit Draft Fields (Not Yet Added)
                </span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    apiResponse.source === 'gemini'
                      ? 'border-sky-300 bg-sky-100 text-sky-950'
                      : 'border-amber-400 bg-amber-100 text-amber-950'
                  }`}
                >
                  {apiResponse.source === 'gemini'
                    ? formatAiSourceLabel(apiResponse.source, apiResponse.modelUsed)
                    : 'Deterministic Fallback Parser'}
                </span>
              </div>

              {apiResponse.source === 'deterministic-fallback' && (
                <div className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  <strong>Deterministic Fallback Mode:</strong> Gemini AI was unavailable or bypassed, so the built-in rule parser extracted these draft fields. Verify duration, kWh, and window bounds before adding.
                </div>
              )}

              {apiResponse.reasoning && (
                <p className="text-xs text-slate-700">{apiResponse.reasoning}</p>
              )}

              {apiResponse.warnings && apiResponse.warnings.length > 0 && (
                <div className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  {apiResponse.warnings.map((w, i) => (
                    <div key={`draft-warn-${i}`}>• {w}</div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="draft-field-id"
                    className="block text-[11px] font-medium text-slate-800"
                  >
                    Job ID
                  </label>
                  <input
                    id="draft-field-id"
                    type="text"
                    value={draft.id}
                    onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                  />
                </div>

                <div className="col-span-2">
                  <label
                    htmlFor="draft-field-name"
                    className="block text-[11px] font-medium text-slate-800"
                  >
                    Operation Name
                  </label>
                  <input
                    id="draft-field-name"
                    type="text"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  />
                </div>

                <div>
                  <label
                    htmlFor="draft-field-duration"
                    className="block text-[11px] font-medium text-slate-800"
                  >
                    Duration (slots)
                  </label>
                  <input
                    id="draft-field-duration"
                    type="number"
                    min={1}
                    max={horizon}
                    value={draft.duration}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        duration: Number.parseInt(e.target.value || '1', 10),
                      })
                    }
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums"
                  />
                </div>

                <div>
                  <label
                    htmlFor="draft-field-kwh"
                    className="block text-[11px] font-medium text-slate-800"
                  >
                    Energy / Slot (kWh)
                  </label>
                  <input
                    id="draft-field-kwh"
                    type="number"
                    min={0.1}
                    step="any"
                    value={draft.energyPerSlot}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        energyPerSlot: Number.parseFloat(e.target.value || '0'),
                      })
                    }
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums"
                  />
                </div>

                <div>
                  <label
                    htmlFor="draft-field-earliest"
                    className="block text-[11px] font-medium text-slate-800"
                  >
                    Earliest ({formatSafeSlotTime(draft.earliestStart, scenario.machine, scheduler)})
                  </label>
                  <input
                    id="draft-field-earliest"
                    type="number"
                    min={0}
                    max={horizon - 1}
                    value={draft.earliestStart}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        earliestStart: Number.parseInt(e.target.value || '0', 10),
                      })
                    }
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums"
                  />
                </div>

                <div>
                  <label
                    htmlFor="draft-field-due"
                    className="block text-[11px] font-medium text-slate-800"
                  >
                    Due By ({formatSafeSlotTime(draft.dueTime, scenario.machine, scheduler)})
                  </label>
                  <input
                    id="draft-field-due"
                    type="number"
                    min={1}
                    max={horizon}
                    value={draft.dueTime}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        dueTime: Number.parseInt(e.target.value || '1', 10),
                      })
                    }
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums"
                  />
                </div>
              </div>

              {/* Live Schema Check */}
              <div
                className={`rounded-md border px-3 py-2 text-xs ${
                  draftIssues.length === 0
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                    : 'border-rose-300 bg-rose-50 text-rose-950'
                }`}
              >
                {draftIssues.length === 0 ? (
                  <div className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                    Schema check passed. Ready to add to scenario.
                  </div>
                ) : (
                  <ul className="space-y-1">
                    {draftIssues.map((issue, idx) => (
                      <li key={`draft-issue-${idx}`} className="flex items-center gap-1.5">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-700" aria-hidden="true" />
                        <span>{issue.message}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirmAdd}
            disabled={!draft || draftIssues.length > 0}
            className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600"
          >
            Confirm &amp; Add Job
          </button>
        </div>
      </div>
    </div>
  );
}
