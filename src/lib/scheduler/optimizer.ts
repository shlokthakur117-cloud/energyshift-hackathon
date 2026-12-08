import type {
  BlockingConstraintType,
  InfeasibilityDetail,
  InfeasibilityReport,
  JobInput,
  OptimizationResult,
  ScenarioData,
} from '@/types/energyshift';
import { buildSchedulePlan, computeBaseline } from './baseline';
import { buildDeterministicExplanations } from './explainer';
import {
  applyMask,
  buildInitialOccupiedWords,
  buildJobCandidates,
  clearMask,
  compareStringsDeterministic,
  hasMaskConflict,
  nowMs,
  solveFeasibilityBnB,
  type CandidatePlacement,
} from './solverCore';
import {
  EPS,
  formatSlotRange,
  getAvailableSlotMask,
  LB_EPS,
  round4,
  validateScenario,
} from './validator';

const DEFAULT_NODE_BUDGET = 500_000;
const DEFAULT_TIME_BUDGET_MS = 2_500;
const MUS_MAX_JOBS = 16;
const MUS_SOLVER_BUDGET = 100_000;

interface FlexJobModel {
  job: JobInput;
  candidates: CandidatePlacement[];
  regret: number;
}

function roundElapsedMs(startMs: number): number {
  return Math.round((nowMs() - startMs) * 100) / 100;
}

function uniqueSortedNumbers(nums: number[]): number[] {
  return Array.from(new Set(nums)).sort((a, b) => a - b);
}

function uniqueStrings(items: string[]): string[] {
  return Array.from(new Set(items));
}

function checkFixedJobs(
  scenario: ScenarioData,
  availableMask: boolean[]
): InfeasibilityDetail[] {
  const details: InfeasibilityDetail[] = [];
  const fixedJobs = scenario.jobs.filter((j) => j.locked || j.started);
  const slotOwner = new Map<number, string[]>();

  for (const job of fixedJobs) {
    const s = job.fixedStartSlot!;
    const e = s + job.duration;
    const rangeStr = formatSlotRange(s, e, scenario.machine);

    if (s < job.earliestStart || e > job.dueTime) {
      const expectedRange = formatSlotRange(
        job.earliestStart,
        job.dueTime,
        scenario.machine
      );
      details.push({
        code: 'job_window_impossible',
        title: `Pinned job "${job.name}" violates its time window`,
        description: `Pinned placement ${rangeStr} (slots ${s}..${e - 1}) falls outside job window ${expectedRange} (slots ${job.earliestStart}..${job.dueTime - 1}).`,
        affectedJobIds: [job.id],
        conflictingSlots: Array.from({ length: job.duration }, (_, idx) => s + idx),
        suggestedFix: `Adjust fixedStartSlot to fit inside [${job.earliestStart}, ${job.dueTime - job.duration}], unlock "${job.name}", or widen its earliestStart/dueTime.`,
      });
    }

    const blockedSlots: number[] = [];
    for (let t = s; t < e; t++) {
      if (!availableMask[t]) {
        blockedSlots.push(t);
      }
      const owners = slotOwner.get(t);
      if (owners) {
        owners.push(job.id);
      } else {
        slotOwner.set(t, [job.id]);
      }
    }

    if (blockedSlots.length > 0) {
      details.push({
        code: 'downtime_or_working_window',
        title: `Pinned job "${job.name}" overlaps unavailable machine slots`,
        description: `Pinned job "${job.name}" at ${rangeStr} requires slots [${blockedSlots.join(', ')}], which are in scheduled downtime or outside machine working windows.`,
        affectedJobIds: [job.id],
        conflictingSlots: blockedSlots,
        suggestedFix: `Move fixedStartSlot away from unavailable slots, unlock "${job.name}", or update machine working/downtime windows.`,
      });
    }
  }

  // Group overlapping fixed jobs by conflict component
  const overlapMap = new Map<string, Set<number>>();
  for (const [slot, owners] of slotOwner.entries()) {
    if (owners.length > 1) {
      const key = [...owners].sort(compareStringsDeterministic).join('|');
      let slotSet = overlapMap.get(key);
      if (!slotSet) {
        slotSet = new Set<number>();
        overlapMap.set(key, slotSet);
      }
      slotSet.add(slot);
    }
  }

  for (const [key, slotSet] of overlapMap.entries()) {
    const jobIds = key.split('|');
    const slots = Array.from(slotSet).sort((a, b) => a - b);
    const names = jobIds
      .map((id) => scenario.jobs.find((j) => j.id === id)?.name || id)
      .join(', ');
    details.push({
      code: 'locked_job_conflict',
      title: 'Pinned jobs overlap on the same machine slots',
      description: `Locked/started jobs (${names}) both require machine slots [${slots.join(', ')}].`,
      affectedJobIds: jobIds,
      conflictingSlots: slots,
      suggestedFix: `Change fixedStartSlot or unlock at least one of the conflicting jobs (${names}).`,
    });
  }

  return details;
}

