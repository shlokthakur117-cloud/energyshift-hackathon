import type { JobInput, TariffSlot } from '@/types/energyshift';
import { round4 } from './validator';

export interface CandidatePlacement {
  startSlot: number;
  rawCost: number;
  roundedCost: number;
  mask: Int32Array;
}

export interface FeasibilitySolveResult {
  feasible: boolean;
  assignment: Map<string, number> | null;
  nodesExplored: number;
  budgetExhausted: boolean;
  timeExhausted: boolean;
}

export function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Deterministic job comparator for Earliest Due Date (EDD).
 */
export function compareJobsEDD(a: JobInput, b: JobInput): number {
  if (a.dueTime !== b.dueTime) {
    return a.dueTime - b.dueTime;
  }
  if (a.earliestStart !== b.earliestStart) {
    return a.earliestStart - b.earliestStart;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Deterministic string ID comparison independent of host locale.
 */
export function compareStringsDeterministic(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Builds an Int32Array bitmask covering half-open interval `[startSlot, endSlot)`.
 */
export function buildIntervalBitmask(
  startSlot: number,
  endSlot: number,
  wordCount: number
): Int32Array {
  const mask = new Int32Array(wordCount);
  for (let t = startSlot; t < endSlot; t++) {
    mask[t >>> 5] |= 1 << (t & 31);
  }
  return mask;
}

/**
 * Builds the initial occupancy bitmask where `1` means unavailable or occupied by a fixed job.
 */
export function buildInitialOccupiedWords(
  freeMask: boolean[],
  wordCount: number
): { occWords: Int32Array; freeCount: number } {
  const occWords = new Int32Array(wordCount);
  let freeCount = 0;

  for (let t = 0; t < freeMask.length; t++) {
    if (freeMask[t]) {
      freeCount++;
    } else {
      occWords[t >>> 5] |= 1 << (t & 31);
    }
  }

  return { occWords, freeCount };
}

export function hasMaskConflict(
  occWords: Int32Array,
  candMask: Int32Array,
  wordCount: number
): boolean {
  for (let w = 0; w < wordCount; w++) {
    if ((occWords[w] & candMask[w]) !== 0) {
      return true;
    }
  }
  return false;
}

export function applyMask(
  occWords: Int32Array,
  candMask: Int32Array,
  wordCount: number
): void {
  for (let w = 0; w < wordCount; w++) {
    occWords[w] |= candMask[w];
  }
}

export function clearMask(
  occWords: Int32Array,
  candMask: Int32Array,
  wordCount: number
): void {
  for (let w = 0; w < wordCount; w++) {
    occWords[w] &= ~candMask[w];
  }
}

/**
 * Precomputes all contiguous valid start slots for a flexible job against `freeMask`.
 * When `tariffs` is `null` (feasibility-only mode), skips cost computation.
 */
export function buildJobCandidates(
  job: JobInput,
  freeMask: boolean[],
  tariffs: TariffSlot[] | null,
  wordCount: number
): CandidatePlacement[] {
  const candidates: CandidatePlacement[] = [];
  const maxStart = job.dueTime - job.duration;

  for (let s = job.earliestStart; s <= maxStart; s++) {
    let valid = true;
    let rawCost = 0;
    for (let t = s; t < s + job.duration; t++) {
      if (!freeMask[t]) {
        valid = false;
        break;
      }
      if (tariffs !== null) {
        rawCost += job.energyPerSlot * tariffs[t].pricePerKwh;
      }
    }
    if (valid) {
      candidates.push({
        startSlot: s,
        rawCost,
        roundedCost: tariffs !== null ? round4(rawCost) : 0,
        mask: buildIntervalBitmask(s, s + job.duration, wordCount),
      });
    }
  }

  return candidates;
}

/**
 * Exact Branch-and-Bound feasibility solver with MRV, capacity pruning, bounded node/time
 * guards, and optional start-slot-sum minimization (for deterministic baseline fallback
 * when greedy EDD conflicts).
 */
export function solveFeasibilityBnB(
  flexJobs: JobInput[],
  freeMask: boolean[],
  nodeBudget: number,
  minimizeStartSum: boolean,
  deadlineMs?: number
): FeasibilitySolveResult {
  const horizonSlots = freeMask.length;
  const wordCount = Math.max(1, Math.ceil(horizonSlots / 32));
  const { occWords, freeCount } = buildInitialOccupiedWords(freeMask, wordCount);
  const n = flexJobs.length;

  if (n === 0) {
    return {
      feasible: true,
      assignment: new Map<string, number>(),
      nodesExplored: 0,
      budgetExhausted: false,
      timeExhausted: false,
    };
  }

  const orderedJobs = [...flexJobs].sort(compareJobsEDD);
  const allCandidates = orderedJobs.map((job) =>
    buildJobCandidates(job, freeMask, null, wordCount)
  );

  let totalDuration = 0;
  for (let i = 0; i < n; i++) {
    totalDuration += orderedJobs[i].duration;
    if (allCandidates[i].length === 0) {
      return {
        feasible: false,
        assignment: null,
        nodesExplored: 0,
        budgetExhausted: false,
        timeExhausted: false,
      };
    }
  }

  if (totalDuration > freeCount) {
    return {
      feasible: false,
      assignment: null,
      nodesExplored: 0,
      budgetExhausted: false,
      timeExhausted: false,
    };
  }

  const assigned = new Uint8Array(n);
  const currentStarts = new Int32Array(n).fill(-1);
  let bestStarts: Int32Array | null = null;
  let bestStartSum = Infinity;
  let nodesExplored = 0;
  let budgetExhausted = false;
  let timeExhausted = false;
  let foundAny = false;

  const compatibleLists: CandidatePlacement[][] = Array.from({ length: n }, () => []);

  function dfs(
    depth: number,
    currentStartSum: number,
    freeRemaining: number,
    durRemaining: number
  ): void {
    if (budgetExhausted || (!minimizeStartSum && foundAny)) {
      return;
    }

    if (durRemaining > freeRemaining) {
      return;
    }

    if (depth === n) {
      if (!minimizeStartSum || currentStartSum < bestStartSum) {
        bestStartSum = currentStartSum;
        if (bestStarts === null) {
          bestStarts = currentStarts.slice();
        } else {
          bestStarts.set(currentStarts);
        }
        foundAny = true;
      }
      return;
    }

    if (
      deadlineMs !== undefined &&
      (nodesExplored === 0 || (nodesExplored & 255) === 0) &&
      nowMs() >= deadlineMs
    ) {
      budgetExhausted = true;
      timeExhausted = true;
      return;
    }

    if (nodesExplored >= nodeBudget) {
      budgetExhausted = true;
      return;
    }
    nodesExplored++;

    let chosenIdx = -1;
    let bestDomainSize = Infinity;
    let minStartLb = 0;

    for (let i = 0; i < n; i++) {
      if (assigned[i] === 1) {
        continue;
      }
      const cands = allCandidates[i];
      const compat = compatibleLists[i];
      compat.length = 0;
      let firstCompatStart = -1;

      for (let k = 0; k < cands.length; k++) {
        const cand = cands[k];
        if (!hasMaskConflict(occWords, cand.mask, wordCount)) {
          if (firstCompatStart === -1) {
            firstCompatStart = cand.startSlot;
          }
          compat.push(cand);
        }
      }

      if (compat.length === 0) {
        return; // Domain wipeout
      }

      minStartLb += firstCompatStart;
      if (minimizeStartSum && currentStartSum + minStartLb >= bestStartSum) {
        return;
      }

      if (compat.length < bestDomainSize) {
        bestDomainSize = compat.length;
        chosenIdx = i;
      }
    }

    if (chosenIdx === -1) {
      return;
    }

    // `assigned[chosenIdx] = 1` prevents child frames from overwriting `compatibleLists[chosenIdx]`.
    assigned[chosenIdx] = 1;
    const branchCands = compatibleLists[chosenIdx];
    const jobDur = orderedJobs[chosenIdx].duration;

    for (let k = 0; k < branchCands.length; k++) {
      if (budgetExhausted || (!minimizeStartSum && foundAny)) {
        break;
      }
      const cand = branchCands[k];
      if (
        minimizeStartSum &&
        currentStartSum + cand.startSlot + (minStartLb - branchCands[0].startSlot) >=
          bestStartSum
      ) {
        // Since branchCands are ordered by startSlot ASC, further candidates cannot improve bestStartSum
        break;
      }

      applyMask(occWords, cand.mask, wordCount);
      currentStarts[chosenIdx] = cand.startSlot;

      dfs(
        depth + 1,
        currentStartSum + cand.startSlot,
        freeRemaining - jobDur,
        durRemaining - jobDur
      );

      currentStarts[chosenIdx] = -1;
      clearMask(occWords, cand.mask, wordCount);
    }

    assigned[chosenIdx] = 0;
  }

  dfs(0, 0, freeCount, totalDuration);

  if (bestStarts === null) {
    return {
      feasible: false,
      assignment: null,
      nodesExplored,
      budgetExhausted,
      timeExhausted,
    };
  }

  const resultMap = new Map<string, number>();
  const finalStarts: Int32Array = bestStarts;
  for (let i = 0; i < n; i++) {
    resultMap.set(orderedJobs[i].id, finalStarts[i]);
  }

  return {
    feasible: true,
    assignment: resultMap,
    nodesExplored,
    budgetExhausted,
    timeExhausted,
  };
}
