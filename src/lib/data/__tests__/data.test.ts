import { afterEach, describe, expect, it } from 'vitest';
import type {
  AcceptedScheduleRecord,
  JobInput,
  OptimizationResult,
  ScenarioData,
} from '@/types/energyshift';
import {
  clearAcceptedHistory,
  clearPersistedScenario,
  cloneScenario,
  computeInputFingerprint,
  exportJobsCsvTemplate,
  exportScheduleCsv,
  exportScheduleJson,
  exportTariffsCsvTemplate,
  getDefaultScenario,
  loadAcceptedHistory,
  loadPersistedScenario,
  parseJobsCsv,
  parseTariffsCsv,
  SAMPLE_SCENARIOS,
  saveAcceptedRecord,
  savePersistedScenario,
} from '@/lib/data';

function createMockStorage(options?: { throwOnSet?: boolean }): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      if (options?.throwOnSet) {
        throw new Error('QuotaExceededError');
      }
      store.set(key, value);
    },
  };
}

function buildMockOptimizationResult(scenario: ScenarioData): OptimizationResult {
  const basePlacement = {
    jobId: 'JOB-101',
    jobName: 'Batch A, "Special" Stamping',
    startSlot: 5,
    endSlot: 7,
    duration: 2,
    energyPerSlot: 45,
    totalEnergyKwh: 90,
    totalCost: 7.2,
    avgPricePerKwh: 0.08,
    slotPrices: [0.08, 0.08],
    earliestStart: 5,
    dueTime: 9,
    slackSlots: 2,
    onTime: true,
    locked: true,
    started: true,
  };

  const shiftedBaseline = {
    jobId: 'JOB-103',
    jobName: 'High-Draw Heat Treat',
    startSlot: 18,
    endSlot: 21,
    duration: 3,
    energyPerSlot: 80,
    totalEnergyKwh: 240,
    totalCost: 62.4,
    avgPricePerKwh: 0.26,
    slotPrices: [0.34, 0.34, 0.1],
    earliestStart: 9,
    dueTime: 23,
    slackSlots: 2,
    onTime: true,
    locked: false,
    started: false,
  };

  const shiftedProposed = {
    ...shiftedBaseline,
    startSlot: 20,
    endSlot: 23,
    totalCost: 24.0,
    avgPricePerKwh: 0.1,
    slotPrices: [0.1, 0.1, 0.1],
    slackSlots: 0,
  };

  return {
    isSampleData: scenario.isSampleData,
    feasible: true,
    optimalityStatus: 'proven_optimal',
    algorithmName: 'Branch & Bound Exact TOU',
    algorithmNotes: 'Proven optimal over 24h horizon.',
    searchStats: {
      nodesExplored: 42,
      nodeBudget: 100000,
      elapsedMs: 1.5,
      exhaustive: true,
    },
    validationIssues: [],
    baseline: {
      policyLabel: 'EDD Baseline',
      feasible: true,
      placements: [basePlacement, shiftedBaseline],
      metrics: {
        totalCost: 69.6,
        totalEnergyKwh: 330,
        onTimeJobs: 2,
        totalJobs: 2,
        peakEnergyKwh: 160,
        peakCost: 54.4,
        utilizationPct: 29.4,
        makespanEndSlot: 21,
      },
    },
    proposed: {
      policyLabel: 'Optimal Shift',
      feasible: true,
      placements: [basePlacement, shiftedProposed],
      metrics: {
        totalCost: 31.2,
        totalEnergyKwh: 330,
        onTimeJobs: 2,
        totalJobs: 2,
        peakEnergyKwh: 0,
        peakCost: 0,
        utilizationPct: 29.4,
        makespanEndSlot: 23,
      },
    },
    savings: {
      costDelta: 38.4,
      costSavingsPct: 55.17,
      peakEnergyAvoidedKwh: 160,
      jobsMoved: 1,
      jobsLockedOrStarted: 1,
    },
    explanations: {
      summaryBullets: ['Shifted JOB-103 out of super-peak 18:00–20:00 into 20:00–23:00.'],
      jobMoves: [
        {
          jobId: 'JOB-101',
          jobName: 'Batch A, "Special" Stamping',
          category: 'fixed_locked_or_started',
          baselineStartSlot: 5,
          baselineEndSlot: 7,
          baselineCost: 7.2,
          proposedStartSlot: 5,
          proposedEndSlot: 7,
          proposedCost: 7.2,
          costDelta: 0,
          slotShift: 0,
          headline: 'Pinned to started slot',
          detail: 'Started job cannot be rescheduled.',
        },
        {
          jobId: 'JOB-103',
          jobName: 'High-Draw Heat Treat',
          category: 'peak_avoidance',
          baselineStartSlot: 18,
          baselineEndSlot: 21,
          baselineCost: 62.4,
          proposedStartSlot: 20,
          proposedEndSlot: 23,
          proposedCost: 24.0,
          costDelta: -38.4,
          slotShift: 2,
          headline: 'Shifted to evening off-peak',
          detail: 'Avoids $0.34/kWh super-peak.',
        },
      ],
    },
    infeasibility: null,
  };
}

