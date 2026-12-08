'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Upload,
  X,
} from 'lucide-react';
import type { DataModuleContract } from '@/lib/contracts';
import type { JobInput, ScenarioData, TariffSlot } from '@/types/energyshift';
import { triggerBrowserDownload } from './uiHelpers';

export interface CsvModalProps {
  isOpen: boolean;
  onClose: () => void;
  scenario: ScenarioData;
  data: DataModuleContract;
  onApplyJobs: (jobs: JobInput[], clearSampleFlag: boolean) => void;
  onApplyTariffs: (tariffs: TariffSlot[], clearSampleFlag: boolean) => void;
}

export function CsvModal({
  isOpen,
  onClose,
  scenario,
  data,
  onApplyJobs,
  onApplyTariffs,
}: CsvModalProps) {
  const [tab, setTab] = useState<'jobs' | 'tariffs'>('jobs');
  const [jobsCsvText, setJobsCsvText] = useState('');
  const [tariffsCsvText, setTariffsCsvText] = useState('');
  const [clearSampleFlag, setClearSampleFlag] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const activeText = tab === 'jobs' ? jobsCsvText : tariffsCsvText;
  const setActiveText = tab === 'jobs' ? setJobsCsvText : setTariffsCsvText;

  const jobsParseResult = useMemo(() => {
    if (!jobsCsvText.trim()) return null;
    return data.parseJobsCsv(jobsCsvText, scenario.machine.horizonSlots);
  }, [data, jobsCsvText, scenario.machine.horizonSlots]);

  const tariffsParseResult = useMemo(() => {
    if (!tariffsCsvText.trim()) return null;
    return data.parseTariffsCsv(tariffsCsvText, scenario.machine.horizonSlots);
  }, [data, tariffsCsvText, scenario.machine.horizonSlots]);

  const activeParseResult = tab === 'jobs' ? jobsParseResult : tariffsParseResult;

  if (!isOpen) return null;

  const handleDownloadTemplate = () => {
    if (tab === 'jobs') {
      const csv = data.exportJobsCsvTemplate(scenario.jobs);
      triggerBrowserDownload(
        `energyshift-jobs-${scenario.id}.csv`,
        csv,
        'text/csv;charset=utf-8'
      );
    } else {
      const csv = data.exportTariffsCsvTemplate(scenario.tariffs);
      triggerBrowserDownload(
        `energyshift-tariffs-${scenario.id}.csv`,
        csv,
        'text/csv;charset=utf-8'
      );
    }
  };

  const handleLoadCurrentIntoTextarea = () => {
    if (tab === 'jobs') {
      setJobsCsvText(data.exportJobsCsvTemplate(scenario.jobs));
    } else {
      setTariffsCsvText(data.exportTariffsCsvTemplate(scenario.tariffs));
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setActiveText(text);
    e.target.value = '';
  };

  const canApply =
    activeParseResult !== null &&
    activeParseResult.ok &&
    activeParseResult.rows.length > 0;

  const handleApply = () => {
    if (!canApply) return;
    if (tab === 'jobs' && jobsParseResult?.ok) {
      onApplyJobs(jobsParseResult.rows, clearSampleFlag);
      onClose();
    } else if (tab === 'tariffs' && tariffsParseResult?.ok) {
      onApplyTariffs(tariffsParseResult.rows, clearSampleFlag);
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="csv-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-sky-700" aria-hidden="true" />
            <div>
              <h2
                id="csv-modal-title"
                className="text-base font-semibold text-slate-900"
              >
                Import Jobs or Tariffs CSV
              </h2>
              <p className="text-xs text-slate-500">
                Upload a `.csv` file or paste CSV rows with live schema
                validation against {scenario.machine.horizonSlots} horizon slots.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close CSV import modal"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-2.5">
          <div role="tablist" className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'jobs'}
              onClick={() => setTab('jobs')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                tab === 'jobs'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Import Jobs CSV
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'tariffs'}
              onClick={() => setTab('tariffs')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                tab === 'tariffs'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Import Tariffs CSV
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadCurrentIntoTextarea}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Load Current into Editor
            </button>
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download Current CSV / Template
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* File Upload & Paste Textarea */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <label htmlFor="csv-file-upload" className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-sky-400 bg-sky-50/70 px-3.5 py-2 text-xs font-semibold text-sky-900 hover:bg-sky-100/70">
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>Choose .csv file</span>
              <input
                id="csv-file-upload"
                name="csv-file-upload"
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>
            <span className="text-[11px] text-slate-500">
              Or paste raw CSV text directly below.
            </span>
          </div>

          <div>
            <label
              htmlFor="csv-paste-input"
              className="block text-xs font-semibold text-slate-700"
            >
              {tab === 'jobs' ? 'Jobs CSV Content' : 'Tariffs CSV Content'}
            </label>
            <textarea
              id="csv-paste-input"
              rows={7}
              value={activeText}
              onChange={(e) => setActiveText(e.target.value)}
              placeholder={
                tab === 'jobs'
                  ? 'Paste Jobs CSV rows here (download template above to see exact headers)...'
                  : 'Paste Tariffs CSV rows here (download template above to see exact headers)...'
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-900 focus:border-sky-500 focus:bg-white focus:outline-none"
            />
          </div>

          {/* Live Validation Output */}
          {activeParseResult && (
            <div className="space-y-2.5">
              <div
                className={`flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
                  activeParseResult.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-900'
                }`}
              >
                {activeParseResult.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
                )}
                <span>
                  {activeParseResult.ok
                    ? `Validation passed: ${activeParseResult.rows.length} valid ${
                        tab === 'jobs' ? 'job' : 'tariff slot'
                      } row(s) ready to apply.`
                    : `Validation failed: ${activeParseResult.errors.length} error(s) found.`}
                </span>
              </div>

              {activeParseResult.errors.length > 0 && (
                <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-900">
                  <div className="font-semibold">Errors (must fix before applying):</div>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4">
                    {activeParseResult.errors.map((err, idx) => (
                      <li key={`csv-err-${idx}`}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {activeParseResult.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-950">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                    Warnings ({activeParseResult.warnings.length}):
                  </div>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4">
                    {activeParseResult.warnings.map((warn, idx) => (
                      <li key={`csv-warn-${idx}`}>{warn}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Optional custom plant data checkbox */}
          <label htmlFor="csv-clear-sample-flag" className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
            <input
              id="csv-clear-sample-flag"
              name="csv-clear-sample-flag"
              type="checkbox"
              checked={clearSampleFlag}
              onChange={(e) => setClearSampleFlag(e.target.checked)}
              className="rounded border-slate-300 text-slate-900"
            />
            <span>
              Mark scenario as custom plant data (removes{' '}
              <strong>SAMPLE DATA</strong> badge after applying)
            </span>
          </label>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={!canApply}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            Apply Imported Data
          </button>
        </div>
      </div>
    </div>
  );
}
