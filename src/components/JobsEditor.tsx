'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Copy,
  Crosshair,
  LayoutGrid,
  Lock,
  Play,
  Plus,
  Table2,
  Trash2,
  Unlock,
} from 'lucide-react';
import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  JobInput,
  MachineConfig,
  OptimizationResult,
  ValidationIssue,
} from '@/types/energyshift';
import { formatKwh } from './uiHelpers';

export interface JobsEditorProps {
  jobs: JobInput[];
  machine: MachineConfig;
  result: OptimizationResult;
  scheduler: SchedulerModuleContract;
  selectedJobId: string | null;
  onSelectJob: (jobId: string | null) => void;
  onUpdateJobs: (nextJobs: JobInput[]) => void;
}

function generateUniqueJobId(existingJobs: JobInput[], basePrefix = 'JOB'): string {
  const existing = new Set(existingJobs.map((j) => j.id.trim().toUpperCase()));
  for (let i = existingJobs.length + 1; i < existingJobs.length + 500; i += 1) {
    const candidate = `${basePrefix}-${String(i).padStart(2, '0')}`;
    if (!existing.has(candidate.toUpperCase())) {
      return candidate;
    }
  }
  return `${basePrefix}-${Date.now().toString().slice(-4)}`;
}

export function JobsEditor({
  jobs,
  machine,
  result,
  scheduler,
  selectedJobId,
  onSelectJob,
  onUpdateJobs,
}: JobsEditorProps) {
  const horizon = machine.horizonSlots;
  const [showAddForm, setShowAddForm] = useState(false);
  const [viewMode, setViewMode] = useState<'table' | 'cards'>('table');
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setViewMode('cards');
    }
  }, []);

  const toggleCardExpanded = (key: string) => {
    setExpandedCards((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const [newJob, setNewJob] = useState<JobInput>(() => ({
    id: generateUniqueJobId(jobs),
    name: 'New Production Batch',
    duration: Math.min(2, Math.max(1, horizon)),
    energyPerSlot: 40,
    earliestStart: 0,
    dueTime: horizon,
    locked: false,
    started: false,
    fixedStartSlot: null,
  }));

  const duplicateIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const job of jobs) {
      const key = job.id.trim().toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [key, count] of counts.entries()) {
      if (count > 1) dups.add(key);
    }
    return dups;
  }, [jobs]);

  const resolveAutoFixedStart = (job: JobInput): number => {
    if (job.fixedStartSlot !== null && Number.isFinite(job.fixedStartSlot)) {
      return job.fixedStartSlot;
    }
    const proposed = result.proposed?.placements.find(
      (p) => p.jobId === job.id
    );
    if (proposed) return proposed.startSlot;

    const baseline = result.baseline?.placements.find(
      (p) => p.jobId === job.id
    );
    if (baseline) return baseline.startSlot;

    return Math.max(0, Math.min(horizon - 1, job.earliestStart));
  };

  const updateJobAt = (index: number, patch: Partial<JobInput>) => {
    const target = jobs[index];
    if (!target) return;
    const oldId = target.id;
    const updated = { ...target, ...patch };
    const nextJobs = jobs.map((j, idx) => (idx === index ? updated : j));
    onUpdateJobs(nextJobs);
    if (patch.id && oldId === selectedJobId) {
      onSelectJob(patch.id);
    }
  };

  const handleToggleLock = (index: number) => {
    const job = jobs[index];
    if (!job) return;
    const nextLocked = !job.locked;
    const nextFixedStart =
      nextLocked || job.started ? resolveAutoFixedStart(job) : null;
    updateJobAt(index, {
      locked: nextLocked,
      fixedStartSlot: nextFixedStart,
    });
  };

  const handleToggleStarted = (index: number) => {
    const job = jobs[index];
    if (!job) return;
    const nextStarted = !job.started;
    const nextFixedStart =
      job.locked || nextStarted ? resolveAutoFixedStart(job) : null;
    updateJobAt(index, {
      started: nextStarted,
      fixedStartSlot: nextFixedStart,
    });
  };

  const handleDuplicate = (index: number) => {
    const source = jobs[index];
    if (!source) return;
    const copyId = generateUniqueJobId(jobs, source.id.replace(/-\d+$/, '') || 'JOB');
    const duplicated: JobInput = {
      ...source,
      id: copyId,
      name: `${source.name} (Copy)`,
      locked: false,
      started: false,
      fixedStartSlot: null,
    };
    const nextJobs = [
      ...jobs.slice(0, index + 1),
      duplicated,
      ...jobs.slice(index + 1),
    ];
    onUpdateJobs(nextJobs);
    onSelectJob(duplicated.id);
  };

  const handleDelete = (index: number) => {
    const removed = jobs[index];
    const nextJobs = jobs.filter((_, idx) => idx !== index);
    onUpdateJobs(nextJobs);
    if (removed && removed.id === selectedJobId) {
      onSelectJob(null);
    }
  };

  const newJobIssues = useMemo(() => {
    const issues: ValidationIssue[] = [
      ...scheduler.validateJobInput(newJob, horizon),
    ];
    if (
      jobs.some(
        (j) => j.id.trim().toLowerCase() === newJob.id.trim().toLowerCase()
      )
    ) {
      issues.push({
        field: 'id',
        jobId: newJob.id,
        message: `Job ID "${newJob.id}" already exists in the queue.`,
      });
    }
    return issues;
  }, [scheduler, newJob, horizon, jobs]);

  const handleAddJobSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (newJobIssues.length > 0) return;
    const created: JobInput = {
      ...newJob,
      id: newJob.id.trim(),
      name: newJob.name.trim() || newJob.id.trim(),
      fixedStartSlot:
        newJob.locked || newJob.started
          ? newJob.fixedStartSlot ?? newJob.earliestStart
          : null,
    };
    const nextJobs = [...jobs, created];
    onUpdateJobs(nextJobs);
    onSelectJob(created.id);
    setNewJob({
      id: generateUniqueJobId(nextJobs),
      name: 'New Production Batch',
      duration: Math.min(2, Math.max(1, horizon)),
      energyPerSlot: 40,
      earliestStart: 0,
      dueTime: horizon,
      locked: false,
      started: false,
      fixedStartSlot: null,
    });
    setShowAddForm(false);
  };

  const totalKwh = jobs.reduce(
    (sum, j) => sum + Math.max(0, j.duration) * Math.max(0, j.energyPerSlot),
    0
  );

  return (
    <section
      aria-label="Production jobs queue editor"
      className="rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      {/* Header */}
      <div className="flex flex-col gap-2 border-b border-slate-200 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Production Jobs Queue ({jobs.length} jobs · {formatKwh(totalKwh)}{' '}
            kWh total)
          </h2>
          <p className="text-xs text-slate-500">
            Adjust job durations, release/due slots, or toggle Lock / Started to
            pin active machine operations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <div
            role="group"
            aria-label="Jobs view mode"
            className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5"
          >
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              aria-pressed={viewMode === 'cards'}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                viewMode === 'cards'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
              Cards
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              aria-pressed={viewMode === 'table'}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                viewMode === 'table'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
              Table
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!showAddForm) {
                setNewJob((prev) => ({
                  ...prev,
                  id: generateUniqueJobId(jobs),
                  dueTime: Math.min(horizon, Math.max(1, prev.dueTime || horizon)),
                }));
              }
              setShowAddForm((v) => !v);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            {showAddForm ? 'Close Add Form' : 'Add New Job'}
          </button>
        </div>
      </div>

      {/* Add New Job Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddJobSubmit}
          className="border-b border-slate-200 bg-slate-50/80 p-4"
        >
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
              Add New Job to Scenario
            </h3>
            <span className="text-[11px] text-slate-500 tabular-nums">
              Valid slot bounds: 0 to {horizon}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            <div>
              <label
                htmlFor="new-job-id"
                className="block text-[11px] font-medium text-slate-700"
              >
                Job ID
              </label>
              <input
                id="new-job-id"
                type="text"
                value={newJob.id}
                onChange={(e) => setNewJob({ ...newJob, id: e.target.value })}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
                required
              />
            </div>

            <div className="col-span-1 sm:col-span-2">
              <label
                htmlFor="new-job-name"
                className="block text-[11px] font-medium text-slate-700"
              >
                Job Name
              </label>
              <input
                id="new-job-name"
                type="text"
                value={newJob.name}
                onChange={(e) => setNewJob({ ...newJob, name: e.target.value })}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
                required
              />
            </div>

            <div>
              <label
                htmlFor="new-job-dur"
                className="block text-[11px] font-medium text-slate-700"
              >
                Duration (slots)
              </label>
              <input
                id="new-job-dur"
                type="number"
                min={1}
                max={horizon}
                value={newJob.duration}
                onChange={(e) =>
                  setNewJob({
                    ...newJob,
                    duration: Math.max(1, Number.parseInt(e.target.value || '1', 10)),
                  })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="new-job-kwh"
                className="block text-[11px] font-medium text-slate-700"
              >
                kWh / slot
              </label>
              <input
                id="new-job-kwh"
                name="new-job-kwh"
                type="number"
                min={0}
                step="any"
                value={newJob.energyPerSlot}
                onChange={(e) =>
                  setNewJob({
                    ...newJob,
                    energyPerSlot: Number.parseFloat(e.target.value || '0'),
                  })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="new-job-earliest"
                className="block text-[11px] font-medium text-slate-700"
              >
                Earliest ({scheduler.formatSlotTime(newJob.earliestStart, machine)})
              </label>
              <input
                id="new-job-earliest"
                type="number"
                min={0}
                max={horizon - 1}
                value={newJob.earliestStart}
                onChange={(e) =>
                  setNewJob({
                    ...newJob,
                    earliestStart: Number.parseInt(e.target.value || '0', 10),
                  })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="new-job-due"
                className="block text-[11px] font-medium text-slate-700"
              >
                Due ({scheduler.formatSlotTime(newJob.dueTime, machine)})
              </label>
              <input
                id="new-job-due"
                type="number"
                min={1}
                max={horizon}
                value={newJob.dueTime}
                onChange={(e) =>
                  setNewJob({
                    ...newJob,
                    dueTime: Number.parseInt(e.target.value || String(horizon), 10),
                  })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-col justify-end">
              <div className="flex items-center gap-2 pb-1">
                <label htmlFor="new-job-locked" className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700">
                  <input
                    id="new-job-locked"
                    name="new-job-locked"
                    type="checkbox"
                    checked={newJob.locked}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setNewJob({
                        ...newJob,
                        locked: checked,
                        fixedStartSlot:
                          checked || newJob.started
                            ? newJob.fixedStartSlot ?? newJob.earliestStart
                            : null,
                      });
                    }}
                    className="rounded border-slate-300 text-slate-900"
                  />
                  Lock
                </label>
                <label htmlFor="new-job-started" className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700">
                  <input
                    id="new-job-started"
                    name="new-job-started"
                    type="checkbox"
                    checked={newJob.started}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setNewJob({
                        ...newJob,
                        started: checked,
                        fixedStartSlot:
                          newJob.locked || checked
                            ? newJob.fixedStartSlot ?? newJob.earliestStart
                            : null,
                      });
                    }}
                    className="rounded border-slate-300 text-slate-900"
                  />
                  Started
                </label>
              </div>
              {(newJob.locked || newJob.started) && (
                <input
                  id="new-job-fixed-start"
                  name="new-job-fixed-start"
                  type="number"
                  aria-label="New job fixed start slot"
                  min={0}
                  max={horizon - 1}
                  value={newJob.fixedStartSlot ?? newJob.earliestStart}
                  onChange={(e) =>
                    setNewJob({
                      ...newJob,
                      fixedStartSlot: Number.parseInt(e.target.value || '0', 10),
                    })
                  }
                  placeholder="Start slot"
                  className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-xs tabular-nums"
                />
              )}
            </div>
          </div>

          {newJobIssues.length > 0 && (
            <div className="mt-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {newJobIssues.map((issue, idx) => (
                <div key={`new-issue-${idx}`} className="flex items-center gap-1.5">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{issue.message}</span>
                </div>
              ))}
            </div>
          )}

          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={newJobIssues.length > 0}
              className="rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              Confirm Add Job
            </button>
          </div>
        </form>
      )}

      {/* Jobs Queue View: Cards (mobile-friendly) or Table (desktop inline) */}
      {viewMode === 'cards' ? (
        <div className="space-y-3 p-4">
          {jobs.map((job, index) => {
            const issues = scheduler.validateJobInput(job, horizon);
            if (duplicateIds.has(job.id.trim().toLowerCase())) {
              issues.push({
                field: 'id',
                jobId: job.id,
                message: `Duplicate Job ID "${job.id}" — IDs must be unique.`,
              });
            }

            const isFixed = job.locked || job.started;
            const isSelected = selectedJobId === job.id;
            const cardKey = `card-${index}-${job.id}`;
            const isCardExpanded =
              expandedCards[cardKey] ?? (isSelected || issues.length > 0);
            const proposedPlacement = result.proposed?.placements.find(
              (p) => p.jobId === job.id
            );

            return (
              <div
                key={`mobile-job-${index}`}
                className={`rounded-xl border p-3 transition ${
                  isSelected
                    ? 'border-sky-400 bg-sky-50/40'
                    : issues.length > 0
                      ? 'border-rose-300 bg-rose-50/40'
                      : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-900">
                        {job.id}
                      </span>
                      {job.started && (
                        <span className="rounded bg-indigo-700 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">
                          Started
                        </span>
                      )}
                      {job.locked && !job.started && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">
                          Locked
                        </span>
                      )}
                    </div>
                    <div className="mt-1 truncate text-xs font-semibold text-slate-900">
                      {job.name}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600 tabular-nums">
                      <span>
                        {job.duration} slot{job.duration === 1 ? '' : 's'} · {job.energyPerSlot} kWh/slot
                      </span>
                      <span>
                        Window:{' '}
                        {Number.isFinite(job.earliestStart) &&
                        job.earliestStart >= 0 &&
                        job.earliestStart <= horizon
                          ? scheduler.formatSlotTime(job.earliestStart, machine)
                          : 'Invalid'}
                        –
                        {Number.isFinite(job.dueTime) &&
                        job.dueTime >= 0 &&
                        job.dueTime <= horizon
                          ? scheduler.formatSlotTime(job.dueTime, machine)
                          : 'Invalid'}
                      </span>
                      {proposedPlacement && (
                        <span className="font-medium text-sky-900">
                          Proposed:{' '}
                          {scheduler.formatSlotRange(
                            proposedPlacement.startSlot,
                            proposedPlacement.endSlot,
                            machine
                          )}
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleCardExpanded(cardKey)}
                    aria-expanded={isCardExpanded}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    {isCardExpanded ? (
                      <>
                        Done <ChevronUp className="h-3 w-3" aria-hidden="true" />
                      </>
                    ) : (
                      <>
                        Edit <ChevronDown className="h-3 w-3" aria-hidden="true" />
                      </>
                    )}
                  </button>
                </div>

                {isCardExpanded && (
                  <div className="mt-3 space-y-3 border-t border-slate-200 pt-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label
                          htmlFor={`card-job-${index}-id`}
                          className="block text-[10px] font-semibold text-slate-600"
                        >
                          Job ID
                        </label>
                        <input
                          id={`card-job-${index}-id`}
                          type="text"
                          value={job.id}
                          onChange={(e) =>
                            updateJobAt(index, { id: e.target.value })
                          }
                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs font-semibold text-slate-900"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`card-job-${index}-name`}
                          className="block text-[10px] font-semibold text-slate-600"
                        >
                          Operation Name
                        </label>
                        <input
                          id={`card-job-${index}-name`}
                          type="text"
                          value={job.name}
                          onChange={(e) =>
                            updateJobAt(index, { name: e.target.value })
                          }
                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`card-job-${index}-duration`}
                          className="block text-[10px] font-semibold text-slate-600"
                        >
                          Duration (slots)
                        </label>
                        <input
                          id={`card-job-${index}-duration`}
                          type="number"
                          min={1}
                          max={horizon}
                          value={job.duration}
                          onChange={(e) =>
                            updateJobAt(index, {
                              duration: Number.parseInt(e.target.value || '1', 10),
                            })
                          }
                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`card-job-${index}-kwh`}
                          className="block text-[10px] font-semibold text-slate-600"
                        >
                          kWh / Slot
                        </label>
                        <input
                          id={`card-job-${index}-kwh`}
                          type="number"
                          min={0}
                          step="any"
                          value={job.energyPerSlot}
                          onChange={(e) =>
                            updateJobAt(index, {
                              energyPerSlot: Number.parseFloat(e.target.value || '0'),
                            })
                          }
                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`card-job-${index}-earliest`}
                          className="block text-[10px] font-semibold text-slate-600"
                        >
                          Earliest Start
                        </label>
                        <input
                          id={`card-job-${index}-earliest`}
                          type="number"
                          min={0}
                          max={horizon - 1}
                          value={job.earliestStart}
                          onChange={(e) =>
                            updateJobAt(index, {
                              earliestStart: Number.parseInt(e.target.value || '0', 10),
                            })
                          }
                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`card-job-${index}-due`}
                          className="block text-[10px] font-semibold text-slate-600"
                        >
                          Due By (Excl.)
                        </label>
                        <input
                          id={`card-job-${index}-due`}
                          type="number"
                          min={1}
                          max={horizon}
                          value={job.dueTime}
                          onChange={(e) =>
                            updateJobAt(index, {
                              dueTime: Number.parseInt(e.target.value || '1', 10),
                            })
                          }
                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleToggleLock(index)}
                          aria-pressed={job.locked}
                          className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold ${
                            job.locked
                              ? 'border-slate-800 bg-slate-800 text-white'
                              : 'border-slate-300 bg-white text-slate-700'
                          }`}
                        >
                          {job.locked ? (
                            <Lock className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <Unlock className="h-3 w-3" aria-hidden="true" />
                          )}
                          Lock
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleStarted(index)}
                          aria-pressed={job.started}
                          className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold ${
                            job.started
                              ? 'border-indigo-700 bg-indigo-700 text-white'
                              : 'border-slate-300 bg-white text-slate-700'
                          }`}
                        >
                          <Play className="h-3 w-3" aria-hidden="true" />
                          Started
                        </button>
                        {isFixed && (
                          <div className="flex items-center gap-1">
                            <label
                              htmlFor={`card-job-${index}-fixed`}
                              className="text-[10px] font-semibold text-slate-600"
                            >
                              Slot:
                            </label>
                            <input
                              id={`card-job-${index}-fixed`}
                              type="number"
                              min={0}
                              max={horizon - 1}
                              value={job.fixedStartSlot ?? 0}
                              onChange={(e) =>
                                updateJobAt(index, {
                                  fixedStartSlot: Number.parseInt(
                                    e.target.value || '0',
                                    10
                                  ),
                                })
                              }
                              className="w-14 rounded border border-slate-400 bg-white px-1.5 py-0.5 text-xs font-semibold tabular-nums"
                            />
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            onSelectJob(isSelected ? null : job.id)
                          }
                          aria-label={`Highlight ${job.id} on timeline`}
                          className={`rounded border p-1.5 ${
                            isSelected
                              ? 'border-sky-500 bg-sky-100 text-sky-900'
                              : 'border-slate-200 bg-white text-slate-700'
                          }`}
                        >
                          <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDuplicate(index)}
                          aria-label={`Duplicate job ${job.id}`}
                          className="rounded border border-slate-200 bg-white p-1.5 text-slate-700"
                        >
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(index)}
                          aria-label={`Delete job ${job.id}`}
                          className="rounded border border-slate-200 bg-white p-1.5 text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {issues.length > 0 && (
                  <div className="mt-2 rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-900">
                    {issues.map((issue, iIdx) => (
                      <div key={`card-val-${job.id}-${iIdx}`} className="flex items-center gap-1">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-700" aria-hidden="true" />
                        <span>{issue.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {jobs.length === 0 && (
            <div className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center text-xs text-slate-600">
              No jobs in queue. Click <strong>Add New Job</strong>, <strong>Import CSV</strong>, or ask the{' '}
              <strong>Scenario Copilot</strong> to add jobs.
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <th className="px-3 py-2.5">Job ID</th>
                <th className="px-3 py-2.5">Operation Name</th>
                <th className="px-3 py-2.5">Duration</th>
                <th className="px-3 py-2.5">kWh / Slot</th>
                <th className="px-3 py-2.5">Earliest Start</th>
                <th className="px-3 py-2.5">Due By (Excl.)</th>
                <th className="px-3 py-2.5">Pin State</th>
                <th className="px-3 py-2.5">Fixed Start</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {jobs.map((job, index) => {
                const issues = scheduler.validateJobInput(job, horizon);
                if (duplicateIds.has(job.id.trim().toLowerCase())) {
                  issues.push({
                    field: 'id',
                    jobId: job.id,
                    message: `Duplicate Job ID "${job.id}" — IDs must be unique.`,
                  });
                }

                const isFixed = job.locked || job.started;
                const isSelected = selectedJobId === job.id;
                const proposedPlacement = result.proposed?.placements.find(
                  (p) => p.jobId === job.id
                );

                return (
                  <React.Fragment key={`row-${index}`}>
                    <tr
                      className={`transition ${
                        isSelected
                          ? 'bg-sky-50/50'
                          : issues.length > 0
                            ? 'bg-rose-50/30'
                            : 'hover:bg-slate-50/70'
                      }`}
                    >
                      {/* ID */}
                      <td className="px-3 py-2.5 align-top">
                        <input
                          id={`job-${index}-id`}
                          name={`job-${index}-id`}
                          type="text"
                          aria-label={`Job ID for row ${index + 1}`}
                          value={job.id}
                          onChange={(e) =>
                            updateJobAt(index, { id: e.target.value })
                          }
                          className="w-20 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs font-semibold text-slate-900 focus:border-sky-500 focus:outline-none"
                        />
                      </td>

                      {/* Name */}
                      <td className="px-3 py-2.5 align-top">
                        <input
                          id={`job-${index}-name`}
                          name={`job-${index}-name`}
                          type="text"
                          aria-label={`Job name for ${job.id}`}
                          value={job.name}
                          onChange={(e) =>
                            updateJobAt(index, { name: e.target.value })
                          }
                          className="w-40 min-w-[140px] rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 focus:border-sky-500 focus:outline-none sm:w-48"
                        />
                        {proposedPlacement && (
                          <div className="mt-1 text-[10px] text-slate-600 tabular-nums">
                            Proposed:{' '}
                            {scheduler.formatSlotRange(
                              proposedPlacement.startSlot,
                              proposedPlacement.endSlot,
                              machine
                            )}
                          </div>
                        )}
                      </td>

                      {/* Duration */}
                      <td className="px-3 py-2.5 align-top">
                        <input
                          id={`job-${index}-duration`}
                          name={`job-${index}-duration`}
                          type="number"
                          aria-label={`Duration in slots for ${job.id}`}
                          min={1}
                          max={horizon}
                          value={job.duration}
                          onChange={(e) =>
                            updateJobAt(index, {
                              duration: Number.parseInt(e.target.value || '1', 10),
                            })
                          }
                          className="w-16 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
                        />
                        <div className="mt-1 text-[10px] text-slate-600 tabular-nums">
                          {formatKwh(
                            Math.max(0, job.duration) *
                              Math.max(0, job.energyPerSlot)
                          )}{' '}
                          kWh
                        </div>
                      </td>

                      {/* Energy Per Slot */}
                      <td className="px-3 py-2.5 align-top">
                        <input
                          id={`job-${index}-kwh`}
                          name={`job-${index}-kwh`}
                          type="number"
                          aria-label={`Energy kWh per slot for ${job.id}`}
                          min={0}
                          step="any"
                          value={job.energyPerSlot}
                          onChange={(e) =>
                            updateJobAt(index, {
                              energyPerSlot: Number.parseFloat(e.target.value || '0'),
                            })
                          }
                          className="w-20 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
                        />
                      </td>

                      {/* Earliest Start */}
                      <td className="px-3 py-2.5 align-top">
                        <input
                          id={`job-${index}-earliest`}
                          name={`job-${index}-earliest`}
                          type="number"
                          aria-label={`Earliest start slot for ${job.id}`}
                          min={0}
                          max={horizon - 1}
                          value={job.earliestStart}
                          onChange={(e) =>
                            updateJobAt(index, {
                              earliestStart: Number.parseInt(
                                e.target.value || '0',
                                10
                              ),
                            })
                          }
                          className="w-16 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
                        />
                        <div className="mt-1 text-[10px] text-slate-600 tabular-nums">
                          {Number.isFinite(job.earliestStart) &&
                          job.earliestStart >= 0 &&
                          job.earliestStart <= horizon
                            ? scheduler.formatSlotTime(job.earliestStart, machine)
                            : 'Invalid'}
                        </div>
                      </td>

                      {/* Due Time */}
                      <td className="px-3 py-2.5 align-top">
                        <input
                          id={`job-${index}-due`}
                          name={`job-${index}-due`}
                          type="number"
                          aria-label={`Due slot for ${job.id}`}
                          min={1}
                          max={horizon}
                          value={job.dueTime}
                          onChange={(e) =>
                            updateJobAt(index, {
                              dueTime: Number.parseInt(e.target.value || '1', 10),
                            })
                          }
                          className="w-16 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
                        />
                        <div className="mt-1 text-[10px] text-slate-600 tabular-nums">
                          {Number.isFinite(job.dueTime) &&
                          job.dueTime >= 0 &&
                          job.dueTime <= horizon
                            ? scheduler.formatSlotTime(job.dueTime, machine)
                            : 'Invalid'}
                        </div>
                      </td>

                      {/* Lock & Started Toggles */}
                      <td className="px-3 py-2.5 align-top">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleToggleLock(index)}
                            aria-pressed={job.locked}
                            title={
                              job.locked
                                ? 'Unlock job so optimizer can shift it'
                                : 'Lock job at its current start slot'
                            }
                            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold transition ${
                              job.locked
                                ? 'border-slate-800 bg-slate-800 text-white'
                                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                            }`}
                          >
                            {job.locked ? (
                              <Lock className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <Unlock className="h-3 w-3" aria-hidden="true" />
                            )}
                            Lock
                          </button>

                          <button
                            type="button"
                            onClick={() => handleToggleStarted(index)}
                            aria-pressed={job.started}
                            title={
                              job.started
                                ? 'Mark job as not started'
                                : 'Mark job as already started on machine'
                            }
                            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold transition ${
                              job.started
                                ? 'border-indigo-700 bg-indigo-700 text-white'
                                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                            }`}
                          >
                            <Play className="h-3 w-3" aria-hidden="true" />
                            Started
                          </button>
                        </div>
                      </td>

                      {/* Fixed Start Slot */}
                      <td className="px-3 py-2.5 align-top">
                        {isFixed ? (
                          <div>
                            <input
                              id={`job-${index}-fixed-start`}
                              name={`job-${index}-fixed-start`}
                              type="number"
                              aria-label={`Fixed start slot for ${job.id}`}
                              min={0}
                              max={horizon - 1}
                              value={job.fixedStartSlot ?? 0}
                              onChange={(e) =>
                                updateJobAt(index, {
                                  fixedStartSlot: Number.parseInt(
                                    e.target.value || '0',
                                    10
                                  ),
                                })
                              }
                              className="w-16 rounded border border-slate-400 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
                            />
                            <div className="mt-1 text-[10px] text-slate-600 tabular-nums">
                              {job.fixedStartSlot !== null &&
                              job.fixedStartSlot >= 0 &&
                              job.fixedStartSlot < horizon
                                ? scheduler.formatSlotTime(
                                    job.fixedStartSlot,
                                    machine
                                  )
                                : 'Invalid'}
                            </div>
                          </div>
                        ) : (
                          <span className="inline-block py-1 text-[11px] text-slate-600">
                            Flexible
                          </span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="px-3 py-2.5 text-right align-top">
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              onSelectJob(isSelected ? null : job.id)
                            }
                            aria-label={`Highlight ${job.id} on timeline`}
                            title="Highlight on timeline"
                            className={`rounded border p-1.5 transition ${
                              isSelected
                                ? 'border-sky-500 bg-sky-100 text-sky-800'
                                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDuplicate(index)}
                            aria-label={`Duplicate job ${job.id}`}
                            title="Duplicate job"
                            className="rounded border border-slate-200 bg-white p-1.5 text-slate-600 transition hover:bg-slate-100"
                          >
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(index)}
                            aria-label={`Delete job ${job.id}`}
                            title="Delete job"
                            className="rounded border border-slate-200 bg-white p-1.5 text-rose-600 transition hover:border-rose-200 hover:bg-rose-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>

                    {/* Inline Validation Row */}
                    {issues.length > 0 && (
                      <tr className="bg-rose-50/70">
                        <td colSpan={9} className="px-3 py-1.5 text-[11px] text-rose-800">
                          <div className="flex flex-wrap items-center gap-3">
                            {issues.map((issue, iIdx) => (
                              <span
                                key={`job-val-${job.id}-${iIdx}`}
                                className="inline-flex items-center gap-1 font-medium"
                              >
                                <AlertCircle
                                  className="h-3.5 w-3.5 shrink-0 text-rose-600"
                                  aria-hidden="true"
                                />
                                {issue.message}
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}

              {jobs.length === 0 && (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-8 text-center text-xs text-slate-600"
                  >
                    No jobs in queue. Click <strong>Add New Job</strong>,{' '}
                    <strong>Import CSV</strong>, or <strong>AI Draft Job</strong>{' '}
                    to populate jobs.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
