import type {
  JobInput,
  ScenarioData,
  ScheduledJobPlacement,
  ScheduleMetrics,
  SchedulePlan,
  TariffSlot,
} from '@/types/energyshift';
import {
  compareJobsEDD,
  compareStringsDeterministic,
  solveFeasibilityBnB,
} from './solverCore';
import { getAvailableSlotMask, round4 } from './validator';

export interface BaselineComputationResult {
  plan: SchedulePlan | null;
  assignment: Map<string, number> | null;
  rawTotalCost: number;
  usedFallbackSolver: boolean;
  budgetExhausted: boolean;
  timeExhausted: boolean;
  nodesExplored: number;
}

/**
 * Computes exact placement cost and energy fields for one scheduled job.
 */
export function computePlacement(
  job: JobInput,
  startSlot: number,
  tariffs: TariffSlot[]
): { placement: ScheduledJobPlacement; rawCost: number } {
  const endSlot = startSlot + job.duration;
  const slotPrices: number[] = [];
  let rawCost = 0;
  let priceSum = 0;

  for (let t = startSlot; t < endSlot; t++) {
    const price = tariffs[t].pricePerKwh;
    slotPrices.push(price);
    priceSum += price;
    rawCost += job.energyPerSlot * price;
  }

  const totalEnergyKwh = round4(job.duration * job.energyPerSlot);
  const totalCost = round4(rawCost);
  const avgPricePerKwh = job.duration > 0 ? round4(priceSum / job.duration) : 0;

  return {
    rawCost,
    placement: {
      jobId: job.id,
      jobName: job.name,
      startSlot,
      endSlot,
      duration: job.duration,
      energyPerSlot: job.energyPerSlot,
      totalEnergyKwh,
      totalCost,
      avgPricePerKwh,
      slotPrices,
      earliestStart: job.earliestStart,
      dueTime: job.dueTime,
      slackSlots: job.dueTime - endSlot,
      onTime: endSlot <= job.dueTime,
      locked: job.locked,
      started: job.started,
    },
  };
}

/**
 * Computes aggregate schedule metrics from job placements without rounding drift.
 */
export function computeScheduleMetrics(
  placements: ScheduledJobPlacement[],
  tariffs: TariffSlot[],
  availableMask: boolean[]
): ScheduleMetrics {
  let totalCost = 0;
  let totalEnergyKwh = 0;
  let onTimeJobs = 0;
  let rawPeakEnergy = 0;
  let rawPeakCost = 0;
  let occupiedSlots = 0;
  let makespanEndSlot = 0;

  for (const p of placements) {
    totalCost = round4(totalCost + p.totalCost);
    totalEnergyKwh = round4(totalEnergyKwh + p.totalEnergyKwh);
    if (p.onTime) {
      onTimeJobs++;
    }
    occupiedSlots += p.duration;
    if (p.endSlot > makespanEndSlot) {
      makespanEndSlot = p.endSlot;
    }

    for (let t = p.startSlot; t < p.endSlot; t++) {
      if (tariffs[t]?.tier === 'peak') {
        rawPeakEnergy += p.energyPerSlot;
        rawPeakCost += p.energyPerSlot * tariffs[t].pricePerKwh;
      }
    }
  }

  let availableSlots = 0;
  for (let t = 0; t < availableMask.length; t++) {
    if (availableMask[t]) {
      availableSlots++;
    }
  }

  const utilizationPct =
    availableSlots > 0 ? round4((occupiedSlots / availableSlots) * 100) : 0;

  return {
    totalCost,
    totalEnergyKwh,
    onTimeJobs,
    totalJobs: placements.length,
    peakEnergyKwh: round4(rawPeakEnergy),
    peakCost: round4(rawPeakCost),
    utilizationPct,
    makespanEndSlot,
  };
}

/**
 * Materializes a full deterministic `SchedulePlan` from a job-to-startSlot map.
 */
export function buildSchedulePlan(
  policyLabel: string,
  jobs: JobInput[],
  assignment: Map<string, number>,
  tariffs: TariffSlot[],
  availableMask: boolean[]
): { plan: SchedulePlan; rawTotalCost: number } {
  const placements: ScheduledJobPlacement[] = [];
  let rawTotalCost = 0;

  for (const job of jobs) {
    const startSlot = assignment.get(job.id);
    if (startSlot === undefined) {
      throw new Error(`Missing startSlot assignment for job "${job.id}".`);
    }
    const { placement, rawCost } = computePlacement(job, startSlot, tariffs);
    placements.push(placement);
    rawTotalCost += rawCost;
  }

  placements.sort((a, b) => {
    if (a.startSlot !== b.startSlot) {
      return a.startSlot - b.startSlot;
    }
    return compareStringsDeterministic(a.jobId, b.jobId);
  });

  const metrics = computeScheduleMetrics(placements, tariffs, availableMask);
  return {
    rawTotalCost,
    plan: {
      policyLabel,
      feasible: true,
      placements,
      metrics,
    },
  };
}