describe('sampleScenarios', () => {
  it('provides 3 valid sample scenarios clearly labeled as sample data', () => {
    expect(SAMPLE_SCENARIOS).toHaveLength(3);
    expect(SAMPLE_SCENARIOS.map((s) => s.id)).toEqual([
      'sample-press-shift',
      'sample-foundry-locked',
      'sample-infeasible-conflict',
    ]);

    for (const scenario of SAMPLE_SCENARIOS) {
      expect(scenario.isSampleData).toBe(true);
      expect(scenario.name.toLowerCase()).toContain('sample');
      expect(scenario.description.toLowerCase()).toContain('sample');
      expect(scenario.tariffs).toHaveLength(scenario.machine.horizonSlots);
      expect(scenario.jobs.length).toBeGreaterThan(0);

      scenario.tariffs.forEach((tariff, idx) => {
        expect(tariff.slot).toBe(idx);
        expect(tariff.pricePerKwh).toBeGreaterThanOrEqual(0);
      });

      const seenIds = new Set<string>();
      for (const job of scenario.jobs) {
        expect(seenIds.has(job.id)).toBe(false);
        seenIds.add(job.id);
        expect(job.duration).toBeGreaterThan(0);
        expect(job.energyPerSlot).toBeGreaterThan(0);
        expect(job.earliestStart).toBeGreaterThanOrEqual(0);
        expect(job.dueTime).toBeLessThanOrEqual(scenario.machine.horizonSlots);
        expect(job.dueTime).toBeGreaterThanOrEqual(job.earliestStart + job.duration);
        if (job.locked || job.started) {
          expect(job.fixedStartSlot).not.toBeNull();
          expect(job.fixedStartSlot!).toBeGreaterThanOrEqual(job.earliestStart);
          expect(job.fixedStartSlot! + job.duration).toBeLessThanOrEqual(job.dueTime);
        }
      }
    }
  });

  it('verifies Scenario 1 & Scenario 2 job counts, locks, and Scenario 3 conflict structure', () => {
    const press = SAMPLE_SCENARIOS[0];
    expect(press.jobs).toHaveLength(7);
    expect(press.jobs.filter((j) => j.locked || j.started)).toHaveLength(1);
    expect(press.machine.downtimeWindows).toHaveLength(1);

    const foundry = SAMPLE_SCENARIOS[1];
    expect(foundry.jobs).toHaveLength(7);
    expect(foundry.jobs.filter((j) => j.locked)).toHaveLength(2);
    expect(foundry.machine.downtimeWindows[0]).toMatchObject({
      startSlot: 14,
      endSlot: 15,
    });

    const infeasible = SAMPLE_SCENARIOS[2];
    expect(infeasible.machine.downtimeWindows[0]).toMatchObject({
      startSlot: 10,
      endSlot: 14,
    });
    // JOB-303 (dur 3, due 17) + JOB-304 (dur 3, due 18) require 6 slots inside [14, 18) (4 slots).
    const urgentAfternoonDuration = infeasible.jobs
      .filter((j) => j.id === 'JOB-303' || j.id === 'JOB-304')
      .reduce((acc, j) => acc + j.duration, 0);
    expect(urgentAfternoonDuration).toBe(6);
  });

  it('getDefaultScenario returns an isolated clone of Scenario 1', () => {
    const def = getDefaultScenario();
    expect(def).toEqual(SAMPLE_SCENARIOS[0]);
    def.jobs[0].duration = 99;
    def.machine.downtimeWindows[0].reason = 'Mutated';
    expect(SAMPLE_SCENARIOS[0].jobs[0].duration).toBe(2);
    expect(SAMPLE_SCENARIOS[0].machine.downtimeWindows[0].reason).not.toBe('Mutated');
  });
});

