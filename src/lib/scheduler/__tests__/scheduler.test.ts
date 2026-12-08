import { describe, expect, it } from 'vitest';
import type { SchedulerModuleContract } from '@/lib/contracts';
import type {
  JobInput,
  MachineConfig,
  ScenarioData,
  TariffSlot,
} from '@/types/energyshift';
import {
  buildDeterministicExplanations,
  computeBaselineSchedule,
  formatSlotRange,
  formatSlotTime,
  getAvailableSlotMask,
  groupTariffBlocks,
  optimizeSchedule,
  schedulerApi,
  validateJobInput,
  validateScenario,
} from '../index';
import { round4 } from '../validator';

function makeMachine(overrides?: Partial<MachineConfig>): MachineConfig {
  const horizonSlots = overrides?.horizonSlots ?? 24;
  return {
    machineId: 'press-1',
    machineName: 'Hydraulic Press 01',
    horizonSlots,
    slotMinutes: 60,
    startHourOfDay: 0,
    currencySymbol: '$',
    workingWindows: [{ id: 'w1', label: 'Full Day', startSlot: 0, endSlot: horizonSlots }],
    downtimeWindows: [],
    ...overrides,
  };
}

function makeTariffs(prices: number[], tiers?: TariffSlot['tier'][]): TariffSlot[] {
  return prices.map((price, slot) => {
    const tier =
      tiers?.[slot] ??
      (price >= 0.3 ? 'peak' : price >= 0.15 ? 'shoulder' : 'off-peak');
    const periodLabel =
      tier === 'peak' ? 'Peak' : tier === 'shoulder' ? 'Shoulder' : 'Off-Peak';
    return {
      slot,
      pricePerKwh: price,
      periodLabel,
      tier,
    };
  });
}

function makeJob(overrides: Partial<JobInput> & { id: string }): JobInput {
  return {
    name: `Job ${overrides.id}`,
    duration: 2,
    energyPerSlot: 10,
    earliestStart: 0,
    dueTime: 24,
    locked: false,
    started: false,
    fixedStartSlot: null,
    ...overrides,
  };
}

