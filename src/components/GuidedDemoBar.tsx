'use client';

import React, { useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  RotateCcw,
  Sparkles,
} from 'lucide-react';

export interface GuidedDemoBarProps {
  currentScenarioId: string;
  onSelectDefaultScenario: () => void;
  onFocusCopilot: (suggestedPrompt?: string) => void;
  onSelectInfeasibleScenario: () => void;
}

export function GuidedDemoBar({
  currentScenarioId,
  onSelectDefaultScenario,
  onFocusCopilot,
  onSelectInfeasibleScenario,
}: GuidedDemoBarProps) {
  const [collapsed, setCollapsed] = useState(false);

  const onDefault = currentScenarioId === 'sample-press-shift';
  const onInfeasible = currentScenarioId === 'sample-infeasible-conflict';

  return (
    <section
      aria-label="Guided judge walkthrough"
      className="rounded-xl border border-sky-200 bg-gradient-to-r from-sky-50/90 via-white to-slate-50 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Compass className="h-4 w-4 shrink-0 text-sky-700" aria-hidden="true" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-sky-950">
            Guided Demo Path
          </h2>
          <span className="hidden text-xs text-slate-700 sm:inline">
            Walk through sample optimization, what-if copilot, and infeasibility diagnostics
          </span>
        </div>

        <div className="flex items-center gap-2">
          {!onDefault && (
            <button
              type="button"
              onClick={onSelectDefaultScenario}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Return to Default Scenario
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-expanded={!collapsed}
            aria-controls="guided-demo-steps"
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
          >
            {collapsed ? (
              <>
                Show Steps <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </>
            ) : (
              <>
                Hide Steps <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              </>
            )}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div
          id="guided-demo-steps"
          className="grid grid-cols-1 gap-2.5 border-t border-sky-200/80 px-4 py-3 md:grid-cols-3"
        >
          {/* Step 1 */}
          <button
            type="button"
            onClick={onSelectDefaultScenario}
            aria-current={onDefault ? 'step' : undefined}
            className={`flex flex-col items-start rounded-lg border p-3 text-left transition ${
              onDefault
                ? 'border-emerald-400 bg-emerald-50/70 shadow-2xs'
                : 'border-slate-200 bg-white hover:border-sky-300 hover:bg-sky-50/40'
            }`}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <CheckCircle2
                  className={`h-3.5 w-3.5 shrink-0 ${
                    onDefault ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                  aria-hidden="true"
                />
                1. Load Default Sample &amp; Optimal Result
              </span>
              {onDefault && (
                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-900">
                  Active
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-700">
              Inspect Press Line A (24h TOU): compare Baseline vs. Proven Optimal cost while keeping started JOB-101 pinned.
            </p>
          </button>

          {/* Step 2 */}
          <button
            type="button"
            onClick={() =>
              onFocusCopilot(
                onInfeasible
                  ? "Change JOB-304's due time to 23:00."
                  : 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.'
              )
            }
            className="flex flex-col items-start rounded-lg border border-slate-200 bg-white p-3 text-left transition hover:border-sky-300 hover:bg-sky-50/40"
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-700" aria-hidden="true" />
                2. Try What-If Scenario Copilot
              </span>
              <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-sky-900">
                Review &amp; Apply
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-700">
              Preview an AI-parsed tariff or deadline change before applying, then let the deterministic solver recompute.
            </p>
          </button>

          {/* Step 3 */}
          <button
            type="button"
            onClick={onSelectInfeasibleScenario}
            aria-current={onInfeasible ? 'step' : undefined}
            className={`flex flex-col items-start rounded-lg border p-3 text-left transition ${
              onInfeasible
                ? 'border-rose-400 bg-rose-50/70 shadow-2xs'
                : 'border-slate-200 bg-white hover:border-rose-300 hover:bg-rose-50/40'
            }`}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <AlertOctagon
                  className={`h-3.5 w-3.5 shrink-0 ${
                    onInfeasible ? 'text-rose-700' : 'text-slate-500'
                  }`}
                  aria-hidden="true"
                />
                3. Inspect Infeasible Conflict Demo
              </span>
              {onInfeasible && (
                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-rose-900">
                  Active
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-700">
              See how a 4h outage blocks tight deadlines, names conflicting jobs, and refuses misleading savings.
            </p>
          </button>
        </div>
      )}
    </section>
  );
}
