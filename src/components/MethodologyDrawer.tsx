'use client';

import React, { useRef } from 'react';
import { BookOpen, X } from 'lucide-react';
import { useDialogFocusTrap } from './useDialogFocusTrap';

export interface MethodologyDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

export function MethodologyDrawer({ isOpen, onClose }: MethodologyDrawerProps) {
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocusTrap(isOpen, dialogRef, onClose, closeButtonRef);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-xs"
      onClick={onClose}
    >
      <aside
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="methodology-title"
        aria-describedby="methodology-desc"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col border-l border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <BookOpen className="h-5 w-5 shrink-0 text-sky-700" aria-hidden="true" />
            <div>
              <h2
                id="methodology-title"
                className="text-base font-semibold text-slate-900"
              >
                EnergyShift Methodology &amp; Guardrails
              </h2>
              <p id="methodology-desc" className="text-[11px] text-slate-600">
                Solver guarantees, single-machine boundaries, and decision-support limits.
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close help and methodology panel"
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs leading-relaxed text-slate-800">
          <section className="space-y-1.5">
            <h3 className="text-sm font-semibold text-slate-950">
              1. Single-Machine Bottleneck Scheduling
            </h3>
            <p>
              EnergyShift schedules non-preemptive jobs on one bottleneck machine
              across discrete time slots. Every job requires contiguous
              availability from its assigned start slot through{' '}
              <code>startSlot + duration</code>, respecting working windows,
              planned maintenance downtime, release times (<code>earliestStart</code>),
              and completion deadlines (<code>dueTime</code>).
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-sm font-semibold text-slate-950">
              2. Baseline vs. Proposed Schedule
            </h3>
            <p>
              The <strong>Baseline (EDD) Dispatch</strong> models an unoptimized
              Earliest Due Date dispatch that ignores Time-of-Use (TOU)
              electricity rates. The <strong>Proposed Schedule</strong> shifts
              flexible jobs into lower-tariff slots without cutting total kWh
              consumed or violating deadlines.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-sm font-semibold text-slate-950">
              3. Optimality Transparency
            </h3>
            <ul className="list-disc space-y-1 pl-4">
              <li>
                <strong className="text-emerald-900">Proven Optimal:</strong>{' '}
                Exact branch-and-bound search explored the entire feasible tree
                within budget and proved no lower-cost valid schedule exists.
              </li>
              <li>
                <strong className="text-amber-900">
                  Heuristic Recommendation (Not Proven Optimal):
                </strong>{' '}
                The solver reached its deterministic node or time budget before proving
                global optimality. The schedule is feasible and valid, but lower-cost
                alternatives might exist.
              </li>
              <li>
                <strong className="text-rose-900">Infeasible:</strong> No valid
                non-overlapping placement satisfies all constraints; review
                Infeasibility Diagnostics to adjust deadlines, windows, or locks.
              </li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-sm font-semibold text-slate-950">
              4. Locked &amp; Started Operations
            </h3>
            <p>
              Jobs marked <strong>Locked</strong> or <strong>Started</strong>{' '}
              are pinned to their <code>fixedStartSlot</code> so active shop-floor
              work is never disrupted during rescheduling.
            </p>
          </section>

          <section className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-900">
              5. Scope &amp; Unsupported Constraint Boundaries
            </h3>
            <ul className="list-disc space-y-1 pl-4 text-slate-700">
              <li>
                <strong>Single bottleneck machine only:</strong> Parallel lines,
                multi-stage job routing, precedence graphs, and sequence-dependent
                changeover times are not modeled.
              </li>
              <li>
                <strong>Continuous non-splitting runs:</strong> Jobs cannot be
                paused or split across planned downtime or closed plant hours.
              </li>
              <li>
                <strong>Offline decision-support only:</strong> No live utility
                pricing API, SCADA telemetry, MES, or PLC dispatch connection.
                All edits, AI copilot previews, acceptances, and exports remain manual.
              </li>
            </ul>
          </section>

          <section className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-amber-950">
            <h3 className="text-xs font-semibold uppercase tracking-wide">
              Sample Data &amp; Decision-Support Disclaimer
            </h3>
            <p className="mt-1">
              Built-in presets use sample tariffs and job loads for
              demonstration. Calculated savings are deterministic estimates under
              the entered kWh/slot tariff profile and do not account for peak kW
              demand ratchets, thermal changeover losses, or operator breaks.
              Always verify plant constraints before shop-floor dispatch.
            </p>
          </section>
        </div>

        <div className="border-t border-slate-200 bg-slate-50 px-5 py-3 text-right">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Close
          </button>
        </div>
      </aside>
    </div>
  );
}
