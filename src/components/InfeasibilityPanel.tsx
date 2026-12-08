'use client';

import React from 'react';
import { AlertTriangle, Wrench, XCircle } from 'lucide-react';
import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  BlockingConstraintType,
  InfeasibilityReport,
  MachineConfig,
  ValidationIssue,
} from '@/types/energyshift';
import { formatSlotListCompact } from './uiHelpers';

export interface InfeasibilityPanelProps {
  infeasibility: InfeasibilityReport;
  validationIssues: ValidationIssue[];
  machine: MachineConfig;
  scheduler: SchedulerModuleContract;
  onSelectJob?: (jobId: string) => void;
}

const CODE_LABELS: Record<
  BlockingConstraintType,
  { label: string; badgeClass: string }
> = {
  validation_error: {
    label: 'Validation Error',
    badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
  },
  job_window_impossible: {
    label: 'Impossible Job Window',
    badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
  },
  downtime_or_working_window: {
    label: 'Downtime / Window Conflict',
    badgeClass: 'bg-amber-100 text-amber-950 border-amber-300',
  },
  locked_job_conflict: {
    label: 'Locked / Started Conflict',
    badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
  },
  capacity_overflow: {
    label: 'Capacity Overflow',
    badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
  },
  subset_contention: {
    label: 'Subset Contention',
    badgeClass: 'bg-amber-100 text-amber-950 border-amber-300',
  },
  search_budget_exhausted: {
    label: 'Search Budget Exhausted',
    badgeClass: 'bg-amber-100 text-amber-950 border-amber-300',
  },
};

export function InfeasibilityPanel({
  infeasibility,
  validationIssues,
  machine,
  scheduler,
  onSelectJob,
}: InfeasibilityPanelProps) {
  return (
    <section
      role="region"
      aria-label="Schedule infeasibility diagnostics"
      className="rounded-xl border-2 border-rose-300 bg-rose-50/60 p-4 shadow-xs sm:p-5"
    >
      <div className="flex items-start gap-3">
        <div className="rounded-lg bg-rose-100 p-2 text-rose-700">
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-rose-950">
              Infeasibility Diagnostics
            </h2>
            <span className="rounded-full border border-rose-300 bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-900">
              {infeasibility.details.length} blocking issue
              {infeasibility.details.length === 1 ? '' : 's'}
            </span>
          </div>
          <p className="mt-1 text-sm text-rose-900">{infeasibility.summary}</p>
        </div>
      </div>

      {/* Input Validation Issues if present */}
      {validationIssues.length > 0 && (
        <div className="mt-4 rounded-lg border border-rose-200 bg-white p-3.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-rose-800">
            <XCircle className="h-4 w-4" aria-hidden="true" />
            Input Validation Errors ({validationIssues.length})
          </div>
          <ul className="mt-2 space-y-1.5 text-xs text-slate-700">
            {validationIssues.map((issue, idx) => (
              <li
                key={`val-${idx}-${issue.field}-${issue.jobId ?? ''}`}
                className="flex flex-wrap items-center gap-1.5"
              >
                {issue.jobId && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-semibold text-slate-800">
                    {issue.jobId}
                  </span>
                )}
                <span className="font-medium text-slate-800">
                  {issue.field}:
                </span>
                <span>{issue.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Detailed Blocking Constraints */}
      <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
        {infeasibility.details.map((detail, index) => {
          const codeMeta = CODE_LABELS[detail.code] ?? {
            label: detail.code,
            badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
          };

          const formattedSlots =
            detail.conflictingSlots.length > 0
              ? `${formatSlotListCompact(detail.conflictingSlots)} (${detail.conflictingSlots
                  .slice(0, 6)
                  .map((s) => scheduler.formatSlotTime(s, machine))
                  .join(', ')}${detail.conflictingSlots.length > 6 ? ', …' : ''})`
              : null;

          return (
            <article
              key={`${detail.code}-${index}`}
              className="flex flex-col justify-between rounded-lg border border-rose-200 bg-white p-4 shadow-2xs"
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold ${codeMeta.badgeClass}`}
                  >
                    {codeMeta.label}
                  </span>
                  {formattedSlots && (
                    <span className="text-[11px] font-medium text-slate-600 tabular-nums">
                      Slots: {formattedSlots}
                    </span>
                  )}
                </div>

                <h3 className="mt-2.5 text-sm font-semibold text-slate-900">
                  {detail.title}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-700">
                  {detail.description}
                </p>

                {detail.affectedJobIds.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-slate-700">
                      Affected jobs:
                    </span>
                    {detail.affectedJobIds.map((jobId) =>
                      onSelectJob ? (
                        <button
                          key={jobId}
                          type="button"
                          onClick={() => onSelectJob(jobId)}
                          aria-label={`Inspect affected job ${jobId} in timeline`}
                          className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-900 hover:border-sky-500 hover:bg-sky-50"
                        >
                          {jobId}
                        </button>
                      ) : (
                        <span
                          key={jobId}
                          className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-900"
                        >
                          {jobId}
                        </span>
                      )
                    )}
                  </div>
                )}
              </div>

              <div className="mt-3 flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950">
                <Wrench
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700"
                  aria-hidden="true"
                />
                <div>
                  <span className="font-semibold">Suggested fix: </span>
                  <span>{detail.suggestedFix}</span>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
