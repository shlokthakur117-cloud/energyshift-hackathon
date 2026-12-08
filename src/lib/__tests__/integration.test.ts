import { describe, expect, it } from 'vitest';
import { POST as draftJobPost } from '@/app/api/draft-job/route';
import {
  SAMPLE_SCENARIOS,
  cloneScenario,
  exportScheduleCsv,
  exportScheduleJson,
  getDefaultScenario,
} from '@/lib/data';
import { parseDraftJobDeterministic, sanitizeJobDraft } from '@/lib/draftParser';
import { getAvailableSlotMask, optimizeSchedule, validateJobInput } from '@/lib/scheduler';
import type { DraftJobResponse } from '@/types/energyshift';

describe('EnergyShift End-to-End Integration', () => {
  it('optimizes Scenario 1 (default sample) to proven optimality with positive savings and consistent explanation math', () => {
    const scenario = getDefaultScenario();
    const result = optimizeSchedule(scenario);

    expect(result.isSampleData).toBe(true);
    expect(result.feasible).toBe(true);
    expect(result.optimalityStatus).toBe('proven_optimal');
    expect(result.baseline).not.toBeNull();
    expect(result.proposed).not.toBeNull();
    expect(result.savings).not.toBeNull();
    expect(result.explanations).not.toBeNull();

    const baselineCost = result.baseline!.metrics.totalCost;
    const proposedCost = result.proposed!.metrics.totalCost;
    expect(proposedCost).toBeLessThan(baselineCost);
    expect(result.savings!.costDelta).toBeCloseTo(baselineCost - proposedCost, 4);

    // Locked/started job JOB-101 must remain at slot 5
    const job101 = result.proposed!.placements.find((p) => p.jobId === 'JOB-101');
    expect(job101?.startSlot).toBe(5);
    expect(job101?.started).toBe(true);

    // Total energy invariant across baseline and proposed
    expect(result.proposed!.metrics.totalEnergyKwh).toBeCloseTo(
      result.baseline!.metrics.totalEnergyKwh,
      4
    );

    // Sum of per-job costDelta matches negative savings
    const sumDeltas = result.explanations!.jobMoves.reduce(
      (sum, m) => sum + m.costDelta,
      0
    );
    expect(sumDeltas).toBeCloseTo(-result.savings!.costDelta, 4);

    // Exports include sample labeling and results
    const csv = exportScheduleCsv(scenario, result);
    expect(csv).toContain('# Sample Data: YES');
    expect(csv).toContain('JOB-101');

    const json = JSON.parse(exportScheduleJson(scenario, result));
    expect(json.isSampleData).toBe(true);
    expect(json.result.optimalityStatus).toBe('proven_optimal');
  });

  it('optimizes Scenario 2 (2 locked jobs) while pinning both locked jobs', () => {
    const scenario2 = SAMPLE_SCENARIOS.find(
      (s) => s.id === 'sample-foundry-locked'
    );
    expect(scenario2).toBeDefined();
    const result = optimizeSchedule(scenario2!);

    expect(result.feasible).toBe(true);
    expect(result.optimalityStatus).toBe('proven_optimal');
    expect(result.savings!.jobsLockedOrStarted).toBe(2);
    expect(result.savings!.costDelta).toBeGreaterThan(0);

    const p201 = result.proposed!.placements.find((p) => p.jobId === 'JOB-201');
    const p202 = result.proposed!.placements.find((p) => p.jobId === 'JOB-202');
    expect(p201?.startSlot).toBe(6);
    expect(p202?.startSlot).toBe(11);
  });

  it('flags Scenario 3 as infeasible, names affected jobs, and becomes feasible after relaxing constraint', () => {
    const scenario3 = cloneScenario(
      SAMPLE_SCENARIOS.find((s) => s.id === 'sample-infeasible-conflict')!
    );
    const infeasibleResult = optimizeSchedule(scenario3);

    expect(infeasibleResult.feasible).toBe(false);
    expect(infeasibleResult.optimalityStatus).toBe('infeasible');
    expect(infeasibleResult.proposed).toBeNull();
    expect(infeasibleResult.infeasibility).not.toBeNull();
    expect(infeasibleResult.infeasibility!.details.length).toBeGreaterThan(0);

    // Removing the 4h downtime window or extending JOB-304 dueTime should resolve infeasibility
    const fixed = cloneScenario(scenario3);
    const job304 = fixed.jobs.find((j) => j.id === 'JOB-304')!;
    job304.dueTime = 23;
    const resolvedResult = optimizeSchedule(fixed);

    expect(resolvedResult.feasible).toBe(true);
    expect(resolvedResult.optimalityStatus).toBe('proven_optimal');
  });

  it('parses natural-language prompts via deterministic fallback and enforces schema bounds', () => {
    const parsed = parseDraftJobDeterministic(
      '3-slot heat treat job, 65 kWh per slot, earliest 10:00, due by 22:00',
      24
    );
    expect(parsed.draft.duration).toBe(3);
    expect(parsed.draft.energyPerSlot).toBe(65);
    expect(parsed.draft.earliestStart).toBe(10);
    expect(parsed.draft.dueTime).toBe(22);
    expect(validateJobInput(parsed.draft, 24)).toHaveLength(0);

    const clamped = sanitizeJobDraft(
      {
        id: 'test job!',
        name: 'Tight Run',
        duration: 5,
        energyPerSlot: 20,
        earliestStart: 20,
        dueTime: 22,
      },
      24
    );
    expect(clamped.warnings.length).toBeGreaterThan(0);
    expect(validateJobInput(clamped.draft, 24)).toHaveLength(0);
  });

  it('independently verifies zero overlaps, hard constraints, pinned jobs under tariff shifts, and dynamic recalculation', () => {
    const scenario = getDefaultScenario();
    const initial = optimizeSchedule(scenario);
    expect(initial.feasible).toBe(true);

    // 1. Comparable baseline and proposed job sets
    const baseIds = initial.baseline!.placements.map((p) => p.jobId).sort();
    const propIds = initial.proposed!.placements.map((p) => p.jobId).sort();
    expect(propIds).toEqual(scenario.jobs.map((j) => j.id).sort());
    expect(baseIds).toEqual(propIds);

    // 2. Non-overlap, availability mask, and release/deadline checks
    const availableMask = getAvailableSlotMask(scenario.machine);
    const occupied = new Set<number>();
    for (const p of initial.proposed!.placements) {
      const job = scenario.jobs.find((j) => j.id === p.jobId)!;
      expect(p.endSlot - p.startSlot).toBe(job.duration);
      expect(p.startSlot).toBeGreaterThanOrEqual(job.earliestStart);
      expect(p.endSlot).toBeLessThanOrEqual(job.dueTime);
      for (let t = p.startSlot; t < p.endSlot; t++) {
        expect(availableMask[t]).toBe(true);
        expect(occupied.has(t)).toBe(false);
        occupied.add(t);
      }
    }

    // 3. Invert tariffs at 16..20 vs 20..23 and hike slot 5..7 price; locked JOB-101 stays at 5 while flexible jobs re-route
    const altered = cloneScenario(scenario);
    altered.tariffs[5].pricePerKwh = 9.99;
    altered.tariffs[6].pricePerKwh = 9.99;
    for (let t = 16; t < 20; t++) {
      altered.tariffs[t].pricePerKwh = 0.05;
      altered.tariffs[t].tier = 'off-peak';
    }
    for (let t = 20; t < 23; t++) {
      altered.tariffs[t].pricePerKwh = 0.55;
      altered.tariffs[t].tier = 'peak';
    }
    const recalculated = optimizeSchedule(altered);
    expect(recalculated.feasible).toBe(true);
    expect(recalculated.proposed!.placements.find((p) => p.jobId === 'JOB-101')?.startSlot).toBe(5);
    const heatTreatInitial = initial.proposed!.placements.find((p) => p.jobId === 'JOB-103')!.startSlot;
    const heatTreatRecalc = recalculated.proposed!.placements.find((p) => p.jobId === 'JOB-103')!.startSlot;
    expect(heatTreatRecalc).not.toBe(heatTreatInitial);
  });

  it('supports main judge demo flow (default -> infeasible diagnostics -> return to default) and job edits recomputing schedule', () => {
    // 1. Default scenario starts feasible & proven optimal
    const defaultScenario = getDefaultScenario();
    const defaultResult = optimizeSchedule(defaultScenario);
    expect(defaultResult.feasible).toBe(true);
    expect(defaultResult.optimalityStatus).toBe('proven_optimal');

    // 2. Switch to infeasible conflict demo and confirm diagnostics identify affected jobs
    const infeasibleScenario = cloneScenario(
      SAMPLE_SCENARIOS.find((s) => s.id === 'sample-infeasible-conflict')!
    );
    const infeasibleResult = optimizeSchedule(infeasibleScenario);
    expect(infeasibleResult.feasible).toBe(false);
    expect(infeasibleResult.optimalityStatus).toBe('infeasible');
    expect(infeasibleResult.proposed).toBeNull();
    expect(
      infeasibleResult.infeasibility?.details.some((d) =>
        d.affectedJobIds.includes('JOB-303') || d.affectedJobIds.includes('JOB-304')
      )
    ).toBe(true);

    // 3. Return to default scenario preserves exact original baseline/proposed metrics
    const returnedDefault = getDefaultScenario();
    const returnedResult = optimizeSchedule(returnedDefault);
    expect(returnedResult.feasible).toBe(true);
    expect(returnedResult.optimalityStatus).toBe('proven_optimal');
    expect(returnedResult.proposed!.metrics.totalCost).toBeCloseTo(
      defaultResult.proposed!.metrics.totalCost,
      4
    );

    // 4. Editing a job input changes recomputed placement/cost while keeping locked JOB-101 pinned
    const jobEdited = cloneScenario(defaultScenario);
    const job103 = jobEdited.jobs.find((j) => j.id === 'JOB-103')!;
    job103.energyPerSlot = 120;
    const editedResult = optimizeSchedule(jobEdited);
    expect(editedResult.feasible).toBe(true);
    expect(editedResult.proposed!.metrics.totalCost).toBeGreaterThan(
      defaultResult.proposed!.metrics.totalCost
    );
    expect(
      editedResult.proposed!.placements.find((p) => p.jobId === 'JOB-101')?.startSlot
    ).toBe(5);
  });

  it('uses deterministic fallback cleanly in /api/draft-job when GEMINI_API_KEY is absent', async () => {
    const previousKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const req = new Request('http://localhost/api/draft-job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: '2-slot precision CNC batch, 42 kWh/slot, earliest slot 4, due slot 18',
          horizonSlots: 24,
        }),
      });
      const res = await draftJobPost(req);
      expect(res.status).toBe(200);
      const data = (await res.json()) as DraftJobResponse;
      expect(data.ok).toBe(true);
      expect(data.source).toBe('deterministic-fallback');
      expect(data.draft?.duration).toBe(2);
      expect(data.draft?.energyPerSlot).toBe(42);
      expect(data.draft?.earliestStart).toBe(4);
      expect(data.draft?.dueTime).toBe(18);
    } finally {
      if (previousKey !== undefined) {
        process.env.GEMINI_API_KEY = previousKey;
      }
    }
  });
});
