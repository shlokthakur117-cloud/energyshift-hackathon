'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, ChevronDown, ChevronUp, Plus, Sliders, Trash2, Wrench } from 'lucide-react';
import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  DowntimeWindow,
  MachineConfig,
  TariffSlot,
  TariffTier,
  WorkingWindow,
} from '@/types/energyshift';
import { getTierStyles } from './uiHelpers';

export interface TariffAndMachineEditorProps {
  machine: MachineConfig;
  tariffs: TariffSlot[];
  scheduler: SchedulerModuleContract;
  onUpdateMachine: (nextMachine: MachineConfig) => void;
  onUpdateTariffs: (nextTariffs: TariffSlot[]) => void;
}

const TIER_OPTIONS: { value: TariffTier; label: string }[] = [
  { value: 'off-peak', label: 'Off-Peak' },
  { value: 'mid-peak', label: 'Mid-Peak' },
  { value: 'shoulder', label: 'Shoulder' },
  { value: 'peak', label: 'Peak' },
  { value: 'custom', label: 'Custom' },
];

export function TariffAndMachineEditor({
  machine,
  tariffs,
  scheduler,
  onUpdateMachine,
  onUpdateTariffs,
}: TariffAndMachineEditorProps) {
  const [activeTab, setActiveTab] = useState<'tariffs' | 'windows'>('tariffs');
  const [showHourlyGrid, setShowHourlyGrid] = useState(true);
  const [slotBand, setSlotBand] = useState<'all' | 'band1' | 'band2' | 'band3'>('all');
  const horizon = Math.max(1, machine.horizonSlots);
  const currency = machine.currencySymbol || '$';

  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 640) {
      setShowHourlyGrid(false);
    }
  }, []);

  // Bulk Tariff Range Updater State
  const [bulkFrom, setBulkFrom] = useState(17);
  const [bulkTo, setBulkTo] = useState(Math.min(21, horizon));
  const [bulkPrice, setBulkPrice] = useState(0.34);
  const [bulkTier, setBulkTier] = useState<TariffTier>('peak');
  const [bulkLabel, setBulkLabel] = useState('Peak Window');
  const [bulkFeedback, setBulkFeedback] = useState<string | null>(null);

  // Add Working Window State
  const [newWinLabel, setNewWinLabel] = useState('Extended Shift');
  const [newWinStart, setNewWinStart] = useState(0);
  const [newWinEnd, setNewWinEnd] = useState(horizon);

  // Add Downtime State
  const [newDtReason, setNewDtReason] = useState('Scheduled Maintenance');
  const [newDtStart, setNewDtStart] = useState(Math.min(12, Math.max(0, horizon - 2)));
  const [newDtEnd, setNewDtEnd] = useState(Math.min(14, horizon));

  const orderedTariffs = useMemo(() => {
    const bySlot = new Map<number, TariffSlot>();
    for (const t of tariffs) {
      bySlot.set(t.slot, t);
    }
    return Array.from({ length: horizon }, (_, slot) => {
      return (
        bySlot.get(slot) ?? {
          slot,
          pricePerKwh: 0.12,
          periodLabel: 'Standard',
          tier: 'mid-peak' as TariffTier,
        }
      );
    });
  }, [tariffs, horizon]);

  const availableMask = useMemo(
    () => scheduler.getAvailableSlotMask(machine),
    [scheduler, machine]
  );

  const visibleTariffs = useMemo(() => {
    if (slotBand === 'all' || horizon <= 8) return orderedTariffs;
    const bandSize = Math.ceil(horizon / 3);
    if (slotBand === 'band1') {
      return orderedTariffs.filter((t) => t.slot < bandSize);
    }
    if (slotBand === 'band2') {
      return orderedTariffs.filter(
        (t) => t.slot >= bandSize && t.slot < bandSize * 2
      );
    }
    return orderedTariffs.filter((t) => t.slot >= bandSize * 2);
  }, [orderedTariffs, slotBand, horizon]);

  const handleBulkApply = (e: React.FormEvent) => {
    e.preventDefault();
    const clampedFrom = Math.max(0, Math.min(horizon - 1, bulkFrom));
    const clampedTo = Math.max(0, Math.min(horizon, bulkTo));
    if (clampedFrom >= clampedTo) {
      setBulkFeedback('End slot must be strictly greater than start slot.');
      return;
    }
    if (!Number.isFinite(bulkPrice) || bulkPrice < 0) {
      setBulkFeedback('Price per kWh must be 0 or greater.');
      return;
    }

    const next = orderedTariffs.map((slotObj) => {
      if (slotObj.slot >= clampedFrom && slotObj.slot < clampedTo) {
        return {
          ...slotObj,
          pricePerKwh: Number(bulkPrice.toFixed(4)),
          tier: bulkTier,
          periodLabel: bulkLabel.trim() || bulkTier,
        };
      }
      return slotObj;
    });

    onUpdateTariffs(next);
    setBulkFeedback(
      `Applied ${currency}${bulkPrice.toFixed(2)}/kWh (${bulkTier}) to slots ${clampedFrom}–${clampedTo - 1}.`
    );
  };

  const handleSlotTariffChange = (
    slot: number,
    patch: Partial<TariffSlot>
  ) => {
    const next = orderedTariffs.map((t) =>
      t.slot === slot ? { ...t, ...patch } : t
    );
    onUpdateTariffs(next);
  };

  // Working Window handlers
  const handleUpdateWorkingWindow = (
    id: string,
    patch: Partial<WorkingWindow>
  ) => {
    onUpdateMachine({
      ...machine,
      workingWindows: machine.workingWindows.map((w) =>
        w.id === id ? { ...w, ...patch } : w
      ),
    });
  };

  const handleDeleteWorkingWindow = (id: string) => {
    onUpdateMachine({
      ...machine,
      workingWindows: machine.workingWindows.filter((w) => w.id !== id),
    });
  };

  const handleAddWorkingWindow = (e: React.FormEvent) => {
    e.preventDefault();
    if (newWinStart < 0 || newWinEnd > horizon || newWinStart >= newWinEnd) {
      return;
    }
    const created: WorkingWindow = {
      id: `win-${Date.now().toString(36)}`,
      label: newWinLabel.trim() || 'Operating Window',
      startSlot: newWinStart,
      endSlot: newWinEnd,
    };
    onUpdateMachine({
      ...machine,
      workingWindows: [...machine.workingWindows, created],
    });
  };

  // Downtime handlers
  const handleUpdateDowntime = (
    id: string,
    patch: Partial<DowntimeWindow>
  ) => {
    onUpdateMachine({
      ...machine,
      downtimeWindows: machine.downtimeWindows.map((d) =>
        d.id === id ? { ...d, ...patch } : d
      ),
    });
  };

  const handleDeleteDowntime = (id: string) => {
    onUpdateMachine({
      ...machine,
      downtimeWindows: machine.downtimeWindows.filter((d) => d.id !== id),
    });
  };

  const handleAddDowntime = (e: React.FormEvent) => {
    e.preventDefault();
    if (newDtStart < 0 || newDtEnd > horizon || newDtStart >= newDtEnd) {
      return;
    }
    const created: DowntimeWindow = {
      id: `dt-${Date.now().toString(36)}`,
      reason: newDtReason.trim() || 'Planned Downtime',
      startSlot: newDtStart,
      endSlot: newDtEnd,
    };
    onUpdateMachine({
      ...machine,
      downtimeWindows: [...machine.downtimeWindows, created],
    });
  };

  const openSlotCount = availableMask.filter(Boolean).length;

  return (
    <section
      aria-label="Tariff rates and machine availability editor"
      className="rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      {/* Header + Tab Switcher */}
      <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Tariff Schedule &amp; Machine Constraints
          </h2>
          <p className="text-xs text-slate-500">
            Edit Time-of-Use utility prices, plant operating windows, and planned
            maintenance downtime.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Configuration section"
          className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'tariffs'}
            onClick={() => setActiveTab('tariffs')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'tariffs'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
            Tariff Prices ({horizon} slots)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'windows'}
            onClick={() => setActiveTab('windows')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'windows'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
            Windows &amp; Downtime ({openSlotCount}/{horizon} open)
          </button>
        </div>
      </div>

      {/* TAB 1: TARIFFS */}
      {activeTab === 'tariffs' && (
        <div className="space-y-4 p-4">
          {/* Bulk Range Updater */}
          <form
            onSubmit={handleBulkApply}
            className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5"
          >
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800">
                Quick Bulk Range Updater
              </span>
              {bulkFeedback && (
                <span className="text-[11px] font-medium text-sky-800">
                  {bulkFeedback}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <label
                  htmlFor="bulk-from"
                  className="block text-[11px] font-medium text-slate-600"
                >
                  From slot ({scheduler.formatSlotTime(Math.max(0, Math.min(horizon - 1, bulkFrom)), machine)})
                </label>
                <input
                  id="bulk-from"
                  type="number"
                  min={0}
                  max={horizon - 1}
                  value={bulkFrom}
                  onChange={(e) =>
                    setBulkFrom(Number.parseInt(e.target.value || '0', 10))
                  }
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="bulk-to"
                  className="block text-[11px] font-medium text-slate-600"
                >
                  To slot excl. ({scheduler.formatSlotTime(Math.max(0, Math.min(horizon, bulkTo)), machine)})
                </label>
                <input
                  id="bulk-to"
                  type="number"
                  min={1}
                  max={horizon}
                  value={bulkTo}
                  onChange={(e) =>
                    setBulkTo(Number.parseInt(e.target.value || '1', 10))
                  }
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="bulk-price"
                  className="block text-[11px] font-medium text-slate-600"
                >
                  Price ({currency}/kWh)
                </label>
                <input
                  id="bulk-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={bulkPrice}
                  onChange={(e) =>
                    setBulkPrice(Number.parseFloat(e.target.value || '0'))
                  }
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="bulk-tier"
                  className="block text-[11px] font-medium text-slate-600"
                >
                  Tariff Tier
                </label>
                <select
                  id="bulk-tier"
                  value={bulkTier}
                  onChange={(e) => setBulkTier(e.target.value as TariffTier)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
                >
                  {TIER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="bulk-label"
                  className="block text-[11px] font-medium text-slate-600"
                >
                  Period Label
                </label>
                <input
                  id="bulk-label"
                  type="text"
                  value={bulkLabel}
                  onChange={(e) => setBulkLabel(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
                >
                  Apply Range
                </button>
              </div>
            </div>
          </form>

          {/* Compact Horizon Slot Inline Numeric Grid (band-filtered and collapsible on narrow screens) */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-xs font-semibold text-slate-800">
                  Hourly Slot Rates (Inline Edit)
                </span>
                <span className="ml-2 hidden text-[11px] text-slate-600 sm:inline">
                  Changes recalculate baseline and optimal schedules immediately.
                </span>
              </div>

              <button
                type="button"
                onClick={() => setShowHourlyGrid((prev) => !prev)}
                aria-expanded={showHourlyGrid}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
              >
                {showHourlyGrid ? (
                  <>
                    Hide {horizon} Slot Inputs{' '}
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  </>
                ) : (
                  <>
                    Show {horizon} Slot Inputs{' '}
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>

            {showHourlyGrid && (
              <>
                {horizon > 8 && (
                  <div
                    role="group"
                    aria-label="Filter hourly tariff slots by time window"
                    className="mb-2.5 flex flex-wrap gap-1.5"
                  >
                    {(
                      [
                        ['all', `All Slots (${horizon})`],
                        ['band1', `Early (${scheduler.formatSlotTime(0, machine)}–${scheduler.formatSlotTime(Math.ceil(horizon / 3), machine)})`],
                        ['band2', `Mid (${scheduler.formatSlotTime(Math.ceil(horizon / 3), machine)}–${scheduler.formatSlotTime(Math.min(horizon, Math.ceil(horizon / 3) * 2), machine)})`],
                        ['band3', `Late (${scheduler.formatSlotTime(Math.min(horizon, Math.ceil(horizon / 3) * 2), machine)}–${scheduler.formatSlotTime(horizon, machine)})`],
                      ] as const
                    ).map(([bandKey, label]) => (
                      <button
                        key={bandKey}
                        type="button"
                        onClick={() => setSlotBand(bandKey)}
                        aria-pressed={slotBand === bandKey}
                        className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
                          slotBand === bandKey
                            ? 'border-sky-600 bg-sky-50 text-sky-950'
                            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-12">
                  {visibleTariffs.map((t) => {
                const styles = getTierStyles(t.tier);
                return (
                  <div
                    key={`edit-tariff-${t.slot}`}
                    className={`rounded-lg border p-2 transition ${styles.cellBg} ${styles.cellBorder}`}
                  >
                    <div className="flex items-center justify-between text-[10px] font-semibold tabular-nums">
                      <span className={styles.cellText}>
                        {scheduler.formatSlotTime(t.slot, machine)}
                      </span>
                      <span className="text-slate-600">#{t.slot}</span>
                    </div>

                    <div className="mt-1.5 flex items-center gap-0.5">
                      <span className="text-[11px] font-medium text-slate-600">
                        {currency}
                      </span>
                      <input
                        id={`tariff-slot-${t.slot}-price`}
                        name={`tariff-slot-${t.slot}-price`}
                        type="number"
                        aria-label={`Price per kWh at slot ${t.slot}`}
                        min={0}
                        step="0.01"
                        value={t.pricePerKwh}
                        onChange={(e) =>
                          handleSlotTariffChange(t.slot, {
                            pricePerKwh: Math.max(
                              0,
                              Number.parseFloat(e.target.value || '0')
                            ),
                          })
                        }
                        className="w-full rounded border border-slate-300 bg-white px-1.5 py-1 text-xs font-semibold text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none"
                      />
                    </div>

                    <select
                      id={`tariff-slot-${t.slot}-tier`}
                      name={`tariff-slot-${t.slot}-tier`}
                      aria-label={`Tier at slot ${t.slot}`}
                      value={t.tier}
                      onChange={(e) =>
                        handleSlotTariffChange(t.slot, {
                          tier: e.target.value as TariffTier,
                        })
                      }
                      className="mt-1.5 w-full rounded border border-slate-200 bg-white/90 px-1 py-0.5 text-[10px] font-medium text-slate-700 focus:border-sky-500 focus:outline-none"
                    >
                      {TIER_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: WORKING WINDOWS & DOWNTIME */}
      {activeTab === 'windows' && (
        <div className="space-y-5 p-4">
          {/* Live Machine Header & Net Availability Mini Strip */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <label htmlFor="machine-name-input" className="text-xs font-medium text-slate-600">
                  Machine Name:
                  <input
                    id="machine-name-input"
                    name="machine-name-input"
                    type="text"
                    value={machine.machineName}
                    onChange={(e) =>
                      onUpdateMachine({
                        ...machine,
                        machineName: e.target.value,
                      })
                    }
                    className="ml-2 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-900 focus:border-sky-500 focus:outline-none"
                  />
                </label>
                <span className="rounded bg-slate-200 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                  {machine.machineId}
                </span>
              </div>
              <span className="text-xs font-medium text-slate-700 tabular-nums">
                Effective open slots:{' '}
                <strong className="text-emerald-700">{openSlotCount}</strong> /{' '}
                {horizon}
              </span>
            </div>

            <div
              className="mt-3 grid gap-1"
              style={{
                gridTemplateColumns: 'repeat(auto-fill, minmax(32px, 1fr))',
              }}
            >
              {availableMask.map((isOpen, s) => (
                <div
                  key={`mini-mask-${s}`}
                  title={`Slot ${s} (${scheduler.formatSlotTime(s, machine)}): ${
                    isOpen ? 'Available' : 'Unavailable'
                  }`}
                  className={`flex h-6 items-center justify-center rounded text-[10px] font-semibold tabular-nums ${
                    isOpen
                      ? 'border border-emerald-300 bg-emerald-100 text-emerald-900'
                      : 'border border-slate-300 bg-slate-200 text-slate-600'
                  }`}
                >
                  {s}
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Working Windows */}
            <div className="rounded-lg border border-slate-200 p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-800">
                  <Calendar className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
                  Operating Working Windows ({machine.workingWindows.length})
                </h3>
                <span className="text-[11px] text-slate-500">
                  Empty = closed all day
                </span>
              </div>

              <div className="mt-3 space-y-2">
                {machine.workingWindows.map((win) => {
                  const invalid =
                    win.startSlot < 0 ||
                    win.endSlot > horizon ||
                    win.startSlot >= win.endSlot;
                  return (
                    <div
                      key={win.id}
                      className={`rounded-md border p-2.5 ${
                        invalid
                          ? 'border-rose-300 bg-rose-50/50'
                          : 'border-slate-200 bg-slate-50/50'
                      }`}
                    >
                      <div className="grid grid-cols-2 items-center gap-2 sm:grid-cols-12">
                        <div className="col-span-2 sm:col-span-5">
                          <input
                            id={`ww-${win.id}-label`}
                            name={`ww-${win.id}-label`}
                            type="text"
                            aria-label={`Working window label ${win.label}`}
                            value={win.label}
                            onChange={(e) =>
                              handleUpdateWorkingWindow(win.id, {
                                label: e.target.value,
                              })
                            }
                            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                          />
                        </div>
                        <div className="col-span-1 sm:col-span-3">
                          <input
                            id={`ww-${win.id}-start`}
                            name={`ww-${win.id}-start`}
                            type="number"
                            aria-label={`Working window start slot for ${win.label}`}
                            min={0}
                            max={horizon - 1}
                            value={win.startSlot}
                            onChange={(e) =>
                              handleUpdateWorkingWindow(win.id, {
                                startSlot: Number.parseInt(
                                  e.target.value || '0',
                                  10
                                ),
                              })
                            }
                            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs tabular-nums"
                          />
                        </div>
                        <div className="col-span-1 sm:col-span-3">
                          <input
                            id={`ww-${win.id}-end`}
                            name={`ww-${win.id}-end`}
                            type="number"
                            aria-label={`Working window end slot for ${win.label}`}
                            min={1}
                            max={horizon}
                            value={win.endSlot}
                            onChange={(e) =>
                              handleUpdateWorkingWindow(win.id, {
                                endSlot: Number.parseInt(
                                  e.target.value || '1',
                                  10
                                ),
                              })
                            }
                            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs tabular-nums"
                          />
                        </div>
                        <div className="col-span-2 text-right sm:col-span-1">
                          <button
                            type="button"
                            onClick={() => handleDeleteWorkingWindow(win.id)}
                            aria-label={`Delete working window ${win.label}`}
                            className="rounded border border-slate-200 bg-white p-1 text-rose-600 hover:bg-rose-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                        <span>
                          {!invalid
                            ? scheduler.formatSlotRange(
                                win.startSlot,
                                win.endSlot,
                                machine
                              )
                            : 'Invalid slot range (must satisfy 0 <= start < end <= horizon)'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Add Working Window */}
              <form
                onSubmit={handleAddWorkingWindow}
                className="mt-3 grid grid-cols-2 items-end gap-2 border-t border-slate-200 pt-3 sm:grid-cols-12"
              >
                <div className="col-span-2 sm:col-span-5">
                  <label htmlFor="new-ww-label" className="block text-[10px] font-medium text-slate-600">
                    Label
                  </label>
                  <input
                    id="new-ww-label"
                    name="new-ww-label"
                    type="text"
                    value={newWinLabel}
                    onChange={(e) => setNewWinLabel(e.target.value)}
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs"
                  />
                </div>
                <div className="col-span-1 sm:col-span-2">
                  <label htmlFor="new-ww-start" className="block text-[10px] font-medium text-slate-600">
                    Start
                  </label>
                  <input
                    id="new-ww-start"
                    name="new-ww-start"
                    type="number"
                    min={0}
                    max={horizon - 1}
                    value={newWinStart}
                    onChange={(e) =>
                      setNewWinStart(Number.parseInt(e.target.value || '0', 10))
                    }
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs tabular-nums"
                  />
                </div>
                <div className="col-span-1 sm:col-span-2">
                  <label htmlFor="new-ww-end" className="block text-[10px] font-medium text-slate-600">
                    End
                  </label>
                  <input
                    id="new-ww-end"
                    name="new-ww-end"
                    type="number"
                    min={1}
                    max={horizon}
                    value={newWinEnd}
                    onChange={(e) =>
                      setNewWinEnd(Number.parseInt(e.target.value || '1', 10))
                    }
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs tabular-nums"
                  />
                </div>
                <div className="col-span-2 sm:col-span-3">
                  <button
                    type="submit"
                    disabled={
                      newWinStart < 0 ||
                      newWinEnd > horizon ||
                      newWinStart >= newWinEnd
                    }
                    className="inline-flex w-full items-center justify-center gap-1 rounded bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    Add
                  </button>
                </div>
              </form>
            </div>

            {/* Planned Downtime Windows */}
            <div className="rounded-lg border border-slate-200 p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-800">
                  <Wrench className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                  Planned Downtime Blocks ({machine.downtimeWindows.length})
                </h3>
                <span className="text-[11px] text-slate-500">
                  Jobs cannot run during downtime
                </span>
              </div>

              <div className="mt-3 space-y-2">
                {machine.downtimeWindows.map((dt) => {
                  const invalid =
                    dt.startSlot < 0 ||
                    dt.endSlot > horizon ||
                    dt.startSlot >= dt.endSlot;
                  return (
                    <div
                      key={dt.id}
                      className={`rounded-md border p-2.5 ${
                        invalid
                          ? 'border-rose-300 bg-rose-50/70'
                          : 'border-rose-200 bg-rose-50/30'
                      }`}
                    >
                      <div className="grid grid-cols-2 items-center gap-2 sm:grid-cols-12">
                        <div className="col-span-2 sm:col-span-5">
                          <input
                            id={`dt-${dt.id}-reason`}
                            name={`dt-${dt.id}-reason`}
                            type="text"
                            aria-label={`Downtime reason ${dt.reason}`}
                            value={dt.reason}
                            onChange={(e) =>
                              handleUpdateDowntime(dt.id, {
                                reason: e.target.value,
                              })
                            }
                            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                          />
                        </div>
                        <div className="col-span-1 sm:col-span-3">
                          <input
                            id={`dt-${dt.id}-start`}
                            name={`dt-${dt.id}-start`}
                            type="number"
                            aria-label={`Downtime start slot for ${dt.reason}`}
                            min={0}
                            max={horizon - 1}
                            value={dt.startSlot}
                            onChange={(e) =>
                              handleUpdateDowntime(dt.id, {
                                startSlot: Number.parseInt(
                                  e.target.value || '0',
                                  10
                                ),
                              })
                            }
                            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs tabular-nums"
                          />
                        </div>
                        <div className="col-span-1 sm:col-span-3">
                          <input
                            id={`dt-${dt.id}-end`}
                            name={`dt-${dt.id}-end`}
                            type="number"
                            aria-label={`Downtime end slot for ${dt.reason}`}
                            min={1}
                            max={horizon}
                            value={dt.endSlot}
                            onChange={(e) =>
                              handleUpdateDowntime(dt.id, {
                                endSlot: Number.parseInt(
                                  e.target.value || '1',
                                  10
                                ),
                              })
                            }
                            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs tabular-nums"
                          />
                        </div>
                        <div className="col-span-2 text-right sm:col-span-1">
                          <button
                            type="button"
                            onClick={() => handleDeleteDowntime(dt.id)}
                            aria-label={`Delete downtime ${dt.reason}`}
                            className="rounded border border-slate-200 bg-white p-1 text-rose-600 hover:bg-rose-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-600 tabular-nums">
                        {!invalid
                          ? scheduler.formatSlotRange(
                              dt.startSlot,
                              dt.endSlot,
                              machine
                            )
                          : 'Invalid slot range (must satisfy 0 <= start < end <= horizon)'}
                      </div>
                    </div>
                  );
                })}

                {machine.downtimeWindows.length === 0 && (
                  <p className="rounded border border-dashed border-slate-200 py-4 text-center text-xs text-slate-500">
                    No planned downtime windows configured.
                  </p>
                )}
              </div>

              {/* Add Downtime Block */}
              <form
                onSubmit={handleAddDowntime}
                className="mt-3 grid grid-cols-2 items-end gap-2 border-t border-slate-200 pt-3 sm:grid-cols-12"
              >
                <div className="col-span-2 sm:col-span-5">
                  <label htmlFor="new-dt-reason" className="block text-[10px] font-medium text-slate-600">
                    Reason
                  </label>
                  <input
                    id="new-dt-reason"
                    name="new-dt-reason"
                    type="text"
                    value={newDtReason}
                    onChange={(e) => setNewDtReason(e.target.value)}
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs"
                  />
                </div>
                <div className="col-span-1 sm:col-span-2">
                  <label htmlFor="new-dt-start" className="block text-[10px] font-medium text-slate-600">
                    Start
                  </label>
                  <input
                    id="new-dt-start"
                    name="new-dt-start"
                    type="number"
                    min={0}
                    max={horizon - 1}
                    value={newDtStart}
                    onChange={(e) =>
                      setNewDtStart(Number.parseInt(e.target.value || '0', 10))
                    }
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs tabular-nums"
                  />
                </div>
                <div className="col-span-1 sm:col-span-2">
                  <label htmlFor="new-dt-end" className="block text-[10px] font-medium text-slate-600">
                    End
                  </label>
                  <input
                    id="new-dt-end"
                    name="new-dt-end"
                    type="number"
                    min={1}
                    max={horizon}
                    value={newDtEnd}
                    onChange={(e) =>
                      setNewDtEnd(Number.parseInt(e.target.value || '1', 10))
                    }
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs tabular-nums"
                  />
                </div>
                <div className="col-span-2 sm:col-span-3">
                  <button
                    type="submit"
                    disabled={
                      newDtStart < 0 ||
                      newDtEnd > horizon ||
                      newDtStart >= newDtEnd
                    }
                    className="inline-flex w-full items-center justify-center gap-1 rounded bg-rose-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:bg-slate-300"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    Add
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