describe('csv import/export', () => {
  it('round-trips jobs CSV templates identically for all sample scenarios and special characters', () => {
    for (const scenario of SAMPLE_SCENARIOS) {
      const csv = exportJobsCsvTemplate(scenario.jobs);
      const parsed = parseJobsCsv(csv, scenario.machine.horizonSlots);
      expect(parsed.errors).toEqual([]);
      expect(parsed.ok).toBe(true);
      expect(parsed.rows).toEqual(scenario.jobs);
    }

    const trickyJobs: JobInput[] = [
      {
        id: 'JOB-Q1',
        name: 'Stamping, "Line A" Heavy',
        duration: 2,
        energyPerSlot: 42.5,
        earliestStart: 0,
        dueTime: 10,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Line 1,\nLine 2 with "quotes"',
      },
      {
        id: 'JOB-Q2',
        name: 'Simple Job',
        duration: 1,
        energyPerSlot: 15,
        earliestStart: 4,
        dueTime: 6,
        locked: true,
        started: false,
        fixedStartSlot: 4,
      },
    ];

    const csv = exportJobsCsvTemplate(trickyJobs);
    const parsed = parseJobsCsv(csv, 24);
    expect(parsed.ok).toBe(true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual(trickyJobs);
  });

  it('supports job CSV header aliases and CRLF line endings', () => {
    const crlfCsv = [
      'job_id,job_name,slots,kwh_per_slot,earliest_start,deadline,locked,started,fixed_start_slot',
      'J-1,Press Run,2,35.5,4,10,false,false,',
      'J-2,Locked Run,2,40,6,8,true,true,6',
    ].join('\r\n');

    const parsed = parseJobsCsv(crlfCsv, 24);
    expect(parsed.ok).toBe(true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      {
        id: 'J-1',
        name: 'Press Run',
        duration: 2,
        energyPerSlot: 35.5,
        earliestStart: 4,
        dueTime: 10,
        locked: false,
        started: false,
        fixedStartSlot: null,
      },
      {
        id: 'J-2',
        name: 'Locked Run',
        duration: 2,
        energyPerSlot: 40,
        earliestStart: 6,
        dueTime: 8,
        locked: true,
        started: true,
        fixedStartSlot: 6,
      },
    ]);
  });

  it('round-trips tariffs CSV templates identically for all sample scenarios', () => {
    for (const scenario of SAMPLE_SCENARIOS) {
      const csv = exportTariffsCsvTemplate(scenario.tariffs);
      const parsed = parseTariffsCsv(csv, scenario.machine.horizonSlots);
      expect(parsed.errors).toEqual([]);
      expect(parsed.ok).toBe(true);
      expect(parsed.rows).toEqual(scenario.tariffs);
    }
  });

  it('rejects malformed jobs CSV rows with clear row-numbered errors', () => {
    const badJobsCsv = [
      'id,name,duration,energyPerSlot,earliestStart,dueTime,locked,started,fixedStartSlot',
      'JOB-102,Bad Duration,0,30,5,10,false,false,',
      'JOB-103,Bad Deadline,4,25,8,10,false,false,',
      'JOB-104,Missing Lock Slot,2,40,5,9,true,false,',
      'JOB-104,Duplicate ID,2,40,5,9,false,false,',
    ].join('\n');

    const parsed = parseJobsCsv(badJobsCsv, 24);
    expect(parsed.ok).toBe(false);
    expect(parsed.rows).toEqual([]);
    expect(parsed.errors.some((e) => e.includes('Row 2 (JOB-102)') && e.includes('duration'))).toBe(true);
    expect(parsed.errors.some((e) => e.includes('Row 3 (JOB-103)') && e.includes('dueTime'))).toBe(true);
    expect(parsed.errors.some((e) => e.includes('Row 4 (JOB-104)') && e.includes('fixedStartSlot'))).toBe(true);
    expect(parsed.errors.some((e) => e.includes('Row 5 (JOB-104)') && e.includes('duplicate'))).toBe(true);
  });

  it('rejects unclosed quotes, missing columns, and incomplete/invalid tariff CSVs', () => {
    const unclosed = 'id,name,duration,energyPerSlot,earliestStart,dueTime\nJ1,"Unclosed,2,10,0,5';
    const resUnclosed = parseJobsCsv(unclosed, 24);
    expect(resUnclosed.ok).toBe(false);
    expect(resUnclosed.errors.some((e) => e.toLowerCase().includes('unclosed'))).toBe(true);

    const badTariffsCsv = [
      'slot,pricePerKwh,periodLabel,tier',
      '0,-0.05,Night,off-peak',
      '0,0.10,Dup,invalid-tier',
      '2,0.15,,peak',
    ].join('\n');
    const resTariffs = parseTariffsCsv(badTariffsCsv, 4);
    expect(resTariffs.ok).toBe(false);
    expect(resTariffs.errors.some((e) => e.includes('pricePerKwh'))).toBe(true);
    expect(resTariffs.errors.some((e) => e.includes('duplicate'))).toBe(true);
    expect(resTariffs.errors.some((e) => e.includes('invalid tier'))).toBe(true);
    expect(resTariffs.errors.some((e) => e.includes('periodLabel'))).toBe(true);
    expect(resTariffs.errors.some((e) => e.includes('Missing tariff definitions') && e.includes('1, 3'))).toBe(true);
  });

  it('exports schedule CSV and JSON with sample-data labels, escaping, and accepted details', () => {
    const scenario = getDefaultScenario();
    const result = buildMockOptimizationResult(scenario);
    const acceptedRecord: AcceptedScheduleRecord = {
      acceptanceId: 'acc-001',
      acceptedAt: '2026-01-15T09:30:00.000Z',
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      isSampleData: true,
      optimalityStatus: 'proven_optimal',
      baselineCost: 69.6,
      acceptedCost: 31.2,
      costSavings: 38.4,
      costSavingsPct: 55.17,
      totalEnergyKwh: 330,
      onTimeJobs: 2,
      totalJobs: 2,
      placements: result.proposed!.placements,
      summaryBullets: result.explanations!.summaryBullets,
      inputFingerprint: computeInputFingerprint(scenario),
    };

    const scheduleCsv = exportScheduleCsv(scenario, result, acceptedRecord);
    expect(scheduleCsv).toContain('# Sample Data: YES');
    expect(scheduleCsv).toContain('# Optimality Status: proven_optimal');
    expect(scheduleCsv).toContain('# Baseline Cost: $69.60');
    expect(scheduleCsv).toContain('# Proposed Cost: $31.20');
    expect(scheduleCsv).toContain('# Savings: $38.40 (55.2%)');
    expect(scheduleCsv).toContain('# Accepted: YES (acc-001 at 2026-01-15T09:30:00.000Z)');
    expect(scheduleCsv).toContain(
      'jobId,jobName,startSlot,endSlot,durationSlots,energyPerSlotKwh,totalEnergyKwh,proposedCost,baselineStartSlot,baselineCost,costDelta,onTime,locked,started'
    );
    expect(scheduleCsv).toContain('"Batch A, ""Special"" Stamping"');
    expect(scheduleCsv).toContain('JOB-103,High-Draw Heat Treat,20,23,3,80,240,24.00,18,62.40,-38.40,true,false,false');

    const scheduleJson = exportScheduleJson(scenario, result, acceptedRecord);
    const parsedJson = JSON.parse(scheduleJson);
    expect(parsedJson.isSampleData).toBe(true);
    expect(parsedJson.disclaimer).toContain('SAMPLE DATA');
    expect(parsedJson.acceptedRecord.acceptanceId).toBe('acc-001');
    expect(parsedJson.result.proposed.metrics.totalCost).toBe(31.2);

    // Also verify infeasible export does not crash when baseline/proposed/savings are null
    const infeasibleResult: OptimizationResult = {
      ...result,
      feasible: false,
      optimalityStatus: 'infeasible',
      baseline: null,
      proposed: null,
      savings: null,
      explanations: null,
    };
    const infeasibleCsv = exportScheduleCsv(
      { ...scenario, isSampleData: false },
      infeasibleResult,
      null
    );
    expect(infeasibleCsv).toContain('# Sample Data: NO');
    expect(infeasibleCsv).toContain('# Baseline Cost: N/A');
    expect(infeasibleCsv).toContain('# Accepted: NO');
  });
});