function diagnoseZeroCandidateFlexJobs(
  scenario: ScenarioData,
  flexJobs: JobInput[],
  fixedJobs: JobInput[],
  availableMask: boolean[],
  freeMask: boolean[],
  tariffs: ScenarioData['tariffs'],
  wordCount: number
): { models: FlexJobModel[]; details: InfeasibilityDetail[] } {
  const models: FlexJobModel[] = [];
  const details: InfeasibilityDetail[] = [];

  for (const job of flexJobs) {
    const candidates = buildJobCandidates(job, freeMask, tariffs, wordCount);
    if (candidates.length === 0) {
      // Check if job could fit on machine availability alone without fixed jobs
      const availOnlyCandidates = buildJobCandidates(
        job,
        availableMask,
        tariffs,
        wordCount
      );
      const winStart = job.earliestStart;
      const winEnd = job.dueTime;

      if (availOnlyCandidates.length > 0) {
        const blockingFixed = fixedJobs.filter((f) => {
          const fs = f.fixedStartSlot!;
          const fe = fs + f.duration;
          return fs < winEnd && winStart < fe;
        });
        const conflictSlots: number[] = [];
        for (const f of blockingFixed) {
          const fs = Math.max(winStart, f.fixedStartSlot!);
          const fe = Math.min(winEnd, f.fixedStartSlot! + f.duration);
          for (let t = fs; t < fe; t++) {
            conflictSlots.push(t);
          }
        }
        details.push({
          code: 'locked_job_conflict',
          title: `Pinned jobs block all valid placements for "${job.name}"`,
          description: `Job "${job.name}" (duration ${job.duration} in ${formatSlotRange(winStart, winEnd, scenario.machine)}) has no contiguous free block because pinned job(s) occupy slots [${uniqueSortedNumbers(conflictSlots).join(', ')}].`,
          affectedJobIds: uniqueStrings([job.id, ...blockingFixed.map((f) => f.id)]),
          conflictingSlots: uniqueSortedNumbers(conflictSlots),
          suggestedFix: `Extend "${job.name}"'s dueTime, unlock a blocking pinned job, or shorten durations.`,
        });
      } else {
        const unavailableSlots: number[] = [];
        for (let t = winStart; t < winEnd; t++) {
          if (!availableMask[t]) {
            unavailableSlots.push(t);
          }
        }
        const code: BlockingConstraintType =
          unavailableSlots.length > 0
            ? 'downtime_or_working_window'
            : 'job_window_impossible';
        details.push({
          code,
          title: `No contiguous available window for "${job.name}"`,
          description: `Job "${job.name}" requires ${job.duration} contiguous slots inside ${formatSlotRange(winStart, winEnd, scenario.machine)}, which is fragmented or blocked by unavailable slots [${unavailableSlots.join(', ')}].`,
          affectedJobIds: [job.id],
          conflictingSlots: unavailableSlots,
          suggestedFix: `Widen "${job.name}"'s [earliestStart, dueTime) window, reduce duration, or adjust machine working/downtime windows.`,
        });
      }
      continue;
    }

    candidates.sort((a, b) => {
      if (Math.abs(a.rawCost - b.rawCost) > 1e-9) {
        return a.rawCost - b.rawCost;
      }
      return a.startSlot - b.startSlot;
    });

    const regret =
      candidates.length > 1 ? candidates[1].rawCost - candidates[0].rawCost : 0;

    models.push({ job, candidates, regret });
  }

  return { models, details };
}