/**
 * Computes the deterministic EDD baseline schedule (with exact earliest-feasible fallback
 * when greedy EDD encounters an order conflict).
 */
export function computeBaseline(
  scenario: ScenarioData,
  precomputedAvailableMask?: boolean[],
  options?: { nodeBudget?: number; deadlineMs?: number }
): BaselineComputationResult {
  const availableMask =
    precomputedAvailableMask ?? getAvailableSlotMask(scenario.machine);
  const horizonSlots = scenario.machine.horizonSlots;
  const nodeBudget = options?.nodeBudget ?? 500_000;
  const deadlineMs = options?.deadlineMs;

  const fixedAssignment = new Map<string, number>();
  const freeMask = [...availableMask];
  const flexJobs: JobInput[] = [];

  for (const job of scenario.jobs) {
    if (job.locked || job.started) {
      const s = job.fixedStartSlot;
      if (
        s === null ||
        !Number.isInteger(s) ||
        s < 0 ||
        s + job.duration > horizonSlots ||
        s < job.earliestStart ||
        s + job.duration > job.dueTime
      ) {
        return {
          plan: null,
          assignment: null,
          rawTotalCost: Infinity,
          usedFallbackSolver: false,
          budgetExhausted: false,
          timeExhausted: false,
          nodesExplored: 0,
        };
      }

      for (let t = s; t < s + job.duration; t++) {
        if (!freeMask[t]) {
          return {
            plan: null,
            assignment: null,
            rawTotalCost: Infinity,
            usedFallbackSolver: false,
            budgetExhausted: false,
            timeExhausted: false,
            nodesExplored: 0,
          };
        }
        freeMask[t] = false;
      }
      fixedAssignment.set(job.id, s);
    } else {
      flexJobs.push(job);
    }
  }

  const orderedFlex = [...flexJobs].sort(compareJobsEDD);
  const greedyMask = [...freeMask];
  const greedyAssignment = new Map<string, number>(fixedAssignment);
  let greedyFailed = false;

  for (const job of orderedFlex) {
    let placedStart = -1;
    const maxStart = job.dueTime - job.duration;
    for (let s = job.earliestStart; s <= maxStart; s++) {
      let ok = true;
      for (let t = s; t < s + job.duration; t++) {
        if (!greedyMask[t]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        placedStart = s;
        break;
      }
    }

    if (placedStart === -1) {
      greedyFailed = true;
      break;
    }

    for (let t = placedStart; t < placedStart + job.duration; t++) {
      greedyMask[t] = false;
    }
    greedyAssignment.set(job.id, placedStart);
  }

  if (!greedyFailed) {
    const { plan, rawTotalCost } = buildSchedulePlan(
      'Baseline Dispatch (EDD Earliest Available)',
      scenario.jobs,
      greedyAssignment,
      scenario.tariffs,
      availableMask
    );
    return {
      plan,
      assignment: greedyAssignment,
      rawTotalCost,
      usedFallbackSolver: false,
      budgetExhausted: false,
      timeExhausted: false,
      nodesExplored: 0,
    };
  }

  // Greedy EDD failed; check whether ANY feasible schedule exists via exact feasibility B&B
  const fallback = solveFeasibilityBnB(
    orderedFlex,
    freeMask,
    nodeBudget,
    true,
    deadlineMs
  );
  if (!fallback.feasible || !fallback.assignment) {
    return {
      plan: null,
      assignment: null,
      rawTotalCost: Infinity,
      usedFallbackSolver: true,
      budgetExhausted: fallback.budgetExhausted,
      timeExhausted: fallback.timeExhausted,
      nodesExplored: fallback.nodesExplored,
    };
  }

  const combinedAssignment = new Map<string, number>(fixedAssignment);
  for (const [jobId, startSlot] of fallback.assignment.entries()) {
    combinedAssignment.set(jobId, startSlot);
  }

  const { plan, rawTotalCost } = buildSchedulePlan(
    'Baseline Dispatch (Earliest Feasible — greedy EDD conflicted)',
    scenario.jobs,
    combinedAssignment,
    scenario.tariffs,
    availableMask
  );

  return {
    plan,
    assignment: combinedAssignment,
    rawTotalCost,
    usedFallbackSolver: true,
    budgetExhausted: false,
    timeExhausted: false,
    nodesExplored: fallback.nodesExplored,
  };
}

/**
 * Convenience wrapper returning only the baseline `SchedulePlan` (or `null` if infeasible).
 */
export function computeBaselineSchedule(
  scenario: ScenarioData,
  options?: { nodeBudget?: number }
): SchedulePlan | null {
  return computeBaseline(scenario, undefined, options).plan;
}