function makeScenario(overrides?: Partial<ScenarioData>): ScenarioData {
  const machine = overrides?.machine ?? makeMachine();
  const prices = Array.from({ length: machine.horizonSlots }, (_, slot) =>
    slot >= 12 && slot < 18 ? 0.36 : slot >= 7 && slot < 12 ? 0.18 : 0.08
  );
  return {
    id: 'test-scenario',
    name: 'Test Scenario',
    description: 'Unit test scenario',
    isSampleData: false,
    machine,
    tariffs: overrides?.tariffs ?? makeTariffs(prices),
    jobs: overrides?.jobs ?? [makeJob({ id: 'j1' })],
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

/**
 * Exhaustive brute-force oracle for small scenarios (verifies exact global optimum).
 */
function bruteForceOptimalCost(scenario: ScenarioData): number | null {
  const avail = getAvailableSlotMask(scenario.machine);
  const horizon = scenario.machine.horizonSlots;
  const fixedOccupied = new Array<boolean>(horizon).fill(false);
  let fixedCost = 0;

  for (const job of scenario.jobs) {
    if (job.locked || job.started) {
      const s = job.fixedStartSlot!;
      if (s < job.earliestStart || s + job.duration > job.dueTime) {
        return null;
      }
      for (let t = s; t < s + job.duration; t++) {
        if (!avail[t] || fixedOccupied[t]) {
          return null;
        }
        fixedOccupied[t] = true;
        fixedCost += job.energyPerSlot * scenario.tariffs[t].pricePerKwh;
      }
    }
  }

  const flex = scenario.jobs.filter((j) => !(j.locked || j.started));
  let best = Infinity;

  function search(idx: number, occ: boolean[], accCost: number): void {
    if (idx === flex.length) {
      if (accCost < best) {
        best = accCost;
      }
      return;
    }
    const job = flex[idx];
    for (let s = job.earliestStart; s <= job.dueTime - job.duration; s++) {
      let ok = true;
      let jobCost = 0;
      for (let t = s; t < s + job.duration; t++) {
        if (!avail[t] || occ[t]) {
          ok = false;
          break;
        }
        jobCost += job.energyPerSlot * scenario.tariffs[t].pricePerKwh;
      }
      if (!ok) {
        continue;
      }
      for (let t = s; t < s + job.duration; t++) {
        occ[t] = true;
      }
      search(idx + 1, occ, accCost + jobCost);
      for (let t = s; t < s + job.duration; t++) {
        occ[t] = false;
      }
    }
  }

  search(0, [...fixedOccupied], fixedCost);
  return Number.isFinite(best) ? round4(best) : null;
}

describe('EnergyShift Scheduler Contract & Helpers', () => {
  it('exposes SchedulerModuleContract via schedulerApi', () => {
    const contract: SchedulerModuleContract = schedulerApi;
    expect(typeof contract.validateScenario).toBe('function');
    expect(typeof contract.validateJobInput).toBe('function');
    expect(typeof contract.optimizeSchedule).toBe('function');
    expect(typeof contract.formatSlotTime).toBe('function');
    expect(typeof contract.formatSlotRange).toBe('function');
    expect(typeof contract.getAvailableSlotMask).toBe('function');
    expect(typeof contract.groupTariffBlocks).toBe('function');
  });

  it('computes getAvailableSlotMask accurately including empty workingWindows and downtime exclusions', () => {
    const emptyMachine = makeMachine({ workingWindows: [] });
    expect(getAvailableSlotMask(emptyMachine)).toEqual(Array(24).fill(false));

    const machine = makeMachine({
      horizonSlots: 10,
      workingWindows: [
        { id: 'w1', label: 'Morning', startSlot: 1, endSlot: 5 },
        { id: 'w2', label: 'Afternoon', startSlot: 6, endSlot: 9 },
      ],
      downtimeWindows: [{ id: 'd1', reason: 'PM', startSlot: 3, endSlot: 7 }],
    });
    expect(getAvailableSlotMask(machine)).toEqual([
      false, // 0 outside working
      true,  // 1
      true,  // 2
      false, // 3 downtime
      false, // 4 downtime
      false, // 5 outside working & downtime
      false, // 6 downtime
      true,  // 7
      true,  // 8
      false, // 9 outside working
    ]);
  });

  it('formats 60-min, 30-min, shifted-start, and 24:00 boundary slot times cleanly', () => {
    const m24 = makeMachine({ horizonSlots: 24, slotMinutes: 60, startHourOfDay: 0 });
    expect(formatSlotTime(0, m24)).toBe('00:00');
    expect(formatSlotTime(5, m24)).toBe('05:00');
    expect(formatSlotTime(12, m24)).toBe('12:00');
    expect(formatSlotTime(24, m24)).toBe('24:00');
    expect(formatSlotRange(5, 12, m24)).toBe('05:00 - 12:00');
    expect(formatSlotRange(20, 24, m24)).toBe('20:00 - 24:00');

    const m30 = makeMachine({ horizonSlots: 48, slotMinutes: 30, startHourOfDay: 0 });
    expect(formatSlotTime(11, m30)).toBe('05:30');
    expect(formatSlotRange(11, 14, m30)).toBe('05:30 - 07:00');
    expect(formatSlotTime(48, m30)).toBe('24:00');

    const mShifted = makeMachine({ horizonSlots: 24, slotMinutes: 60, startHourOfDay: 6 });
    expect(formatSlotTime(0, mShifted)).toBe('06:00');
    expect(formatSlotTime(18, mShifted)).toBe('00:00');
    expect(formatSlotRange(16, 18, mShifted)).toBe('22:00 - 24:00');
    expect(formatSlotRange(18, 20, mShifted)).toBe('00:00 - 02:00');
  });

  it('groups contiguous identical tariffs into TariffPeriodBlock[] without mutating input', () => {
    const unsorted: TariffSlot[] = [
      { slot: 3, pricePerKwh: 0.3, periodLabel: 'Peak', tier: 'peak' },
      { slot: 0, pricePerKwh: 0.1, periodLabel: 'Off-Peak', tier: 'off-peak' },
      { slot: 2, pricePerKwh: 0.3, periodLabel: 'Peak', tier: 'peak' },
      { slot: 1, pricePerKwh: 0.1, periodLabel: 'Off-Peak', tier: 'off-peak' },
      { slot: 4, pricePerKwh: 0.3, periodLabel: 'Peak Special', tier: 'peak' },
      { slot: 5, pricePerKwh: 0.3, periodLabel: 'Peak Special', tier: 'custom' },
    ];
    const snapshot = JSON.stringify(unsorted);
    const blocks = groupTariffBlocks(unsorted);

    expect(JSON.stringify(unsorted)).toBe(snapshot);
    expect(blocks).toHaveLength(4);
    expect(blocks[0]).toMatchObject({ startSlot: 0, endSlot: 2, pricePerKwh: 0.1, tier: 'off-peak', label: 'Off-Peak' });
    expect(blocks[1]).toMatchObject({ startSlot: 2, endSlot: 4, pricePerKwh: 0.3, tier: 'peak', label: 'Peak' });
    expect(blocks[2]).toMatchObject({ startSlot: 4, endSlot: 5, pricePerKwh: 0.3, tier: 'peak', label: 'Peak Special' });
    expect(blocks[3]).toMatchObject({ startSlot: 5, endSlot: 6, pricePerKwh: 0.3, tier: 'custom', label: 'Peak Special' });
  });
});

describe('Scenario & Job Validation', () => {
  it('flags empty workingWindows and empty jobs with clear guidance', () => {
    const noWin = makeScenario({
      machine: makeMachine({ workingWindows: [] }),
    });
    expect(validateScenario(noWin).some((i) => i.message.includes('working window'))).toBe(true);

    const noJobs = makeScenario({ jobs: [] });
    expect(validateScenario(noJobs).some((i) => i.message.includes('at least one job'))).toBe(true);
  });

  it('rejects invalid machine bounds, tariff gaps, duplicate job ids, and bad pinned slots', () => {
    const badScenario = makeScenario({
      machine: makeMachine({
        horizonSlots: 0,
        slotMinutes: 0,
        workingWindows: [{ id: 'w1', label: 'Bad', startSlot: 5, endSlot: 5 }],
        downtimeWindows: [{ id: 'd1', reason: 'Bad', startSlot: -1, endSlot: 3 }],
      }),
      tariffs: [{ slot: 1, pricePerKwh: -0.5, periodLabel: 'Bad', tier: 'peak' }],
      jobs: [
        makeJob({ id: 'dup', name: '', duration: 0, energyPerSlot: -1, earliestStart: 3, dueTime: 2 }),
        makeJob({ id: 'dup', locked: true, fixedStartSlot: null }),
      ],
    });

    const issues = validateScenario(badScenario);
    expect(issues.length).toBeGreaterThanOrEqual(8);

    const result = optimizeSchedule(badScenario);
    expect(result.feasible).toBe(false);
    expect(result.optimalityStatus).toBe('infeasible');
    expect(result.validationIssues.length).toBeGreaterThan(0);
    expect(result.infeasibility?.details[0].code).toBe('validation_error');
  });

  it('validateJobInput checks locked fixedStartSlot bounds without failing valid structural inputs', () => {
    const badLocked = makeJob({ id: 'l1', locked: true, duration: 3, fixedStartSlot: 22 });
    expect(validateJobInput(badLocked, 24).length).toBe(1);

    // Structurally within [0, 24] even though outside [earliestStart, dueTime) -> handled by optimizer Step 2
    const windowViolatingLocked = makeJob({
      id: 'l2',
      locked: true,
      duration: 2,
      earliestStart: 5,
      dueTime: 10,
      fixedStartSlot: 2,
    });
    expect(validateJobInput(windowViolatingLocked, 24)).toHaveLength(0);
  });
});

describe('Baseline Scheduler & Fallback Solver', () => {
  it('places jobs deterministically in EDD order (dueTime ASC, earliestStart ASC, id ASC)', () => {
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 10 }),
      tariffs: makeTariffs(Array(10).fill(0.1)),
      jobs: [
        makeJob({ id: 'b', dueTime: 8, earliestStart: 0, duration: 2 }),
        makeJob({ id: 'a', dueTime: 6, earliestStart: 0, duration: 2 }),
        makeJob({ id: 'c', dueTime: 8, earliestStart: 0, duration: 2 }),
      ],
    });

    const baseline = computeBaselineSchedule(scenario)!;
    expect(baseline.policyLabel).toBe('Baseline Dispatch (EDD Earliest Available)');
    expect(baseline.placements.map((p) => [p.jobId, p.startSlot])).toEqual([
      ['a', 0],
      ['b', 2],
      ['c', 4],
    ]);
  });

  it('uses earliest-feasible Branch-and-Bound fallback when greedy EDD encounters an order conflict', () => {
    // Greedy EDD sorts j1 (dueTime=4) before j2 (dueTime=5):
    // j1 takes [2, 3), splitting [0, 5) into [0, 2) and [3, 5), leaving no contiguous 3-slot block for j2!
    // Exact feasibility fallback finds j2@[0,3) and j1@[3,4).
    const scenario = makeScenario({
      machine: makeMachine({
        horizonSlots: 6,
        workingWindows: [{ id: 'w1', label: 'Shift', startSlot: 0, endSlot: 6 }],
      }),
      tariffs: makeTariffs([0.1, 0.1, 0.1, 0.2, 0.2, 0.2]),
      jobs: [
        makeJob({ id: 'j1', earliestStart: 2, dueTime: 4, duration: 1, energyPerSlot: 5 }),
        makeJob({ id: 'j2', earliestStart: 0, dueTime: 5, duration: 3, energyPerSlot: 5 }),
      ],
    });

    const baseline = computeBaselineSchedule(scenario)!;
    expect(baseline).not.toBeNull();
    expect(baseline.policyLabel).toBe(
      'Baseline Dispatch (Earliest Feasible — greedy EDD conflicted)'
    );
    expect(baseline.placements.find((p) => p.jobId === 'j2')?.startSlot).toBe(0);
    expect(baseline.placements.find((p) => p.jobId === 'j1')?.startSlot).toBe(3);
  });
});

