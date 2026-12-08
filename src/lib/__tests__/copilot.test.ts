import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyCopilotProposal,
  parseAndValidateModelCopilotJson,
  parseScenarioPatchDeterministic,
  simulateCopilotProposal,
  validateCopilotPayload,
} from '@/lib/copilot';
import { SAMPLE_SCENARIOS, cloneScenario, getDefaultScenario } from '@/lib/data';
import { resetRateLimitStore } from '@/lib/rateLimit';
import { getAvailableSlotMask, optimizeSchedule } from '@/lib/scheduler';
import type { CopilotResponse } from '@/types/energyshift';

const mockInteractionsCreate = vi.fn();

vi.mock('@google/genai', () => ({
  GoogleGenAI: class MockGoogleGenAI {
    interactions = {
      create: mockInteractionsCreate,
    };
  },
}));

import { POST as copilotPost } from '@/app/api/copilot/route';

describe('Scenario Copilot Patching & API Route', () => {
  beforeEach(() => {
    mockInteractionsCreate.mockReset();
    resetRateLimitStore();
  });

  it('parses, applies, and optimizes valid tariff range changes without mutating locked/started jobs', () => {
    const scenario = getDefaultScenario();
    const res = parseScenarioPatchDeterministic(
      'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
      scenario
    );

    expect(res.ok).toBe(true);
    expect(res.source).toBe('deterministic-fallback');
    expect(res.proposal).toBeDefined();

    const sim = simulateCopilotProposal(scenario, res.proposal!, (s) =>
      optimizeSchedule(s)
    );

    // Original scenario remains untouched before explicit Apply
    expect(scenario.tariffs[16].pricePerKwh).toBe(0.34);
    expect(sim.previewScenario.tariffs[16].pricePerKwh).toBe(0.5);
    expect(sim.previewScenario.tariffs[19].pricePerKwh).toBe(0.5);
    expect(sim.previewScenario.tariffs[20].pricePerKwh).toBe(0.1);

    // Deterministic optimizer produces feasible schedule with locked JOB-101 still fixed at slot 5
    expect(sim.projectedResult.feasible).toBe(true);
    expect(sim.projectedResult.optimalityStatus).toBe('proven_optimal');
    expect(
      sim.projectedResult.proposed!.placements.find((p) => p.jobId === 'JOB-101')
        ?.startSlot
    ).toBe(5);
  });

  it('supports updating existing job parameters (changing cost/feasibility and resolving infeasibility)', () => {
    const scenario1 = getDefaultScenario();
    const energyEditRes = parseScenarioPatchDeterministic(
      'Set JOB-103 energy to 120 kWh per slot.',
      scenario1
    );
    expect(energyEditRes.ok).toBe(true);
    const updatedSim = simulateCopilotProposal(
      scenario1,
      energyEditRes.proposal!,
      (s) => optimizeSchedule(s)
    );
    expect(updatedSim.projectedResult.feasible).toBe(true);
    expect(updatedSim.projectedResult.proposed!.metrics.totalCost).toBeGreaterThan(
      updatedSim.currentResult.proposed!.metrics.totalCost
    );

    // Explicitly supports setting JOB-103 due time to 23:00 on Scenario 1 and tightening to 20:00 triggering honest infeasibility
    const sameRes = parseScenarioPatchDeterministic(
      "Change JOB-103's due time to 23:00.",
      scenario1
    );
    expect(sameRes.ok).toBe(true);

    const tightenRes = parseScenarioPatchDeterministic(
      "Change JOB-103's due time to 20:00.",
      scenario1
    );
    expect(tightenRes.ok).toBe(true);
    const tightenedSim = simulateCopilotProposal(
      scenario1,
      tightenRes.proposal!,
      (s) => optimizeSchedule(s)
    );
    expect(tightenedSim.projectedResult.feasible).toBe(false);
    expect(tightenedSim.projectedResult.infeasibility).not.toBeNull();

    const infeasible = cloneScenario(
      SAMPLE_SCENARIOS.find((s) => s.id === 'sample-infeasible-conflict')!
    );
    const fixRes = parseScenarioPatchDeterministic(
      "Change JOB-304's due time to 23:00.",
      infeasible
    );
    expect(fixRes.ok).toBe(true);
    const fixedSim = simulateCopilotProposal(infeasible, fixRes.proposal!, (s) =>
      optimizeSchedule(s)
    );
    expect(fixedSim.currentResult.feasible).toBe(false);
    expect(fixedSim.projectedResult.feasible).toBe(true);
    expect(fixedSim.projectedResult.optimalityStatus).toBe('proven_optimal');
  });

  it('parses word counts like "three-hour job" and optimizes added job without overlaps', () => {
    const scenario = getDefaultScenario();
    const res = parseScenarioPatchDeterministic(
      'Add a three-hour job using 80 kWh per slot, due by 23:00.',
      scenario
    );

    expect(res.ok).toBe(true);
    const op = res.proposal!.operations[0];
    expect(op.type).toBe('add_job');
    if (op.type === 'add_job') {
      expect(op.job.duration).toBe(3);
      expect(op.job.energyPerSlot).toBe(80);
      expect(op.job.dueTime).toBe(23);
    }

    const { nextScenario } = applyCopilotProposal(scenario, res.proposal!);
    expect(nextScenario.jobs.length).toBe(scenario.jobs.length + 1);
    const optimized = optimizeSchedule(nextScenario);
    const mask = getAvailableSlotMask(nextScenario.machine);
    const seenSlots = new Set<number>();
    if (optimized.feasible && optimized.proposed) {
      for (const p of optimized.proposed.placements) {
        for (let t = p.startSlot; t < p.endSlot; t++) {
          expect(mask[t]).toBe(true);
          expect(seenSlots.has(t)).toBe(false);
          seenSlots.add(t);
        }
      }
    } else {
      expect(optimized.infeasibility).not.toBeNull();
    }
  });

  it('rejects unknown job IDs, out-of-range times, malformed JSON/model output, and unsupported constraints', () => {
    const scenario = getDefaultScenario();

    const unknownJob = parseScenarioPatchDeterministic(
      "Change JOB-999's due time to 23:00.",
      scenario
    );
    expect(unknownJob.ok).toBe(false);
    expect(unknownJob.error).toMatch(/unknown job id/i);

    const outOfRangeTariff = parseScenarioPatchDeterministic(
      'Set the tariff from 22:00 to 27:00 to $0.50 per kWh.',
      scenario
    );
    expect(outOfRangeTariff.ok).toBe(false);
    expect(outOfRangeTariff.error).toMatch(/outside|out of range/i);

    const outOfRangeDue = parseScenarioPatchDeterministic(
      "Change JOB-103's due time to 26:00.",
      scenario
    );
    expect(outOfRangeDue.ok).toBe(false);
    expect(outOfRangeDue.error).toMatch(/outside/i);

    const malformedJson = parseAndValidateModelCopilotJson(
      '{broken json',
      scenario,
      'Change JOB-103 due time to 20:00'
    );
    expect(malformedJson.ok).toBe(false);
    if (!malformedJson.ok) {
      expect(malformedJson.error).toMatch(/malformed model output/i);
    }

    const badStructure = validateCopilotPayload(
      { status: 'proposal', summary: 'Bad', explanation: 'None', operations: [] },
      scenario,
      'Set tariff'
    );
    expect(badStructure.ok).toBe(false);

    const unsupportedSplit = parseScenarioPatchDeterministic(
      'Split JOB-103 across midday downtime so half runs before lunch.',
      scenario
    );
    expect(unsupportedSplit.ok).toBe(false);
    expect(unsupportedSplit.unsupported).toBe(true);
    expect(unsupportedSplit.error).toMatch(/continuous block|splitting/i);

    const unsupportedPrecedence = parseScenarioPatchDeterministic(
      'Always run JOB-104 before JOB-107 with a 1h changeover buffer.',
      scenario
    );
    expect(unsupportedPrecedence.ok).toBe(false);
    expect(unsupportedPrecedence.unsupported).toBe(true);

    const unsupportedMultiMachine = parseScenarioPatchDeterministic(
      'Move JOB-103 to Press Line B.',
      scenario
    );
    expect(unsupportedMultiMachine.ok).toBe(false);
    expect(unsupportedMultiMachine.unsupported).toBe(true);
  });

  it('preserves locked and started jobs unless explicitly targeted by the user', () => {
    const scenario = getDefaultScenario();

    const implicitUnlockAttempt = validateCopilotPayload(
      {
        status: 'proposal',
        summary: 'Unlock all jobs',
        explanation: 'Unpin job',
        operations: [
          {
            type: 'update_job',
            jobId: 'JOB-101',
            locked: false,
            started: false,
            fixedStartSlot: null,
          },
        ],
      },
      scenario,
      'Move flexible jobs to cheaper evening hours.'
    );
    expect(implicitUnlockAttempt.ok).toBe(false);
    if (!implicitUnlockAttempt.ok) {
      expect(implicitUnlockAttempt.error).toMatch(/preserved by default/i);
    }

    const explicitUnlock = parseScenarioPatchDeterministic(
      'Unlock JOB-101 so the scheduler can move it.',
      scenario
    );
    expect(explicitUnlock.ok).toBe(true);
  });

  it('uses deterministic fallback in POST /api/copilot when GEMINI_API_KEY is missing, times out, or errors, and succeeds with valid Gemini JSON', async () => {
    const scenario = getDefaultScenario();
    const prevKey = process.env.GEMINI_API_KEY;

    try {
      // 1. No-key fallback
      delete process.env.GEMINI_API_KEY;
      const noKeyReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
        body: JSON.stringify({
          prompt: 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
          scenario,
        }),
      });
      const noKeyRes = await copilotPost(noKeyReq);
      expect(noKeyRes.status).toBe(200);
      const noKeyJson = (await noKeyRes.json()) as CopilotResponse;
      expect(noKeyJson.ok).toBe(true);
      expect(noKeyJson.source).toBe('deterministic-fallback');
      expect(noKeyJson.warnings?.some((w) => w.includes('not configured'))).toBe(true);

      // 2. Gemini configured & succeeds with validated structured patch
      process.env.GEMINI_API_KEY = 'fake-test-key-never-logged';
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          status: 'proposal',
          summary: 'Extend JOB-103 due time to 20:00',
          explanation: 'Updates JOB-103 due time for recalculation.',
          operations: [
            {
              type: 'update_job',
              jobId: 'JOB-103',
              dueTime: 20,
            },
          ],
          warnings: [],
        }),
      });
      const geminiReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.2' },
        body: JSON.stringify({
          prompt: "Change JOB-103's due time to 20:00.",
          scenario,
        }),
      });
      const geminiRes = await copilotPost(geminiReq);
      expect(geminiRes.status).toBe(200);
      const geminiJson = (await geminiRes.json()) as CopilotResponse;
      expect(geminiJson.ok).toBe(true);
      expect(geminiJson.source).toBe('gemini');
      expect(geminiJson.proposal?.operations[0]).toEqual({
        type: 'update_job',
        jobId: 'JOB-103',
        dueTime: 20,
      });

      // 3. Gemini configured but returns malformed JSON -> rejected cleanly
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: 'not valid json output',
      });
      const badModelReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.3' },
        body: JSON.stringify({
          prompt: "Change JOB-103's due time to 20:00.",
          scenario,
        }),
      });
      const badModelRes = await copilotPost(badModelReq);
      const badModelJson = (await badModelRes.json()) as CopilotResponse;
      expect(badModelJson.ok).toBe(false);
      expect(badModelJson.source).toBe('gemini');
      expect(badModelJson.error).toMatch(/malformed/i);

      // 4. Gemini timeout -> safe fallback
      const timeoutErr = new Error('Request timed out after 25000ms');
      timeoutErr.name = 'APITimeoutError';
      mockInteractionsCreate.mockRejectedValueOnce(timeoutErr);
      const timeoutReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.4' },
        body: JSON.stringify({
          prompt: 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
          scenario,
        }),
      });
      const timeoutRes = await copilotPost(timeoutReq);
      const timeoutJson = (await timeoutRes.json()) as CopilotResponse;
      expect(timeoutJson.ok).toBe(true);
      expect(timeoutJson.source).toBe('deterministic-fallback');
      expect(timeoutJson.warnings?.some((w) => /timed out/i.test(w))).toBe(true);

      // 5. Gemini API error -> safe fallback without exposing key
      mockInteractionsCreate.mockRejectedValueOnce(
        new Error('503 Service Unavailable with fake-test-key-never-logged')
      );
      const errorReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.5' },
        body: JSON.stringify({
          prompt: 'Add a three-hour job using 80 kWh per slot, due by 23:00.',
          scenario,
        }),
      });
      const errorRes = await copilotPost(errorReq);
      const errorJson = (await errorRes.json()) as CopilotResponse;
      expect(errorJson.ok).toBe(true);
      expect(errorJson.source).toBe('deterministic-fallback');
      expect(JSON.stringify(errorJson)).not.toContain('fake-test-key-never-logged');

      // 6. Malformed HTTP JSON request body -> 400
      const invalidBodyReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.6' },
        body: '{bad',
      });
      const invalidBodyRes = await copilotPost(invalidBodyReq);
      expect(invalidBodyRes.status).toBe(400);

      // 7. Rate limit enforcement -> 429
      delete process.env.GEMINI_API_KEY;
      let rateLimitedStatus = 200;
      for (let i = 0; i < 30; i += 1) {
        const burstReq = new Request('http://localhost/api/copilot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.99' },
          body: JSON.stringify({
            prompt: "Change JOB-103's due time to 20:00.",
            scenario,
          }),
        });
        const burstRes = await copilotPost(burstReq);
        if (burstRes.status === 429) {
          rateLimitedStatus = 429;
          break;
        }
      }
      expect(rateLimitedStatus).toBe(429);
    } finally {
      if (prevKey !== undefined) {
        process.env.GEMINI_API_KEY = prevKey;
      } else {
        delete process.env.GEMINI_API_KEY;
      }
    }
  });

  it('retries transient 503 once onto gemini-3.5-flash-lite, does not retry 401/400, and enforces payload/Content-Type bounds', async () => {
    const scenario = getDefaultScenario();
    const prevKey = process.env.GEMINI_API_KEY;

    try {
      process.env.GEMINI_API_KEY = 'fake-test-key-never-logged';

      // A. Primary 503 high demand -> single bounded retry onto gemini-3.5-flash-lite succeeds
      mockInteractionsCreate.mockReset();
      const err503 = Object.assign(
        new Error('503 gemini-4-hydrogen is currently experiencing high demand'),
        { status: 503 }
      );
      mockInteractionsCreate
        .mockRejectedValueOnce(err503)
        .mockResolvedValueOnce({
          output_text: JSON.stringify({
            status: 'proposal',
            summary: 'Set tariff 16:00 - 20:00 to $0.50/kWh',
            explanation: 'Completed via secondary Gemini model.',
            operations: [
              {
                type: 'update_tariff_range',
                startSlot: 16,
                endSlot: 20,
                pricePerKwh: 0.5,
                tier: 'peak',
              },
            ],
            warnings: [],
          }),
        });

      const retrySuccessReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.1.1' },
        body: JSON.stringify({
          prompt: 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
          scenario,
        }),
      });
      const retrySuccessRes = await copilotPost(retrySuccessReq);
      const retrySuccessJson = (await retrySuccessRes.json()) as CopilotResponse;
      expect(mockInteractionsCreate).toHaveBeenCalledTimes(2);
      expect(retrySuccessRes.headers.get('X-RateLimit-Policy')).toContain('in-memory');
      expect(retrySuccessJson.ok).toBe(true);
      expect(retrySuccessJson.source).toBe('gemini');
      expect(retrySuccessJson.modelUsed).toBe('gemini-3.5-flash-lite');
      expect(
        retrySuccessJson.warnings?.some((w) => w.includes('gemini-3.5-flash-lite'))
      ).toBe(true);

      // A structurally valid Gemini response can still shift an explicit
      // tariff endpoint by one slot. Reject it and recover with exact parsing.
      mockInteractionsCreate.mockReset();
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          status: 'proposal',
          summary: 'Set tariff 16:00 - 20:00 to $0.50/kWh',
          explanation: 'Updates the requested tariff range.',
          operations: [
            {
              type: 'update_tariff_range',
              startSlot: 16,
              endSlot: 19,
              pricePerKwh: 0.5,
              tier: 'peak',
            },
          ],
          warnings: [],
        }),
      });
      const boundaryMismatchReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.1.7' },
        body: JSON.stringify({
          prompt: 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
          scenario,
        }),
      });
      const boundaryMismatchRes = await copilotPost(boundaryMismatchReq);
      const boundaryMismatchJson =
        (await boundaryMismatchRes.json()) as CopilotResponse;
      expect(boundaryMismatchJson.ok).toBe(true);
      expect(boundaryMismatchJson.source).toBe('deterministic-fallback');
      expect(boundaryMismatchJson.proposal?.operations[0]).toMatchObject({
        type: 'update_tariff_range',
        startSlot: 16,
        endSlot: 20,
        pricePerKwh: 0.5,
      });
      expect(boundaryMismatchJson.warnings?.[0]).toMatch(/deterministic parser/i);

      // B. Primary 503 AND single retry 503 -> capped at 2 calls, falls back deterministically
      mockInteractionsCreate.mockReset();
      mockInteractionsCreate
        .mockRejectedValueOnce(err503)
        .mockRejectedValueOnce(err503);

      const double503Req = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.1.2' },
        body: JSON.stringify({
          prompt: 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
          scenario,
        }),
      });
      const double503Res = await copilotPost(double503Req);
      const double503Json = (await double503Res.json()) as CopilotResponse;
      expect(mockInteractionsCreate).toHaveBeenCalledTimes(2);
      expect(double503Json.ok).toBe(true);
      expect(double503Json.source).toBe('deterministic-fallback');
      expect(double503Json.warnings?.some((w) => /503/i.test(w))).toBe(true);

      // C. Non-retryable 401/400 -> NEVER retries (called exactly once)
      mockInteractionsCreate.mockReset();
      const err401 = Object.assign(new Error('401 Unauthorized API key'), {
        status: 401,
      });
      mockInteractionsCreate.mockRejectedValueOnce(err401);

      const authErrReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.1.3' },
        body: JSON.stringify({
          prompt: 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
          scenario,
        }),
      });
      const authErrRes = await copilotPost(authErrReq);
      const authErrJson = (await authErrRes.json()) as CopilotResponse;
      expect(mockInteractionsCreate).toHaveBeenCalledTimes(1);
      expect(authErrJson.ok).toBe(true);
      expect(authErrJson.source).toBe('deterministic-fallback');

      // D. Security bounds: Content-Type 415, payload size >48KB 413, nested invalid scenario 400
      const wrongTypeReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'text/html', 'x-forwarded-for': '10.0.1.4' },
        body: '{}',
      });
      expect((await copilotPost(wrongTypeReq)).status).toBe(415);

      const hugeBodyReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.1.5' },
        body: JSON.stringify({
          prompt: 'a'.repeat(55_000),
          scenario,
        }),
      });
      expect((await copilotPost(hugeBodyReq)).status).toBe(413);

      const invalidNestedScenario = cloneScenario(scenario);
      invalidNestedScenario.machine.workingWindows = [];
      const badNestedReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.1.6' },
        body: JSON.stringify({
          prompt: "Change JOB-103's due time to 23:00.",
          scenario: invalidNestedScenario,
        }),
      });
      expect((await copilotPost(badNestedReq)).status).toBe(400);

      // E. Simulating/discarding keeps live scenario unmodified; applying recalculates
      const simOnly = simulateCopilotProposal(
        scenario,
        retrySuccessJson.proposal!,
        (s) => optimizeSchedule(s)
      );
      expect(scenario.tariffs[17].pricePerKwh).toBe(0.34);
      expect(simOnly.previewScenario.tariffs[17].pricePerKwh).toBe(0.5);
    } finally {
      if (prevKey !== undefined) {
        process.env.GEMINI_API_KEY = prevKey;
      } else {
        delete process.env.GEMINI_API_KEY;
      }
    }
  });
});