function findTightestContentionInterval(
  jobs: JobInput[],
  availableMask: boolean[],
  freeMask: boolean[],
  horizonSlots: number
): {
  startSlot: number;
  endSlot: number;
  demand: number;
  supply: number;
  boundedJobIds: string[];
  slots: number[];
  width: number;
} | null {
  const startBounds = new Set<number>([0]);
  const endBounds = new Set<number>([horizonSlots]);

  for (const job of jobs) {
    if (job.locked || job.started) {
      const fs = job.fixedStartSlot!;
      const fe = fs + job.duration;
      startBounds.add(fs);
      endBounds.add(fe);
    } else {
      startBounds.add(job.earliestStart);
      endBounds.add(job.dueTime);
    }
  }

  const sortedStarts = Array.from(startBounds).sort((a, b) => a - b);
  const sortedEnds = Array.from(endBounds).sort((a, b) => a - b);

  const availPrefix = new Int32Array(horizonSlots + 1);
  const freePrefix = new Int32Array(horizonSlots + 1);
  for (let t = 0; t < horizonSlots; t++) {
    availPrefix[t + 1] = availPrefix[t] + (availableMask[t] ? 1 : 0);
    freePrefix[t + 1] = freePrefix[t] + (availableMask[t] && freeMask[t] ? 1 : 0);
  }

  let bestInterval: {
    startSlot: number;
    endSlot: number;
    demand: number;
    supply: number;
    boundedJobIds: string[];
    excess: number;
    width: number;
  } | null = null;

  for (const a of sortedStarts) {
    for (const b of sortedEnds) {
      if (a >= b) {
        continue;
      }
      const totalAvailSupply = availPrefix[b] - availPrefix[a];
      const freeSupply = freePrefix[b] - freePrefix[a];

      let flexDemand = 0;
      let fixedOverlapDemand = 0;
      const boundedJobIds: string[] = [];
      for (const job of jobs) {
        if (job.locked || job.started) {
          const fs = job.fixedStartSlot!;
          const fe = fs + job.duration;
          const overlap = Math.min(b, fe) - Math.max(a, fs);
          if (overlap > 0) {
            fixedOverlapDemand += overlap;
            boundedJobIds.push(job.id);
          }
        } else if (a <= job.earliestStart && job.dueTime <= b) {
          flexDemand += job.duration;
          boundedJobIds.push(job.id);
        }
      }

      if (flexDemand > freeSupply) {
        const excess = flexDemand - freeSupply;
        const width = b - a;
        if (
          !bestInterval ||
          width < bestInterval.width ||
          (width === bestInterval.width && excess > bestInterval.excess)
        ) {
          bestInterval = {
            startSlot: a,
            endSlot: b,
            demand: flexDemand + fixedOverlapDemand,
            supply: totalAvailSupply,
            boundedJobIds,
            excess,
            width,
          };
        }
      }
    }
  }

  if (!bestInterval) {
    return null;
  }

  const slots: number[] = [];
  for (let t = bestInterval.startSlot; t < bestInterval.endSlot; t++) {
    if (availableMask[t]) {
      slots.push(t);
    }
  }

  return {
    startSlot: bestInterval.startSlot,
    endSlot: bestInterval.endSlot,
    demand: bestInterval.demand,
    supply: bestInterval.supply,
    boundedJobIds: bestInterval.boundedJobIds,
    slots,
    width: bestInterval.width,
  };
}