describe('Exact Branch-and-Bound Energy-Cost Optimizer', () => {
  it('matches brute-force global optimum across deterministic tricky & pseudo-random instances', () => {
    // Deterministic LCG for reproducible brute-force verification across 15 diverse scenarios
    let seed = 421337;
    const nextRand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let trial = 0; trial < 15; trial++) {
      const horizon = 12;
      const prices = Array.from({ length: horizon }, () =>
        round4(0.05 + Math.floor(nextRand() * 8) * 0.05)
      );
      const downSlot = 4 + Math.floor(nextRand() * 4);
      const machine = makeMachine({
        horizonSlots: horizon,
        workingWindows: [{ id: 'w1', label: 'All', startSlot: 0, endSlot: horizon }],
        downtimeWindows:
          trial % 3 === 0
            ? [{ id: 'd1', reason: 'PM', startSlot: downSlot, endSlot: downSlot + 1 }]
            : [],
      });

      const jobs: JobInput[] = [];
      const jobCount = 5;
      for (let i = 0; i < jobCount; i++) {
        const dur = 1 + Math.floor(nextRand() * 2);
        const es = Math.floor(nextRand() * (horizon - dur - 2));
        const due = es + dur + 1 + Math.floor(nextRand() * (horizon - es - dur));
        jobs.push(
          makeJob({
            id: `j${i}`,
            duration: dur,
            energyPerSlot: 2 + Math.floor(nextRand() * 15),
            earliestStart: es,
            dueTime: Math.min(horizon, due),
          })
        );
      }

      // Pin job 0 on every 4th trial if valid
      if (trial % 4 === 1) {
        const j0 = jobs[0];
        const candStart = j0.earliestStart;
        if (candStart !== downSlot && candStart + j0.duration - 1 !== downSlot) {
          j0.locked = true;
          j0.fixedStartSlot = candStart;
        }
      }

      const scenario = makeScenario({
        machine,
        tariffs: makeTariffs(prices),
        jobs,
      });

      const oracleBest = bruteForceOptimalCost(scenario);
      const result = optimizeSchedule(scenario);

      if (oracleBest === null) {
        expect(result.feasible).toBe(false);
        expect(result.optimalityStatus).toBe('infeasible');
      } else {
        expect(result.feasible).toBe(true);
        expect(result.optimalityStatus).toBe('proven_optimal');
        expect(result.searchStats.exhaustive).toBe(true);
        expect(result.proposed!.metrics.totalCost).toBeCloseTo(oracleBest, 4);

        // Verify non-overlapping, available slots, release/deadline, and precision invariants
        const avail = getAvailableSlotMask(machine);
        const used = new Set<number>();
        for (const p of result.proposed!.placements) {
          expect(p.startSlot).toBeGreaterThanOrEqual(p.earliestStart);
          expect(p.endSlot).toBeLessThanOrEqual(p.dueTime);
          expect(p.endSlot - p.startSlot).toBe(p.duration);
          for (let t = p.startSlot; t < p.endSlot; t++) {
            expect(avail[t]).toBe(true);
            expect(used.has(t)).toBe(false);
            used.add(t);
          }
        }
      }
    }
  });

  it('prevents splitting a job across downtime gaps', () => {
    const scenario = makeScenario({
      machine: makeMachine({
        horizonSlots: 8,
        workingWindows: [{ id: 'w1', label: 'All', startSlot: 0, endSlot: 8 }],
        downtimeWindows: [{ id: 'd1', reason: 'Cleaning', startSlot: 2, endSlot: 3 }],
      }),
      tariffs: makeTariffs([0.05, 0.05, 0.99, 0.25, 0.25, 0.25, 0.99, 0.99]),
      jobs: [
        makeJob({
          id: 'batch-1',
          duration: 3,
          earliestStart: 0,
          dueTime: 7,
          energyPerSlot: 10,
        }),
      ],
    });

    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(true);
    expect(result.optimalityStatus).toBe('proven_optimal');
    // Slots [0,2) only have 2 contiguous slots; [3,6) is the only valid 3-slot block avoiding slot 2
    expect(result.proposed!.placements[0].startSlot).toBe(3);
    expect(result.proposed!.placements[0].endSlot).toBe(6);
  });

  it('respects locked and started jobs without moving them', () => {
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 8 }),
      tariffs: makeTariffs([0.5, 0.5, 0.1, 0.1, 0.5, 0.5, 0.05, 0.05]),
      jobs: [
        makeJob({
          id: 'started-job',
          duration: 2,
          energyPerSlot: 20,
          earliestStart: 0,
          dueTime: 8,
          locked: false,
          started: true,
          fixedStartSlot: 0,
        }),
        makeJob({
          id: 'locked-job',
          duration: 2,
          energyPerSlot: 20,
          earliestStart: 0,
          dueTime: 8,
          locked: true,
          started: false,
          fixedStartSlot: 4,
        }),
        makeJob({
          id: 'flex-job',
          duration: 2,
          energyPerSlot: 15,
          earliestStart: 0,
          dueTime: 8,
        }),
      ],
    });

    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(true);
    expect(result.optimalityStatus).toBe('proven_optimal');
    expect(result.savings?.jobsLockedOrStarted).toBe(2);
    expect(result.savings?.jobsMoved).toBe(1);

    const pStarted = result.proposed!.placements.find((p) => p.jobId === 'started-job')!;
    const pLocked = result.proposed!.placements.find((p) => p.jobId === 'locked-job')!;
    const pFlex = result.proposed!.placements.find((p) => p.jobId === 'flex-job')!;
    expect(pStarted.startSlot).toBe(0);
    expect(pLocked.startSlot).toBe(4);
    expect(pFlex.startSlot).toBe(6);
  });

  it('handles displacement tradeoffs and maintains zero penny drift in sums', () => {
    // Slots [0,2) cost 0.10/kWh; [2,4) cost 0.50/kWh.
    // Job A (light, id='a', dueTime=4): EDD places 'a' at [0,2) ($2.00) and heavy 'b' at [2,4) ($50.00).
    // Optimal swaps them: 'b' at [0,2) ($10.00) and 'a' displaced to [2,4) ($10.00), saving $32.00 net!
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 4 }),
      tariffs: makeTariffs([0.1, 0.1, 0.5, 0.5], ['off-peak', 'off-peak', 'peak', 'peak']),
      jobs: [
        makeJob({ id: 'a', name: 'Light Trim', duration: 2, energyPerSlot: 10, earliestStart: 0, dueTime: 4 }),
        makeJob({ id: 'b', name: 'Heavy Furnace', duration: 2, energyPerSlot: 50, earliestStart: 0, dueTime: 4 }),
      ],
    });

    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(true);
    expect(result.optimalityStatus).toBe('proven_optimal');
    expect(result.baseline!.metrics.totalCost).toBe(52);
    expect(result.proposed!.metrics.totalCost).toBe(20);
    expect(result.savings!.costDelta).toBe(32);

    const moveA = result.explanations!.jobMoves.find((m) => m.jobId === 'a')!;
    const moveB = result.explanations!.jobMoves.find((m) => m.jobId === 'b')!;
    expect(moveA.category).toBe('displacement_tradeoff');
    expect(moveA.costDelta).toBe(8);
    expect(moveA.detail).toContain('32.00');
    expect(moveB.category).toBe('peak_avoidance');
    expect(moveB.costDelta).toBe(-40);

    // Mathematical invariants
    const sumPlacementCosts = round4(
      result.proposed!.placements.reduce((s, p) => s + p.totalCost, 0)
    );
    expect(sumPlacementCosts).toBe(result.proposed!.metrics.totalCost);

    const sumMoveDeltas = round4(
      result.explanations!.jobMoves.reduce((s, m) => s + m.costDelta, 0)
    );
    expect(sumMoveDeltas).toBe(
      round4(-(result.baseline!.metrics.totalCost - result.proposed!.metrics.totalCost))
    );
    expect(result.baseline!.metrics.totalEnergyKwh).toBe(
      result.proposed!.metrics.totalEnergyKwh
    );
  });

  it('prevents zero-savings schedule churn when baseline is already optimal', () => {
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 8 }),
      tariffs: makeTariffs(Array(8).fill(0.15), Array(8).fill('shoulder')),
      jobs: [
        makeJob({ id: 'j1', duration: 2, earliestStart: 0, dueTime: 6 }),
        makeJob({ id: 'j2', duration: 2, earliestStart: 1, dueTime: 8 }),
      ],
    });

    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(true);
    expect(result.optimalityStatus).toBe('proven_optimal');
    expect(result.savings!.costDelta).toBe(0);
    expect(result.savings!.jobsMoved).toBe(0);
    for (const move of result.explanations!.jobMoves) {
      expect(move.category).toBe('unchanged_optimal');
      expect(move.slotShift).toBe(0);
    }
  });

  it('handles zero-energy jobs, zero-price tariffs, and 168-slot multi-word bitmasks', () => {
    const horizon = 168;
    const prices = Array.from({ length: horizon }, (_, t) => (t >= 150 ? 0 : 0.2));
    const scenario = makeScenario({
      machine: makeMachine({
        horizonSlots: horizon,
        workingWindows: [{ id: 'w1', label: 'Week', startSlot: 0, endSlot: horizon }],
      }),
      tariffs: makeTariffs(
        prices,
        prices.map((p) => (p === 0 ? 'off-peak' : 'shoulder'))
      ),
      jobs: [
        makeJob({ id: 'zero-e', duration: 4, energyPerSlot: 0, earliestStart: 10, dueTime: 40 }),
        makeJob({ id: 'late-j', duration: 5, energyPerSlot: 12.345, earliestStart: 0, dueTime: 168 }),
      ],
    });

    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(true);
    expect(result.optimalityStatus).toBe('proven_optimal');
    expect(result.proposed!.metrics.totalCost).toBe(0);
    expect(result.savings!.costSavingsPct).toBe(100);

    const latePlacement = result.proposed!.placements.find((p) => p.jobId === 'late-j')!;
    expect(latePlacement.startSlot).toBeGreaterThanOrEqual(150);

    const zeroPlacement = result.proposed!.placements.find((p) => p.jobId === 'zero-e')!;
    expect(zeroPlacement.totalCost).toBe(0);
    expect(Number.isFinite(zeroPlacement.avgPricePerKwh)).toBe(true);
  });

  it('never labels a budget-limited search as proven_optimal (returns heuristic_recommendation)', () => {
    // 8 flexible jobs with identical wide windows and varied prices so B&B cannot finish in 2 nodes
    const prices = Array.from({ length: 24 }, (_, t) =>
      round4(0.1 + ((t * 7) % 11) * 0.03)
    );
    const jobs = Array.from({ length: 8 }, (_, idx) =>
      makeJob({
        id: `h${idx}`,
        duration: 2,
        energyPerSlot: 5 + idx * 3,
        earliestStart: 0,
        dueTime: 24,
      })
    );

    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 24 }),
      tariffs: makeTariffs(prices),
      jobs,
    });

    const result = optimizeSchedule(scenario, { nodeBudget: 2 });
    expect(result.feasible).toBe(true);
    expect(result.optimalityStatus).toBe('heuristic_recommendation');
    expect(result.algorithmName).toBe('Bounded Search Heuristic (Exact Node Budget Reached)');
    expect(result.searchStats.exhaustive).toBe(false);
    expect(result.searchStats.nodesExplored).toBeLessThanOrEqual(2);
    expect(result.searchStats.nodeBudget).toBe(2);
    expect(result.proposed?.policyLabel.toLowerCase()).not.toContain('optimal');
    for (const move of result.explanations?.jobMoves ?? []) {
      expect(move.headline.toLowerCase()).not.toContain('already optimal');
    }
    for (const bullet of result.explanations?.summaryBullets ?? []) {
      expect(bullet.toLowerCase()).not.toContain('cost-optimal');
    }
  });
});