describe('fingerprint & persistence', () => {
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

  afterEach(() => {
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  });

  it('computes deterministic input fingerprints sensitive to schedule inputs and invariant to metadata/cloning', () => {
    const base = getDefaultScenario();
    const cloned = cloneScenario(base);
    const baseFingerprint = computeInputFingerprint(base);
    expect(computeInputFingerprint(cloned)).toBe(baseFingerprint);

    // Metadata timestamps & descriptions do not alter optimization inputs
    cloned.updatedAt = '2026-12-31T23:59:59.000Z';
    cloned.description = 'Updated editorial description';
    cloned.name = 'Renamed view label';
    expect(computeInputFingerprint(cloned)).toBe(baseFingerprint);

    // Job duration change alters fingerprint
    const durChanged = cloneScenario(base);
    durChanged.jobs[1].duration += 1;
    expect(computeInputFingerprint(durChanged)).not.toBe(baseFingerprint);

    // Locked flag change alters fingerprint
    const lockChanged = cloneScenario(base);
    lockChanged.jobs[1].locked = true;
    lockChanged.jobs[1].fixedStartSlot = 7;
    expect(computeInputFingerprint(lockChanged)).not.toBe(baseFingerprint);

    // Downtime change alters fingerprint
    const downtimeChanged = cloneScenario(base);
    downtimeChanged.machine.downtimeWindows[0].endSlot = 14;
    expect(computeInputFingerprint(downtimeChanged)).not.toBe(baseFingerprint);

    // Tariff price change alters fingerprint
    const tariffChanged = cloneScenario(base);
    tariffChanged.tariffs[16].pricePerKwh = 0.42;
    expect(computeInputFingerprint(tariffChanged)).not.toBe(baseFingerprint);
  });

  it('handles Node environment without window safely without throwing', () => {
    Reflect.deleteProperty(globalThis, 'window');

    const scenario = getDefaultScenario();
    expect(() => savePersistedScenario(scenario)).not.toThrow();
    expect(loadPersistedScenario()).toBeNull();
    expect(() => clearPersistedScenario()).not.toThrow();

    expect(loadAcceptedHistory()).toEqual([]);
    const record: AcceptedScheduleRecord = {
      acceptanceId: 'acc-node-1',
      acceptedAt: '2026-01-15T10:00:00.000Z',
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      isSampleData: true,
      optimalityStatus: 'proven_optimal',
      baselineCost: 140.6,
      acceptedCost: 122.2,
      costSavings: 18.4,
      costSavingsPct: 13.09,
      totalEnergyKwh: 690,
      onTimeJobs: 7,
      totalJobs: 7,
      placements: [],
      summaryBullets: [],
      inputFingerprint: computeInputFingerprint(scenario),
    };
    const saved = saveAcceptedRecord(record);
    expect(saved).toHaveLength(1);
    expect(saved[0].acceptanceId).toBe('acc-node-1');
    expect(() => clearAcceptedHistory()).not.toThrow();
  });

  it('persists scenarios, caps accepted history at 25 entries, and handles storage/JSON errors safely', () => {
    const mockStorage = createMockStorage();
    Object.defineProperty(globalThis, 'window', {
      value: { localStorage: mockStorage },
      configurable: true,
      writable: true,
    });

    const scenario = getDefaultScenario();
    savePersistedScenario(scenario);
    expect(loadPersistedScenario()).toEqual(scenario);

    clearPersistedScenario();
    expect(loadPersistedScenario()).toBeNull();

    // Corrupted JSON falls back cleanly
    mockStorage.setItem('energyshift.activeScenario.v1', '{not-json');
    expect(loadPersistedScenario()).toBeNull();

    // History cap at 25 most recent records
    for (let i = 1; i <= 30; i += 1) {
      saveAcceptedRecord({
        acceptanceId: `acc-${i}`,
        acceptedAt: `2026-01-15T10:${String(i).padStart(2, '0')}:00.000Z`,
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        isSampleData: true,
        optimalityStatus: 'proven_optimal',
        baselineCost: 140.6,
        acceptedCost: 122.2,
        costSavings: 18.4,
        costSavingsPct: 13.09,
        totalEnergyKwh: 690,
        onTimeJobs: 7,
        totalJobs: 7,
        placements: [],
        summaryBullets: [],
        inputFingerprint: computeInputFingerprint(scenario),
      });
    }

    const history = loadAcceptedHistory();
    expect(history).toHaveLength(25);
    expect(history[0].acceptanceId).toBe('acc-30');
    expect(history[24].acceptanceId).toBe('acc-6');

    clearAcceptedHistory();
    expect(loadAcceptedHistory()).toEqual([]);

    // Quota errors do not throw
    Object.defineProperty(globalThis, 'window', {
      value: { localStorage: createMockStorage({ throwOnSet: true }) },
      configurable: true,
      writable: true,
    });
    expect(() => savePersistedScenario(scenario)).not.toThrow();
    expect(() =>
      saveAcceptedRecord({
        acceptanceId: 'acc-quota',
        acceptedAt: '2026-01-15T12:00:00.000Z',
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        isSampleData: true,
        optimalityStatus: 'proven_optimal',
        baselineCost: 100,
        acceptedCost: 80,
        costSavings: 20,
        costSavingsPct: 20,
        totalEnergyKwh: 200,
        onTimeJobs: 3,
        totalJobs: 3,
        placements: [],
        summaryBullets: [],
        inputFingerprint: computeInputFingerprint(scenario),
      })
    ).not.toThrow();
  });

  it('rejects malformed nested persisted scenarios/records and omits stale accepted metadata from exports', () => {
    const mockStorage = createMockStorage();
    Object.defineProperty(globalThis, 'window', {
      value: { localStorage: mockStorage },
      configurable: true,
      writable: true,
    });

    const base = getDefaultScenario();

    // Missing workingWindows/downtimeWindows or malformed tariff tier -> null
    const badNested = {
      ...base,
      tariffs: base.tariffs.slice(0, 5),
    };
    mockStorage.setItem('energyshift.activeScenario.v1', JSON.stringify(badNested));
    expect(loadPersistedScenario()).toBeNull();

    // Accepted record with NaN/null cost -> filtered out cleanly
    const badHistory = [
      {
        acceptanceId: 'acc-bad',
        acceptedAt: '2026-01-15T10:00:00.000Z',
        scenarioId: base.id,
        scenarioName: base.name,
        isSampleData: true,
        optimalityStatus: 'proven_optimal',
        baselineCost: 'NaN',
        acceptedCost: 80,
        costSavings: 20,
        costSavingsPct: 20,
        totalEnergyKwh: 200,
        onTimeJobs: 3,
        totalJobs: 3,
        placements: [],
        summaryBullets: [],
        inputFingerprint: computeInputFingerprint(base),
      },
    ];
    mockStorage.setItem('energyshift.acceptedHistory.v1', JSON.stringify(badHistory));
    expect(loadAcceptedHistory()).toEqual([]);

    // Stale acceptedRecord (fingerprint mismatch or infeasible result) omitted from exports
    const result = buildMockOptimizationResult(base);
    const staleAccepted: AcceptedScheduleRecord = {
      acceptanceId: 'acc-stale',
      acceptedAt: '2026-01-15T09:30:00.000Z',
      scenarioId: base.id,
      scenarioName: base.name,
      isSampleData: true,
      optimalityStatus: 'proven_optimal',
      baselineCost: 69.6,
      acceptedCost: 31.2,
      costSavings: 38.4,
      costSavingsPct: 55.17,
      totalEnergyKwh: 330,
      onTimeJobs: 2,
      totalJobs: 2,
      placements: result.proposed!.placements,
      summaryBullets: [],
      inputFingerprint: 'esfp-stale0000',
    };
    const staleCsv = exportScheduleCsv(base, result, staleAccepted);
    expect(staleCsv).toContain('# Accepted: NO');
    const staleJson = JSON.parse(exportScheduleJson(base, result, staleAccepted));
    expect(staleJson.acceptedRecord).toBeNull();
  });
});