function analyzeInfeasibility(
  scenario: ScenarioData,
  fixedJobs: JobInput[],
  flexJobs: JobInput[],
  availableMask: boolean[],
  freeMask: boolean[],
  deadlineMs: number
): InfeasibilityReport {
  const details: InfeasibilityDetail[] = [];
  const horizonSlots = scenario.machine.horizonSlots;

  const allAvailableSlots: number[] = [];
  for (let t = 0; t < horizonSlots; t++) {
    if (availableMask[t]) {
      allAvailableSlots.push(t);
    }
  }

  const totalJobDuration = scenario.jobs.reduce((s, j) => s + j.duration, 0);
  const isCapacityOverflow = totalJobDuration > allAvailableSlots.length;

  if (isCapacityOverflow) {
    details.push({
      code: 'capacity_overflow',
      title: 'Total job duration exceeds available machine capacity',
      description: `All jobs require ${totalJobDuration} total slots, but only ${allAvailableSlots.length} available machine slot(s) exist across working/downtime windows.`,
      affectedJobIds: scenario.jobs.map((j) => j.id),
      conflictingSlots: allAvailableSlots,
      suggestedFix: `Reduce total job duration by at least ${totalJobDuration - allAvailableSlots.length} slot(s), defer non-urgent jobs, or expand machine working windows.`,
    });
  }

  // Compute Minimal Unsatisfiable Subset (MUS) for small/medium scenarios (jobs.length <= 16)
  if (scenario.jobs.length <= MUS_MAX_JOBS && flexJobs.length > 0) {
    const orderedForRemoval = [...flexJobs].sort((a, b) => {
      const slackA = a.dueTime - a.earliestStart - a.duration;
      const slackB = b.dueTime - b.earliestStart - b.duration;
      if (slackA !== slackB) {
        return slackB - slackA;
      }
      return compareStringsDeterministic(a.id, b.id);
    });

    let mus = [...orderedForRemoval];
    for (const candidateDrop of orderedForRemoval) {
      const withoutCandidate = mus.filter((j) => j.id !== candidateDrop.id);
      if (withoutCandidate.length === 0) {
        continue;
      }
      const check = solveFeasibilityBnB(
        withoutCandidate,
        freeMask,
        MUS_SOLVER_BUDGET,
        false,
        deadlineMs
      );
      if (!check.feasible && !check.budgetExhausted) {
        mus = withoutCandidate;
      }
    }

    const musMinStart = Math.min(...mus.map((j) => j.earliestStart));
    const musMaxDue = Math.max(...mus.map((j) => j.dueTime));
    const overlappingFixed = fixedJobs.filter((f) => {
      const fs = f.fixedStartSlot!;
      const fe = fs + f.duration;
      return fs < musMaxDue && musMinStart < fe;
    });

    const musCombined = [...mus, ...overlappingFixed];
    const tightInterval = findTightestContentionInterval(
      musCombined,
      availableMask,
      freeMask,
      horizonSlots
    );

    const shouldEmitSubset =
      !isCapacityOverflow ||
      mus.length < flexJobs.length ||
      (tightInterval !== null && tightInterval.width < horizonSlots);

    if (shouldEmitSubset) {
      let affectedJobIds: string[];
      let conflictingSlots: number[];
      let description: string;

      if (tightInterval) {
        affectedJobIds = uniqueStrings(tightInterval.boundedJobIds);
        conflictingSlots = tightInterval.slots;
        const rangeLabel = formatSlotRange(
          tightInterval.startSlot,
          tightInterval.endSlot,
          scenario.machine
        );
        description = `Minimal conflicting job subset [${affectedJobIds.join(', ')}] requires ${tightInterval.demand} slots inside ${rangeLabel} (slots ${tightInterval.startSlot}..${tightInterval.endSlot - 1}), where only ${tightInterval.supply} available slot(s) exist.`;
      } else {
        affectedJobIds = uniqueStrings(musCombined.map((j) => j.id));
        conflictingSlots = [];
        for (let t = musMinStart; t < musMaxDue; t++) {
          if (availableMask[t]) {
            conflictingSlots.push(t);
          }
        }
        const rangeLabel = formatSlotRange(musMinStart, musMaxDue, scenario.machine);
        description = `Minimal conflicting job subset [${affectedJobIds.join(', ')}] cannot be placed non-overlappingly within ${rangeLabel} due to contiguous duration and release/deadline fragmentation.`;
      }

      const jobNames = affectedJobIds
        .map((id) => scenario.jobs.find((j) => j.id === id)?.name || id)
        .join(', ');

      details.push({
        code: 'subset_contention',
        title: `Conflicting job subset (${affectedJobIds.length} job${affectedJobIds.length === 1 ? '' : 's'})`,
        description,
        affectedJobIds,
        conflictingSlots,
        suggestedFix: `Relax earliestStart/dueTime, shorten duration, or unlock/defer one of: ${jobNames}.`,
      });
    }
  } else if (!isCapacityOverflow) {
    const tightInterval = findTightestContentionInterval(
      scenario.jobs,
      availableMask,
      freeMask,
      horizonSlots
    );

    if (tightInterval) {
      const rangeLabel = formatSlotRange(
        tightInterval.startSlot,
        tightInterval.endSlot,
        scenario.machine
      );
      details.push({
        code: 'subset_contention',
        title: 'Interval capacity contention detected',
        description: `Jobs [${tightInterval.boundedJobIds.join(', ')}] require ${tightInterval.demand} slots inside ${rangeLabel}, exceeding the ${tightInterval.supply} available slot(s) in that window.`,
        affectedJobIds: uniqueStrings(tightInterval.boundedJobIds),
        conflictingSlots: tightInterval.slots,
        suggestedFix: `Widen dueTime or reduce durations for jobs bounded in ${rangeLabel}.`,
      });
    } else {
      details.push({
        code: 'subset_contention',
        title: 'Contiguous job placement contention',
        description:
          'No non-overlapping contiguous placement satisfies all release windows, due times, and fixed jobs simultaneously.',
        affectedJobIds: flexJobs.map((j) => j.id),
        conflictingSlots: allAvailableSlots,
        suggestedFix:
          'Widen tight release/deadline windows, reduce job durations, or unlock fixed jobs.',
      });
    }
  }

  return {
    summary: details[0]?.title || 'No feasible schedule satisfies all constraints.',
    details,
  };
}

function tryGreedyOrder(
  models: FlexJobModel[],
  baseOccWords: Int32Array,
  wordCount: number
): { assignment: Map<string, number>; rawCost: number; flexRoundedCost: number } | null {
  const occWords = new Int32Array(baseOccWords);
  const assignment = new Map<string, number>();
  let rawCost = 0;
  let flexRoundedCost = 0;

  for (const model of models) {
    let chosen: CandidatePlacement | null = null;
    for (const cand of model.candidates) {
      if (!hasMaskConflict(occWords, cand.mask, wordCount)) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) {
      return null;
    }
    applyMask(occWords, chosen.mask, wordCount);
    assignment.set(model.job.id, chosen.startSlot);
    rawCost += chosen.rawCost;
    flexRoundedCost = round4(flexRoundedCost + chosen.roundedCost);
  }

  return { assignment, rawCost, flexRoundedCost };
}