describe('Infeasibility Diagnostics & MUS Analyzer', () => {
  it('diagnoses pinned job window violations, downtime overlaps, and locked-job collisions', () => {
    // 1) Locked job outside its [earliestStart, dueTime) AND overlapping downtime
    const s1 = makeScenario({
      machine: makeMachine({
        horizonSlots: 10,
        downtimeWindows: [{ id: 'd1', reason: 'PM', startSlot: 2, endSlot: 3 }],
      }),
      tariffs: makeTariffs(Array(10).fill(0.1)),
      jobs: [
        makeJob({
          id: 'bad-pin',
          duration: 3,
          earliestStart: 4,
          dueTime: 10,
          locked: true,
          fixedStartSlot: 1,
        }),
      ],
    });
    const r1 = optimizeSchedule(s1);
    expect(r1.feasible).toBe(false);
    expect(r1.optimalityStatus).toBe('infeasible');
    const codes1 = r1.infeasibility!.details.map((d) => d.code);
    expect(codes1).toContain('job_window_impossible');
    expect(codes1).toContain('downtime_or_working_window');

    // 2) Two locked jobs overlapping each other
    const s2 = makeScenario({
      machine: makeMachine({ horizonSlots: 10 }),
      tariffs: makeTariffs(Array(10).fill(0.1)),
      jobs: [
        makeJob({ id: 'p1', duration: 3, earliestStart: 0, dueTime: 10, locked: true, fixedStartSlot: 2 }),
        makeJob({ id: 'p2', duration: 3, earliestStart: 0, dueTime: 10, started: true, fixedStartSlot: 4 }),
      ],
    });
    const r2 = optimizeSchedule(s2);
    expect(r2.feasible).toBe(false);
    const conflict2 = r2.infeasibility!.details.find((d) => d.code === 'locked_job_conflict')!;
    expect(conflict2.affectedJobIds.sort()).toEqual(['p1', 'p2']);
    expect(conflict2.conflictingSlots).toEqual([4]);

    // 3) Flexible job blocked completely by a locked job
    const s3 = makeScenario({
      machine: makeMachine({ horizonSlots: 10 }),
      tariffs: makeTariffs(Array(10).fill(0.1)),
      jobs: [
        makeJob({ id: 'blocker', duration: 4, earliestStart: 0, dueTime: 10, locked: true, fixedStartSlot: 2 }),
        makeJob({ id: 'blocked-flex', duration: 3, earliestStart: 2, dueTime: 7 }),
      ],
    });
    const r3 = optimizeSchedule(s3);
    expect(r3.feasible).toBe(false);
    const conflict3 = r3.infeasibility!.details.find((d) => d.code === 'locked_job_conflict')!;
    expect(conflict3.affectedJobIds).toContain('blocked-flex');
    expect(conflict3.affectedJobIds).toContain('blocker');
  });

  it('diagnoses global capacity_overflow', () => {
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 6 }),
      tariffs: makeTariffs(Array(6).fill(0.1)),
      jobs: [
        makeJob({ id: 'c1', duration: 3, earliestStart: 0, dueTime: 6 }),
        makeJob({ id: 'c2', duration: 3, earliestStart: 0, dueTime: 6 }),
        makeJob({ id: 'c3', duration: 2, earliestStart: 0, dueTime: 6 }),
      ],
    });

    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(false);
    expect(result.optimalityStatus).toBe('infeasible');
    expect(result.infeasibility!.details.some((d) => d.code === 'capacity_overflow')).toBe(true);
  });

  it('computes Minimal Unsatisfiable Subset (MUS) isolating only the conflicting jobs', () => {
    // Global capacity = 12 slots, total duration = 10 <= 12 (NO capacity overflow).
    // Innocent loose jobs: loose1 [0,12) dur 2, loose2 [0,12) dur 2.
    // Conflicting tight subset in [4, 7) (3 available slots): tight1 dur 2, tight2 dur 2 -> demand 4 > 3!
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 12 }),
      tariffs: makeTariffs(Array(12).fill(0.1)),
      jobs: [
        makeJob({ id: 'loose1', duration: 2, earliestStart: 0, dueTime: 12 }),
        makeJob({ id: 'tight1', duration: 2, earliestStart: 4, dueTime: 7 }),
        makeJob({ id: 'loose2', duration: 2, earliestStart: 0, dueTime: 12 }),
        makeJob({ id: 'tight2', duration: 2, earliestStart: 4, dueTime: 7 }),
      ],
    });

    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(false);
    expect(result.optimalityStatus).toBe('infeasible');

    const subsetDetail = result.infeasibility!.details.find(
      (d) => d.code === 'subset_contention'
    )!;
    expect(subsetDetail).toBeDefined();
    expect(subsetDetail.affectedJobIds.sort()).toEqual(['tight1', 'tight2']);
    expect(subsetDetail.conflictingSlots).toEqual([4, 5, 6]);
    expect(subsetDetail.suggestedFix.length).toBeGreaterThan(10);
  });

  it('detects fragmentation subset_contention via MUS even when demand <= supply', () => {
    // [0, 5) has 5 available slots.
    // frag-mid [1, 4) dur 2 MUST sit inside {1,2} or {2,3}, leaving no 3-slot contiguous gap in [0, 5) for frag-long!
    // Total demand = 2 + 3 = 5 <= 5, yet infeasible!
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 10 }),
      tariffs: makeTariffs(Array(10).fill(0.1)),
      jobs: [
        makeJob({ id: 'innocent', duration: 2, earliestStart: 5, dueTime: 10 }),
        makeJob({ id: 'frag-mid', duration: 2, earliestStart: 1, dueTime: 4 }),
        makeJob({ id: 'frag-long', duration: 3, earliestStart: 0, dueTime: 5 }),
      ],
    });

    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(false);
    const subsetDetail = result.infeasibility!.details.find(
      (d) => d.code === 'subset_contention'
    )!;
    expect(subsetDetail.affectedJobIds.sort()).toEqual(['frag-long', 'frag-mid']);
  });

  it('reports search_budget_exhausted rather than proven infeasibility when budget runs out before finding any solution', () => {
    // Construct an EDD-conflicting scenario where greedy EDD fails and fallback B&B needs > 1 node
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 10 }),
      tariffs: makeTariffs(Array(10).fill(0.1)),
      jobs: [
        makeJob({ id: 'j1', earliestStart: 2, dueTime: 4, duration: 1 }),
        makeJob({ id: 'j2', earliestStart: 0, dueTime: 5, duration: 3 }),
        makeJob({ id: 'j3', earliestStart: 5, dueTime: 8, duration: 2 }),
        makeJob({ id: 'j4', earliestStart: 7, dueTime: 10, duration: 2 }),
      ],
    });

    const result = optimizeSchedule(scenario, { nodeBudget: 1 });
    expect(result.feasible).toBe(false);
    expect(result.optimalityStatus).toBe('infeasible');
    expect(result.searchStats.exhaustive).toBe(false);
    expect(
      result.infeasibility!.details.some((d) => d.code === 'search_budget_exhausted')
    ).toBe(true);
  });
});

