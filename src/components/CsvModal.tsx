'use client';

import React, { useMemo, useRef, useState } from 'react';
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
import { useDialogFocusTrap } from './useDialogFocusTrap';

export interface CsvModalProps {
  isOpen: boolean;
  onClose: () => void;
  scenario: ScenarioData;
  data: DataModuleContract;
  onApplyJobs: (jobs: JobInput[], clearSampleFlag: boolean) => void;
  onApplyTariffs: (tariffs: TariffSlot[], clearSampleFlag: boolean) => void;
}

const MAX_CSV_FILE_BYTES = 2 * 1024 * 1024;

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
  const [fileError, setFileError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocusTrap(isOpen, dialogRef, onClose, closeButtonRef);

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
    setFileError(null);
    if (file.size > MAX_CSV_FILE_BYTES) {
      setFileError(
        `Selected file exceeds the 2 MB CSV limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`
      );
      e.target.value = '';
      return;
    }
    try {
      const text = await file.text();
      setActiveText(text);
    } catch {
      setFileError('Unable to read the selected CSV file.');
    } finally {
      e.target.value = '';
    }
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
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="csv-modal-title"
        aria-describedby="csv-modal-desc"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 shrink-0 text-sky-700" aria-hidden="true" />
            <div>
              <h2
                id="csv-modal-title"
                className="text-base font-semibold text-slate-900"
              >
                Import Jobs or Tariffs CSV
              </h2>
              <p id="csv-modal-desc" className="text-xs text-slate-600">
                Upload a <code>.csv</code> file or paste CSV rows with live schema
                validation against {scenario.machine.horizonSlots} horizon slots.
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close CSV import modal"
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-2.5">
          <div
            role="tablist"
            aria-label="CSV import data type"
            className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5"
          >
            <button
              id="csv-tab-jobs"
              type="button"
              role="tab"
              aria-selected={tab === 'jobs'}
              aria-controls="csv-tabpanel"
              onClick={() => setTab('jobs')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                tab === 'jobs'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:text-slate-950'
              }`}
            >
              Import Jobs CSV
            </button>
            <button
              id="csv-tab-tariffs"
              type="button"
              role="tab"
              aria-selected={tab === 'tariffs'}
              aria-controls="csv-tabpanel"
              onClick={() => setTab('tariffs')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                tab === 'tariffs'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:text-slate-950'
              }`}
            >
              Import Tariffs CSV
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadCurrentIntoTextarea}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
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
        <div
          id="csv-tabpanel"
          role="tabpanel"
          aria-labelledby={tab === 'jobs' ? 'csv-tab-jobs' : 'csv-tab-tariffs'}
          className="flex-1 space-y-4 overflow-y-auto p-5"
        >
          {/* File Upload & Paste Textarea */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <label
              htmlFor="csv-file-upload"
              className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-sky-500 bg-sky-50 px-3.5 py-2 text-xs font-semibold text-sky-950 focus-within:ring-2 focus-within:ring-sky-600 hover:bg-sky-100"
            >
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
            <span className="text-[11px] text-slate-600">
              Or paste raw CSV text directly below (max 2 MB upload).
            </span>
          </div>

          {fileError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{fileError}</span>
            </div>
          )}

          <div>
            <label
              htmlFor="csv-paste-input"
              className="block text-xs font-semibold text-slate-800"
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
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:ring-2 focus:ring-sky-600/20"
            />
          </div>

          {/* Live Validation Output */}
          {activeParseResult && (
            <div className="space-y-2.5" role="status" aria-live="polite">
              <div
                className={`flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
                  activeParseResult.ok
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                    : 'border-rose-300 bg-rose-50 text-rose-950'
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
                <div className="rounded-lg border border-rose-300 bg-rose-50/80 p-3 text-xs text-rose-950">
                  <div className="font-semibold">Errors (must fix before applying):</div>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4">
                    {activeParseResult.errors.map((err, idx) => (
                      <li key={`csv-err-${idx}`}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {activeParseResult.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-800" aria-hidden="true" />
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
          <label
            htmlFor="csv-clear-sample-flag"
            className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
          >
            <input
              id="csv-clear-sample-flag"
              name="csv-clear-sample-flag"
              type="checkbox"
              checked={clearSampleFlag}
              onChange={(e) => setClearSampleFlag(e.target.checked)}
              className="rounded border-slate-400 text-slate-900"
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
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={!canApply}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600"
          >
            Apply Imported Data
          </button>
        </div>
      </div>
    </div>
  );
}