function buildInfeasibleResult(
  scenario: ScenarioData,
  nodeBudget: number,
  nodesExplored: number,
  startMs: number,
  exhaustive: boolean,
  validationIssues: OptimizationResult['validationIssues'],
  algorithmName: string,
  algorithmNotes: string,
  infeasibility: InfeasibilityReport
): OptimizationResult {
  return {
    isSampleData: scenario.isSampleData,
    feasible: false,
    optimalityStatus: 'infeasible',
    algorithmName,
    algorithmNotes,
    searchStats: {
      nodesExplored,
      nodeBudget,
      elapsedMs: roundElapsedMs(startMs),
      exhaustive,
    },
    validationIssues,
    baseline: null,
    proposed: null,
    savings: null,
    explanations: null,
    infeasibility,
  };
}

/**
 * Runs exact Branch-and-Bound tariff-cost schedule optimization with deterministic baseline,
 * optimality certification, bounded node & wall-clock guards, and MUS infeasibility diagnostics.
 */
export function optimizeSchedule(
  scenario: ScenarioData,
  options?: { nodeBudget?: number; timeBudgetMs?: number }
): OptimizationResult {
  const startMs = nowMs();
  const nodeBudget =
    options?.nodeBudget !== undefined && Number.isFinite(options.nodeBudget) && options.nodeBudget >= 0
      ? Math.floor(options.nodeBudget)
      : DEFAULT_NODE_BUDGET;
  const timeBudgetMs =
    options?.timeBudgetMs !== undefined && Number.isFinite(options.timeBudgetMs) && options.timeBudgetMs >= 0
      ? options.timeBudgetMs
      : DEFAULT_TIME_BUDGET_MS;
  const deadlineMs = startMs + timeBudgetMs;

  // Step 1: Scenario validation
  const validationIssues = validateScenario(scenario);
  if (validationIssues.length > 0) {
    const affectedJobIds = uniqueStrings(
      validationIssues.filter((v) => v.jobId).map((v) => v.jobId!)
    );
    const conflictingSlots = uniqueSortedNumbers(
      validationIssues.filter((v) => v.slot !== undefined).map((v) => v.slot!)
    );

    return buildInfeasibleResult(
      scenario,
      nodeBudget,
      0,
      startMs,
      true,
      validationIssues,
      'Scenario Validation',
      'Scenario inputs failed validation checks before optimization.',
      {
        summary: `Scenario validation failed with ${validationIssues.length} issue(s): ${validationIssues[0].message}`,
        details: [
          {
            code: 'validation_error',
            title: 'Invalid scenario inputs',
            description: validationIssues.map((v) => v.message).join(' '),
            affectedJobIds,
            conflictingSlots,
            suggestedFix: 'Correct the flagged machine, tariff, or job validation issues and retry.',
          },
        ],
      }
    );
  }

  const availableMask = getAvailableSlotMask(scenario.machine);
  const horizonSlots = scenario.machine.horizonSlots;
  const wordCount = Math.max(1, Math.ceil(horizonSlots / 32));

  // Step 2: Check fixed (locked || started) jobs
  const fixedJobs = scenario.jobs.filter((j) => j.locked || j.started);
  const flexJobs = scenario.jobs.filter((j) => !(j.locked || j.started));
  const fixedErrors = checkFixedJobs(scenario, availableMask);
  if (fixedErrors.length > 0) {
    return buildInfeasibleResult(
      scenario,
      nodeBudget,
      0,
      startMs,
      true,
      [],
      'Fixed-Job Constraint Check',
      'One or more locked/started jobs violate availability, job windows, or non-overlap constraints.',
      {
        summary: fixedErrors[0].title,
        details: fixedErrors,
      }
    );
  }

  const freeMask = [...availableMask];
  const fixedAssignment = new Map<string, number>();
  for (const job of fixedJobs) {
    const s = job.fixedStartSlot!;
    fixedAssignment.set(job.id, s);
    for (let t = s; t < s + job.duration; t++) {
      freeMask[t] = false;
    }
  }

  // Step 3: Precompute candidate start slots for every flexible job
  const { models, details: zeroCandDetails } = diagnoseZeroCandidateFlexJobs(
    scenario,
    flexJobs,
    fixedJobs,
    availableMask,
    freeMask,
    scenario.tariffs,
    wordCount
  );

  if (zeroCandDetails.length > 0) {
    return buildInfeasibleResult(
      scenario,
      nodeBudget,
      0,
      startMs,
      true,
      [],
      'Candidate Window Precheck',
      'At least one flexible job has zero feasible contiguous start slots.',
      {
        summary: zeroCandDetails[0].title,
        details: zeroCandDetails,
      }
    );
  }

  // Step 4: Baseline computation
  const baselineResult = computeBaseline(scenario, availableMask, {
    nodeBudget,
    deadlineMs,
  });
  if (baselineResult.plan === null || baselineResult.assignment === null) {
    if (baselineResult.budgetExhausted) {
      return buildInfeasibleResult(
        scenario,
        nodeBudget,
        baselineResult.nodesExplored,
        startMs,
        false,
        [],
        baselineResult.timeExhausted
          ? 'Bounded Search Heuristic (Time Budget Reached)'
          : 'Bounded Search Heuristic (Budget Exhausted)',
        baselineResult.timeExhausted
          ? `Search time budget (${Math.round(timeBudgetMs)} ms) was reached before finding a feasible schedule or proving infeasibility.`
          : 'Search node budget was exhausted before finding a feasible schedule or proving infeasibility.',
        {
          summary: baselineResult.timeExhausted
            ? `Search time budget of ${Math.round(timeBudgetMs)} ms reached without finding a feasible schedule.`
            : `Search budget of ${nodeBudget} nodes exhausted without finding a feasible schedule.`,
          details: [
            {
              code: 'search_budget_exhausted',
              title: 'Search budget exhausted before proving feasibility',
              description: `Explored ${baselineResult.nodesExplored} of ${nodeBudget} allowed search nodes (${roundElapsedMs(startMs)} ms) without locating a valid non-overlapping assignment.`,
              affectedJobIds: flexJobs.map((j) => j.id),
              conflictingSlots: [],
              suggestedFix:
                'Increase nodeBudget or timeBudgetMs, widen tight job windows, or lock high-priority jobs to narrow the search space.',
            },
          ],
        }
      );
    }

    const report = analyzeInfeasibility(
      scenario,
      fixedJobs,
      flexJobs,
      availableMask,
      freeMask,
      deadlineMs
    );
    return buildInfeasibleResult(
      scenario,
      nodeBudget,
      baselineResult.nodesExplored,
      startMs,
      true,
      [],
      'Exact Feasibility & Conflict Analyzer',
      'Exact search proved no feasible non-overlapping schedule exists.',
      report
    );
  }

  // Initialize incumbent from baseline (anti-churn: only replace when strictly cheaper by > EPS)
  const baselinePlan = baselineResult.plan;
  let bestRawCost = baselineResult.rawTotalCost;
  let bestRoundedTotalCost = baselinePlan.metrics.totalCost;
  const bestFlexAssignment = new Map<string, number>();
  for (const model of models) {
    bestFlexAssignment.set(model.job.id, baselineResult.assignment.get(model.job.id)!);
  }

  let fixedRawCost = 0;
  let fixedRoundedCost = 0;
  for (const job of fixedJobs) {
    const s = job.fixedStartSlot!;
    let c = 0;
    for (let t = s; t < s + job.duration; t++) {
      c += job.energyPerSlot * scenario.tariffs[t].pricePerKwh;
    }
    fixedRawCost += c;
    fixedRoundedCost = round4(fixedRoundedCost + round4(c));
  }

  const n = models.length;
  const { occWords: baseOccWords, freeCount: baseFreeCount } = buildInitialOccupiedWords(
    freeMask,
    wordCount
  );

  // Fast deterministic cheapest-first greedy warm-start passes
  if (n > 0) {
    const greedyOrders: FlexJobModel[][] = [
      // MRV-greedy: fewest candidates first
      [...models].sort((a, b) => {
        if (a.candidates.length !== b.candidates.length) {
          return a.candidates.length - b.candidates.length;
        }
        if (a.job.duration !== b.job.duration) {
          return b.job.duration - a.job.duration;
        }
        return compareStringsDeterministic(a.job.id, b.job.id);
      }),
      // Highest cost regret first
      [...models].sort((a, b) => {
        if (Math.abs(a.regret - b.regret) > 1e-9) {
          return b.regret - a.regret;
        }
        if (a.candidates[0].rawCost !== b.candidates[0].rawCost) {
          return a.candidates[0].rawCost - b.candidates[0].rawCost;
        }
        return compareStringsDeterministic(a.job.id, b.job.id);
      }),
      // Cheapest minimum candidate cost first
      [...models].sort((a, b) => {
        if (Math.abs(a.candidates[0].rawCost - b.candidates[0].rawCost) > 1e-9) {
          return a.candidates[0].rawCost - b.candidates[0].rawCost;
        }
        if (a.candidates.length !== b.candidates.length) {
          return a.candidates.length - b.candidates.length;
        }
        return compareStringsDeterministic(a.job.id, b.job.id);
      }),
    ];

    for (const order of greedyOrders) {
      const greedy = tryGreedyOrder(order, baseOccWords, wordCount);
      if (greedy) {
        const candidateRaw = fixedRawCost + greedy.rawCost;
        const candidateRounded = round4(fixedRoundedCost + greedy.flexRoundedCost);
        if (candidateRaw < bestRawCost - EPS && candidateRounded <= bestRoundedTotalCost) {
          bestRawCost = candidateRaw;
          bestRoundedTotalCost = candidateRounded;
          for (const [jobId, startSlot] of greedy.assignment.entries()) {
            bestFlexAssignment.set(jobId, startSlot);
          }
        }
      }
    }
  }

  // Step 5: Exact Branch-and-Bound search
  let totalNodesExplored = baselineResult.nodesExplored;
  let budgetExhausted = false;
  let timeExhausted = false;

  if (n > 0) {
    const remainingBudget = Math.max(0, nodeBudget - baselineResult.nodesExplored);
    const totalFlexDuration = models.reduce((s, m) => s + m.job.duration, 0);
    const occWords = new Int32Array(baseOccWords);
    const assigned = new Uint8Array(n);
    const currentStarts = new Int32Array(n).fill(-1);
    const currentCands: Array<CandidatePlacement | null> = new Array(n).fill(null);
    const compatibleLists: CandidatePlacement[][] = Array.from({ length: n }, () => []);
    let costNodesExplored = 0;

    const recordLeaf = (totalCost: number, starts: Int32Array): void => {
      if (totalCost < bestRawCost - EPS) {
        let roundedSum = fixedRoundedCost;
        for (let i = 0; i < n; i++) {
          roundedSum = round4(roundedSum + currentCands[i]!.roundedCost);
        }
        if (roundedSum <= bestRoundedTotalCost) {
          bestRawCost = totalCost;
          bestRoundedTotalCost = roundedSum;
          for (let i = 0; i < n; i++) {
            bestFlexAssignment.set(models[i].job.id, starts[i]);
          }
        }
      }
    };

    const dfs = (
      depth: number,
      currentCost: number,
      freeRemaining: number,
      durRemaining: number
    ): void => {
      if (budgetExhausted || durRemaining > freeRemaining) {
        return;
      }

      if (depth === n) {
        recordLeaf(currentCost, currentStarts);
        return;
      }

      if (
        (costNodesExplored === 0 || (costNodesExplored & 255) === 0) &&
        nowMs() >= deadlineMs
      ) {
        budgetExhausted = true;
        timeExhausted = true;
        return;
      }

      if (costNodesExplored >= remainingBudget) {
        budgetExhausted = true;
        return;
      }
      costNodesExplored++;

      let chosenIdx = -1;
      let bestDomainSize = Infinity;
      let bestRegret = -Infinity;
      let lbSum = 0;

      for (let i = 0; i < n; i++) {
        if (assigned[i] === 1) {
          continue;
        }

        const cands = models[i].candidates;
        const compat = compatibleLists[i];
        compat.length = 0;

        for (let k = 0; k < cands.length; k++) {
          const cand = cands[k];
          if (!hasMaskConflict(occWords, cand.mask, wordCount)) {
            compat.push(cand);
          }
        }

        if (compat.length === 0) {
          return; // Domain wipeout
        }

        lbSum += compat[0].rawCost;
        if (currentCost + lbSum >= bestRawCost - LB_EPS) {
          return; // Admissible lower bound pruning
        }

        const regret =
          compat.length > 1 ? compat[1].rawCost - compat[0].rawCost : Infinity;
        if (
          compat.length < bestDomainSize ||
          (compat.length === bestDomainSize && regret > bestRegret)
        ) {
          bestDomainSize = compat.length;
          bestRegret = regret;
          chosenIdx = i;
        }
      }

      if (chosenIdx === -1) {
        return;
      }

      const chosenCompat = compatibleLists[chosenIdx];

      // Only one unscheduled job left: its cheapest compatible candidate is optimal for this subtree
      if (depth === n - 1) {
        const bestLast = chosenCompat[0];
        currentStarts[chosenIdx] = bestLast.startSlot;
        currentCands[chosenIdx] = bestLast;
        recordLeaf(currentCost + bestLast.rawCost, currentStarts);
        currentCands[chosenIdx] = null;
        currentStarts[chosenIdx] = -1;
        return;
      }

      // `assigned[chosenIdx] = 1` ensures child DFS frames never read or clear `compatibleLists[chosenIdx]`.
      assigned[chosenIdx] = 1;
      const branchCands = chosenCompat;
      const otherLb = lbSum - branchCands[0].rawCost;
      const jobDur = models[chosenIdx].job.duration;

      for (let k = 0; k < branchCands.length; k++) {
        if (budgetExhausted) {
          break;
        }
        const cand = branchCands[k];
        if (currentCost + cand.rawCost + otherLb >= bestRawCost - LB_EPS) {
          // Since branchCands are sorted by rawCost ASC, no further candidate can beat bestRawCost
          break;
        }

        applyMask(occWords, cand.mask, wordCount);
        currentStarts[chosenIdx] = cand.startSlot;
        currentCands[chosenIdx] = cand;

        dfs(
          depth + 1,
          currentCost + cand.rawCost,
          freeRemaining - jobDur,
          durRemaining - jobDur
        );

        currentCands[chosenIdx] = null;
        currentStarts[chosenIdx] = -1;
        clearMask(occWords, cand.mask, wordCount);
      }

      assigned[chosenIdx] = 0;
    };

    dfs(0, fixedRawCost, baseFreeCount, totalFlexDuration);
    totalNodesExplored += costNodesExplored;
  }

  // Step 6: Build final proposed schedule, savings, and deterministic explanations
  const finalAssignment = new Map<string, number>(fixedAssignment);
  for (const [jobId, startSlot] of bestFlexAssignment.entries()) {
    finalAssignment.set(jobId, startSlot);
  }

  const exhaustive = !budgetExhausted;
  const optimalityStatus = exhaustive ? 'proven_optimal' : 'heuristic_recommendation';
  const algorithmName = exhaustive
    ? 'Exact Branch-and-Bound'
    : timeExhausted
      ? 'Bounded Search Heuristic (Time Budget Reached)'
      : 'Bounded Search Heuristic (Exact Node Budget Reached)';
  const algorithmNotes = exhaustive
    ? `Exhaustive Branch-and-Bound with MRV ordering and admissible tariff lower bounds proved global cost optimality across ${totalNodesExplored} explored node(s).`
    : timeExhausted
      ? `Search stopped at wall-clock time guard (${Math.round(timeBudgetMs)} ms, ${totalNodesExplored} node(s) explored) and returned the best verified feasible schedule found; global optimality is not guaranteed.`
      : `Search stopped at node budget (${nodeBudget} nodes) and returned the best verified feasible schedule found; global optimality is not guaranteed.`;

  const proposedLabel = exhaustive
    ? 'EnergyShift Optimized (Proven Optimal)'
    : 'EnergyShift Optimized (Bounded Heuristic Recommendation)';

  const { plan: proposedPlan } = buildSchedulePlan(
    proposedLabel,
    scenario.jobs,
    finalAssignment,
    scenario.tariffs,
    availableMask
  );

  const explanations = buildDeterministicExplanations(
    scenario,
    baselinePlan,
    proposedPlan,
    optimalityStatus
  );

  const baselineCost = baselinePlan.metrics.totalCost;
  const proposedCost = proposedPlan.metrics.totalCost;
  const costDelta = round4(baselineCost - proposedCost);
  const costSavingsPct =
    baselineCost > 0 ? round4((costDelta / baselineCost) * 100) : 0;
  const peakEnergyAvoidedKwh = round4(
    baselinePlan.metrics.peakEnergyKwh - proposedPlan.metrics.peakEnergyKwh
  );

  const baselineStartById = new Map<string, number>();
  for (const bp of baselinePlan.placements) {
    baselineStartById.set(bp.jobId, bp.startSlot);
  }

  let jobsMoved = 0;
  let jobsLockedOrStarted = 0;
  for (const pp of proposedPlan.placements) {
    if (pp.locked || pp.started) {
      jobsLockedOrStarted++;
    } else if (baselineStartById.get(pp.jobId) !== pp.startSlot) {
      jobsMoved++;
    }
  }

  return {
    isSampleData: scenario.isSampleData,
    feasible: true,
    optimalityStatus,
    algorithmName,
    algorithmNotes,
    searchStats: {
      nodesExplored: totalNodesExplored,
      nodeBudget,
      elapsedMs: roundElapsedMs(startMs),
      exhaustive,
    },
    validationIssues: [],
    baseline: baselinePlan,
    proposed: proposedPlan,
    savings: {
      costDelta,
      costSavingsPct,
      peakEnergyAvoidedKwh,
      jobsMoved,
      jobsLockedOrStarted,
    },
    explanations,
    infeasibility: null,
  };
}