describe('Explainer Edge Cases', () => {
  it('covers cost_reduction when moving to a cheaper non-peak window and handles null baseline gracefully', () => {
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 6 }),
      tariffs: makeTariffs(
        [0.25, 0.25, 0.08, 0.08, 0.25, 0.25],
        ['shoulder', 'shoulder', 'off-peak', 'off-peak', 'shoulder', 'shoulder']
      ),
      jobs: [
        makeJob({ id: 'c-job', duration: 2, energyPerSlot: 10, earliestStart: 0, dueTime: 6 }),
      ],
    });

    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(true);
    const move = result.explanations!.jobMoves[0];
    expect(move.category).toBe('cost_reduction');
    expect(move.costDelta).toBe(-3.4);
    expect(move.slotShift).toBe(2);

    const fallbackExp = buildDeterministicExplanations(
      scenario,
      null,
      result.proposed!
    );
    expect(fallbackExp.jobMoves[0].baselineStartSlot).toBeNull();
    expect(fallbackExp.summaryBullets.length).toBeGreaterThanOrEqual(3);
  });

  it('computes partial-peak metrics, utilizationPct, makespanEndSlot, and slackSlots accurately', () => {
    const scenario = makeScenario({
      machine: makeMachine({
        horizonSlots: 8,
        workingWindows: [{ id: 'w1', label: 'Shift', startSlot: 1, endSlot: 7 }],
        downtimeWindows: [{ id: 'd1', reason: 'Check', startSlot: 6, endSlot: 7 }],
      }),
      tariffs: makeTariffs(
        [0.1, 0.1, 0.35, 0.1, 0.1, 0.1, 0.1, 0.1],
        ['off-peak', 'off-peak', 'peak', 'off-peak', 'off-peak', 'off-peak', 'off-peak', 'off-peak']
      ),
      jobs: [
        makeJob({ id: 'p-partial', duration: 2, energyPerSlot: 15, earliestStart: 2, dueTime: 6 }),
      ],
    });

    // Available slots: 1,2,3,4,5 (5 slots)
    const result = optimizeSchedule(scenario);
    expect(result.feasible).toBe(true);
    // Baseline EDD places at [2, 4) -> slot 2 is peak (15 kWh peak)
    expect(result.baseline!.metrics.peakEnergyKwh).toBe(15);
    expect(result.baseline!.metrics.peakCost).toBe(5.25);
    // Optimal moves to [3, 5) (tie with [4, 6), earlier startSlot wins) -> 0 peak kWh
    expect(result.proposed!.placements[0].startSlot).toBe(3);
    expect(result.proposed!.placements[0].slackSlots).toBe(1); // dueTime 6 - endSlot 5
    expect(result.proposed!.metrics.peakEnergyKwh).toBe(0);
    expect(result.proposed!.metrics.utilizationPct).toBe(40); // 2 / 5 * 100
    expect(result.proposed!.metrics.makespanEndSlot).toBe(5);
    expect(result.savings!.peakEnergyAvoidedKwh).toBe(15);
    expect(result.explanations!.jobMoves[0].category).toBe('peak_avoidance');
  });

  it('solves 12-job 48-slot 30-min scenario and EDD-conflicting optimal optimization quickly', () => {
    // 1) EDD conflict resolved and then cost-optimized
    const eddConflictScenario = makeScenario({
      machine: makeMachine({ horizonSlots: 6 }),
      tariffs: makeTariffs([0.4, 0.4, 0.4, 0.1, 0.1, 0.1], ['peak', 'peak', 'peak', 'off-peak', 'off-peak', 'off-peak']),
      jobs: [
        makeJob({ id: 'j1', earliestStart: 2, dueTime: 4, duration: 1, energyPerSlot: 10 }),
        makeJob({ id: 'j2', earliestStart: 0, dueTime: 5, duration: 3, energyPerSlot: 10 }),
      ],
    });
    const eddRes = optimizeSchedule(eddConflictScenario);
    expect(eddRes.feasible).toBe(true);
    expect(eddRes.optimalityStatus).toBe('proven_optimal');
    expect(eddRes.baseline!.policyLabel).toBe(
      'Baseline Dispatch (Earliest Feasible — greedy EDD conflicted)'
    );
    // Optimal shifts j2 to [2,5) and j1 to [1,2)? No, j2 at [2,5) (costs 0.4+0.1+0.1=6) vs [0,3) (12), wait:
    // If j2@[2,5) then j1 can't be in [2,4)! Wait: j1@[2,3) & j2@[3,6) invalid (j2 dueTime=5).
    // So j2 MUST be at [0,3) and j1 at [3,4)! Both baseline and optimal match -> costDelta 0!
    expect(eddRes.proposed!.placements.find((p) => p.jobId === 'j2')?.startSlot).toBe(0);
    expect(eddRes.proposed!.placements.find((p) => p.jobId === 'j1')?.startSlot).toBe(3);

    // 2) 12-job 48-slot (30-min) benchmark
    const prices48 = Array.from({ length: 48 }, (_, t) =>
      t >= 24 && t < 36 ? 0.38 : t >= 14 && t < 24 ? 0.19 : 0.07
    );
    const jobs12 = Array.from({ length: 12 }, (_, idx) =>
      makeJob({
        id: `m-${idx}`,
        duration: idx % 3 === 0 ? 3 : 2,
        energyPerSlot: 5 + idx * 2,
        earliestStart: idx < 4 ? 0 : idx < 8 ? 10 : 20,
        dueTime: idx < 4 ? 26 : idx < 8 ? 38 : 48,
      })
    );
    const largeScenario = makeScenario({
      machine: makeMachine({ horizonSlots: 48, slotMinutes: 30 }),
      tariffs: makeTariffs(prices48),
      jobs: jobs12,
    });
    const largeRes = optimizeSchedule(largeScenario);
    expect(largeRes.feasible).toBe(true);
    expect(largeRes.optimalityStatus).toBe('proven_optimal');
    expect(largeRes.savings!.costDelta).toBeGreaterThan(0);
    expect(largeRes.searchStats.elapsedMs).toBeLessThan(1000);
  });

  it('handles full-downtime working window and locked+flex MUS contention cleanly', () => {
    const allDown = makeScenario({
      machine: makeMachine({
        horizonSlots: 6,
        downtimeWindows: [{ id: 'd1', reason: 'Full Outage', startSlot: 0, endSlot: 6 }],
      }),
      tariffs: makeTariffs(Array(6).fill(0.1)),
      jobs: [makeJob({ id: 'j1', duration: 2, earliestStart: 0, dueTime: 6 })],
    });
    const downRes = optimizeSchedule(allDown);
    expect(downRes.feasible).toBe(false);
    expect(downRes.infeasibility!.details[0].code).toBe('downtime_or_working_window');

    // Locked job at slot 5 + 2 flex jobs with [4, 8) dur 2 + 2 innocent jobs in [0, 4)
    const musLocked = makeScenario({
      machine: makeMachine({ horizonSlots: 10 }),
      tariffs: makeTariffs(Array(10).fill(0.1)),
      jobs: [
        makeJob({ id: 'innocent-a', duration: 2, earliestStart: 0, dueTime: 4 }),
        makeJob({ id: 'innocent-b', duration: 2, earliestStart: 0, dueTime: 4 }),
        makeJob({ id: 'pinned-mid', duration: 1, earliestStart: 4, dueTime: 8, locked: true, fixedStartSlot: 5 }),
        makeJob({ id: 'tight-x', duration: 2, earliestStart: 4, dueTime: 8 }),
        makeJob({ id: 'tight-y', duration: 2, earliestStart: 4, dueTime: 8 }),
      ],
    });
    const musRes = optimizeSchedule(musLocked);
    expect(musRes.feasible).toBe(false);
    const detail = musRes.infeasibility!.details.find((d) => d.code === 'subset_contention')!;
    expect(detail).toBeDefined();
    expect(detail.affectedJobIds.sort()).toEqual(['pinned-mid', 'tight-x', 'tight-y']);
    expect(detail.conflictingSlots).toEqual([4, 5, 6, 7]);
  });

  it('splits groupTariffBlocks across non-contiguous slot gaps', () => {
    const gapped: TariffSlot[] = [
      { slot: 0, pricePerKwh: 0.1, periodLabel: 'Off', tier: 'off-peak' },
      { slot: 1, pricePerKwh: 0.1, periodLabel: 'Off', tier: 'off-peak' },
      { slot: 4, pricePerKwh: 0.1, periodLabel: 'Off', tier: 'off-peak' },
    ];
    const blocks = groupTariffBlocks(gapped);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ startSlot: 0, endSlot: 2 });
    expect(blocks[1]).toMatchObject({ startSlot: 4, endSlot: 5 });
  });

  it('enforces wall-clock timeBudgetMs safety guard without mislabeling as proven_optimal', () => {
    const prices = Array.from({ length: 24 }, (_, t) =>
      round4(0.1 + ((t * 7) % 11) * 0.03)
    );
    const jobs = Array.from({ length: 8 }, (_, idx) =>
      makeJob({
        id: `tb-${idx}`,
        duration: 2,
        energyPerSlot: 5 + idx * 3,
        earliestStart: 0,
        dueTime: 24,
      })
    );
    const scenario = makeScenario({
      machine: makeMachine({ horizonSlots: 24 }),
      tariffs: makeTariffs(prices),
      jobs,
    });

    const result = optimizeSchedule(scenario, { timeBudgetMs: 0 });
    expect(result.feasible).toBe(true);
    expect(result.optimalityStatus).toBe('heuristic_recommendation');
    expect(result.searchStats.exhaustive).toBe(false);
    expect(result.algorithmName).toBe('Bounded Search Heuristic (Time Budget Reached)');
    expect(result.proposed?.policyLabel.toLowerCase()).not.toContain('optimal');

    // Baseline fallback solver also respects timeBudgetMs and refuses false infeasibility
    const eddFallbackScenario = makeScenario({
      machine: makeMachine({ horizonSlots: 10 }),
      tariffs: makeTariffs(Array(10).fill(0.1)),
      jobs: [
        makeJob({ id: 'j1', earliestStart: 2, dueTime: 4, duration: 1 }),
        makeJob({ id: 'j2', earliestStart: 0, dueTime: 5, duration: 3 }),
      ],
    });
    const baseInterrupted = optimizeSchedule(eddFallbackScenario, { timeBudgetMs: 0 });
    expect(baseInterrupted.feasible).toBe(false);
    expect(baseInterrupted.searchStats.exhaustive).toBe(false);
    expect(
      baseInterrupted.infeasibility?.details.some(
        (d) => d.code === 'search_budget_exhausted'
      )
    ).toBe(true);
  });
});
