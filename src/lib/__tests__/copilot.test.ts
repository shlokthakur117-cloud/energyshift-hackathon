import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyCopilotProposal,
  parseAndValidateModelCopilotJson,
  parseScenarioPatchDeterministic,
  serializeCompactScenarioContext,
  simulateCopilotProposal,
  validateCopilotPayload,
} from '@/lib/copilot';
import { SAMPLE_SCENARIOS, cloneScenario, getDefaultScenario } from '@/lib/data';
import { GEMINI_FALLBACK_MODEL_NAME, GEMINI_MODEL_NAME, redactSensitiveText } from '@/lib/geminiServer';
import { resetRateLimitStore } from '@/lib/rateLimit';
import { getAvailableSlotMask, optimizeSchedule } from '@/lib/scheduler';
import type { CopilotResponse, DraftJobResponse } from '@/types/energyshift';

const mockInteractionsCreate = vi.fn();

vi.mock('@google/genai', () => ({
  GoogleGenAI: class MockGoogleGenAI {
    interactions = {
      create: mockInteractionsCreate,
    };
  },
}));

import { POST as copilotPost } from '@/app/api/copilot/route';
import { POST as draftJobPost } from '@/app/api/draft-job/route';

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

    // Original scenario remains untouched before explicit Apply; [16, 20) updates slots 16..19 only
    expect(scenario.tariffs[16].pricePerKwh).toBe(0.34);
    expect(sim.previewScenario.tariffs[15].pricePerKwh).toBe(0.18);
    expect(sim.previewScenario.tariffs[16].pricePerKwh).toBe(0.5);
    expect(sim.previewScenario.tariffs[17].pricePerKwh).toBe(0.5);
    expect(sim.previewScenario.tariffs[18].pricePerKwh).toBe(0.5);
    expect(sim.previewScenario.tariffs[19].pricePerKwh).toBe(0.5);
    expect(sim.previewScenario.tariffs[20].pricePerKwh).toBe(0.1);

    // Deterministic optimizer produces feasible schedule with locked JOB-101 still fixed at slot 5
    expect(sim.projectedResult.feasible).toBe(true);
    expect(sim.projectedResult.optimalityStatus).toBe('proven_optimal');
    expect(
      sim.projectedResult.proposed!.placements.find((p) => p.jobId === 'JOB-101')
        ?.startSlot
    ).toBe(5);

    // Supports cents pricing (e.g. 50 cents -> $0.50/kWh)
    const centsRes = parseScenarioPatchDeterministic(
      'Set the tariff from 16:00 to 20:00 to 50 cents per kWh.',
      scenario
    );
    expect(centsRes.ok).toBe(true);
    expect(centsRes.proposal?.operations[0]).toMatchObject({
      type: 'update_tariff_range',
      startSlot: 16,
      endSlot: 20,
      pricePerKwh: 0.5,
      tier: 'peak',
    });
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

  it('minimizes scenario context sent to Gemini and redacts AIza secrets and stack traces', async () => {
    const scenario = getDefaultScenario();
    scenario.description = 'CONFIDENTIAL_PLANT_DESCRIPTION';
    scenario.machine.machineName = 'SECRET_MACHINE_LABEL';
    scenario.machine.workingWindows[0].label = 'INTERNAL_SHIFT_LABEL';
    scenario.machine.downtimeWindows[0].reason = 'INTERNAL_MAINTENANCE_REASON';
    scenario.tariffs[0].periodLabel = 'INTERNAL_TARIFF_PERIOD_LABEL';
    scenario.jobs[0].notes = 'SENSITIVE_JOB_NOTES_DO_NOT_SEND';

    const compactJson = serializeCompactScenarioContext(scenario);
    expect(compactJson).not.toContain('CONFIDENTIAL_PLANT_DESCRIPTION');
    expect(compactJson).not.toContain('SECRET_MACHINE_LABEL');
    expect(compactJson).not.toContain('INTERNAL_SHIFT_LABEL');
    expect(compactJson).not.toContain('INTERNAL_MAINTENANCE_REASON');
    expect(compactJson).not.toContain('INTERNAL_TARIFF_PERIOD_LABEL');
    expect(compactJson).not.toContain('SENSITIVE_JOB_NOTES_DO_NOT_SEND');
    expect(compactJson).toContain('"JOB-101"');
    expect(compactJson).toContain('"startSlot":5');

    const prevKey = process.env.GEMINI_API_KEY;
    const fakeAiZaKey = 'AIzaSyFakeSecretTestKey1234567890ABCD';
    try {
      process.env.GEMINI_API_KEY = fakeAiZaKey;

      // Redaction utility masks AIza keys, bearer tokens, URL query keys, and stack frames
      const redacted = redactSensitiveText(
        `Error: Bearer super-secret-token-value https://api.example.com?key=${fakeAiZaKey}\n    at runCall (src/lib/geminiServer.ts:10:5)`
      );
      expect(redacted).not.toContain(fakeAiZaKey);
      expect(redacted).not.toContain('super-secret-token-value');
      expect(redacted).not.toContain('at runCall');
      expect(redacted).toContain('[REDACTED_API_KEY]');
      expect(redacted).toContain('[REDACTED_TOKEN]');

      // Verify Gemini call receives minimized input & SDK retry disabled (retries: { strategy: 'none' })
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          status: 'proposal',
          summary: 'Set tariff 16:00 - 20:00 to $0.50/kWh',
          explanation: 'Updates peak band.',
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

      const minReq = new Request('http://localhost/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.2.1' },
        body: JSON.stringify({
          prompt: 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
          scenario,
        }),
      });
      const minRes = await copilotPost(minReq);
      expect(minRes.status).toBe(200);
      expect(mockInteractionsCreate).toHaveBeenCalledTimes(1);
      const [callParams, callOpts] = mockInteractionsCreate.mock.calls[0] as [
        { model: string; input: string },
        { timeout_ms: number; retries: { strategy: string } },
      ];
      expect(callParams.model).toBe(GEMINI_MODEL_NAME);
      expect(callParams.input).not.toContain('SENSITIVE_JOB_NOTES_DO_NOT_SEND');
      expect(callParams.input).not.toContain('INTERNAL_MAINTENANCE_REASON');
      expect(callParams.input).not.toContain('INTERNAL_TARIFF_PERIOD_LABEL');
      expect(callOpts.retries).toEqual({ strategy: 'none' });

      // Error carrying AIza key & stack trace never leaks into /api/copilot or /api/draft-job output
      mockInteractionsCreate.mockReset();
      const leakErr = Object.assign(
        new Error(
          `503 Overloaded for key=${fakeAiZaKey} Bearer tok123456789`
        ),
        {
          status: 503,
          stack: `Error: leak\n    at secretFn (/app/secret.ts:1:1)`,
        }
      );
      mockInteractionsCreate
        .mockRejectedValueOnce(leakErr)
        .mockRejectedValueOnce(leakErr);

      const leakCopilotRes = await copilotPost(
        new Request('http://localhost/api/copilot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.2.2' },
          body: JSON.stringify({
            prompt: 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
            scenario,
          }),
        })
      );
      const leakCopilotText = await leakCopilotRes.text();
      expect(leakCopilotText).not.toContain(fakeAiZaKey);
      expect(leakCopilotText).not.toContain('AIza');
      expect(leakCopilotText).not.toContain('tok123456789');
      expect(leakCopilotText).not.toContain('at secretFn');

      mockInteractionsCreate.mockReset();
      mockInteractionsCreate.mockRejectedValueOnce(
        Object.assign(new Error(`400 Invalid request key=${fakeAiZaKey}`), {
          status: 400,
        })
      );
      const draftLeakRes = await draftJobPost(
        new Request('http://localhost/api/draft-job', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.2.3' },
          body: JSON.stringify({
            prompt: '2-slot milling batch, 35 kWh/slot, earliest 06:00, due 18:00',
            horizonSlots: 24,
          }),
        })
      );
      expect(mockInteractionsCreate).toHaveBeenCalledTimes(1);
      const draftLeakText = await draftLeakRes.text();
      expect(draftLeakText).not.toContain(fakeAiZaKey);
      expect(draftLeakText).not.toContain('AIza');
      const draftLeakJson = JSON.parse(draftLeakText) as DraftJobResponse;
      expect(draftLeakJson.ok).toBe(true);
      expect(draftLeakJson.source).toBe('deterministic-fallback');
    } finally {
      if (prevKey !== undefined) {
        process.env.GEMINI_API_KEY = prevKey;
      } else {
        delete process.env.GEMINI_API_KEY;
      }
    }
  });

  it('rejects off-by-one AI ranges, never converts malformed model JSON to an unrelated proposal, and validates nested scenario payloads', async () => {
    const scenario = getDefaultScenario();
    const prompt = 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.';

    // 1. Unit checks for off-by-one ranges [16, 19), [16, 21), [15, 20)
    for (const badRange of [
      [16, 19],
      [16, 21],
      [15, 20],
    ] as const) {
      const outcome = parseAndValidateModelCopilotJson(
        JSON.stringify({
          status: 'proposal',
          summary: 'Tariff edit',
          explanation: 'Updates tariff',
          operations: [
            {
              type: 'update_tariff_range',
              startSlot: badRange[0],
              endSlot: badRange[1],
              pricePerKwh: 0.5,
              tier: 'peak',
            },
          ],
        }),
        scenario,
        prompt
      );
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.errorCode).toBe('tariff_range_mismatch');
      }
    }

    const prevKey = process.env.GEMINI_API_KEY;
    try {
      process.env.GEMINI_API_KEY = 'fake-test-key-never-logged';

      // 2. Off-by-one [16, 21) via API route recovers exact [16, 20) cleanly
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          status: 'proposal',
          summary: 'Set tariff 16:00 - 20:00 to $0.50/kWh',
          explanation: 'Shifts rate.',
          operations: [
            {
              type: 'update_tariff_range',
              startSlot: 16,
              endSlot: 21,
              pricePerKwh: 0.5,
              tier: 'peak',
            },
          ],
        }),
      });
      const recoveredRes = await copilotPost(
        new Request('http://localhost/api/copilot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.3.1' },
          body: JSON.stringify({ prompt, scenario }),
        })
      );
      const recoveredJson = (await recoveredRes.json()) as CopilotResponse;
      expect(recoveredJson.ok).toBe(true);
      expect(recoveredJson.source).toBe('deterministic-fallback');
      expect(recoveredJson.proposal?.operations[0]).toMatchObject({
        type: 'update_tariff_range',
        startSlot: 16,
        endSlot: 20,
        pricePerKwh: 0.5,
      });

      // 3. Malformed JSON from Gemini NEVER falls back even when prompt would parse deterministically
      mockInteractionsCreate.mockReset();
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: '{broken json',
      });
      const brokenJsonRes = await copilotPost(
        new Request('http://localhost/api/copilot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.3.2' },
          body: JSON.stringify({ prompt, scenario }),
        })
      );
      const brokenJsonPayload = (await brokenJsonRes.json()) as CopilotResponse;
      expect(brokenJsonPayload.ok).toBe(false);
      expect(brokenJsonPayload.source).toBe('gemini');
      expect(brokenJsonPayload.proposal).toBeUndefined();
      expect(brokenJsonPayload.error).toMatch(/malformed model output/i);

      // 4. Non-retryable 400 error calls Gemini once without retrying onto fallback model
      mockInteractionsCreate.mockReset();
      mockInteractionsCreate.mockRejectedValueOnce(
        Object.assign(new Error('400 INVALID_ARGUMENT schema mismatch'), {
          status: 400,
        })
      );
      const err400Res = await copilotPost(
        new Request('http://localhost/api/copilot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.3.3' },
          body: JSON.stringify({ prompt, scenario }),
        })
      );
      expect(mockInteractionsCreate).toHaveBeenCalledTimes(1);
      const err400Json = (await err400Res.json()) as CopilotResponse;
      expect(err400Json.ok).toBe(true);
      expect(err400Json.source).toBe('deterministic-fallback');

      // 5. Timeout triggers single bounded retry onto gemini-3.5-flash-lite
      mockInteractionsCreate.mockReset();
      mockInteractionsCreate
        .mockRejectedValueOnce(new Error('Request timed out'))
        .mockResolvedValueOnce({
          output_text: JSON.stringify({
            status: 'proposal',
            summary: 'Extend JOB-103 due time',
            explanation: 'Updated due time.',
            operations: [{ type: 'update_job', jobId: 'JOB-103', dueTime: 22 }],
          }),
        });
      const timeoutRetryRes = await copilotPost(
        new Request('http://localhost/api/copilot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.3.4' },
          body: JSON.stringify({
            prompt: "Change JOB-103's due time to 22:00.",
            scenario,
          }),
        })
      );
      expect(mockInteractionsCreate).toHaveBeenCalledTimes(2);
      const timeoutRetryJson = (await timeoutRetryRes.json()) as CopilotResponse;
      expect(timeoutRetryJson.ok).toBe(true);
      expect(timeoutRetryJson.modelUsed).toBe(GEMINI_FALLBACK_MODEL_NAME);

      // 6. Nested validation rejects non-contiguous tariff slot indices and out-of-bounds windows
      const badTariffSlotScenario = cloneScenario(scenario);
      badTariffSlotScenario.tariffs[3].slot = 99;
      expect(
        (
          await copilotPost(
            new Request('http://localhost/api/copilot', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.3.5' },
              body: JSON.stringify({ prompt, scenario: badTariffSlotScenario }),
            })
          )
        ).status
      ).toBe(400);

      const badWindowScenario = cloneScenario(scenario);
      badWindowScenario.machine.workingWindows[0].endSlot = 30;
      expect(
        (
          await copilotPost(
            new Request('http://localhost/api/copilot', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.3.6' },
              body: JSON.stringify({ prompt, scenario: badWindowScenario }),
            })
          )
        ).status
      ).toBe(400);

      // 7. /api/draft-job security bounds: 415 Content-Type, 413 >16KB body, 400 bad horizonSlots
      expect(
        (
          await draftJobPost(
            new Request('http://localhost/api/draft-job', {
              method: 'POST',
              headers: { 'Content-Type': 'text/html', 'x-forwarded-for': '10.0.3.7' },
              body: '{}',
            })
          )
        ).status
      ).toBe(415);

      expect(
        (
          await draftJobPost(
            new Request('http://localhost/api/draft-job', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.3.8' },
              body: JSON.stringify({ prompt: 'x'.repeat(17_000) }),
            })
          )
        ).status
      ).toBe(413);

      expect(
        (
          await draftJobPost(
            new Request('http://localhost/api/draft-job', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.3.9' },
              body: JSON.stringify({
                prompt: '2-slot batch, 20 kWh/slot',
                horizonSlots: 999,
              }),
            })
          )
        ).status
      ).toBe(400);
    } finally {
      if (prevKey !== undefined) {
        process.env.GEMINI_API_KEY = prevKey;
      } else {
        delete process.env.GEMINI_API_KEY;
      }
    }
  });

  it('rejects malformed Gemini output on /api/draft-job without masking as fallback, and preserves status priority on transient retry', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    try {
      process.env.GEMINI_API_KEY = 'fake-test-key-never-logged';

      // 1. Malformed JSON -> ok: false, source: 'gemini'
      mockInteractionsCreate.mockReset();
      mockInteractionsCreate.mockResolvedValueOnce({ output_text: '{not-valid-json' });
      const badJsonRes = await draftJobPost(
        new Request('http://localhost/api/draft-job', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.4.1' },
          body: JSON.stringify({ prompt: '2-slot batch, 20 kWh/slot', horizonSlots: 24 }),
        })
      );
      const badJsonPayload = (await badJsonRes.json()) as DraftJobResponse;
      expect(badJsonPayload.ok).toBe(false);
      expect(badJsonPayload.source).toBe('gemini');
      expect(badJsonPayload.error).toMatch(/malformed/i);

      // 2. Negative energy / pinned fixedStartSlot out of window -> rejected (not silently coerced)
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          id: 'DRAFT-99',
          name: 'Bad Draft',
          duration: 3,
          energyPerSlot: -15,
          earliestStart: 6,
          dueTime: 10,
          locked: true,
          started: false,
          fixedStartSlot: 20,
          reasoning: 'Invalid pinned window test',
        }),
      });
      const invalidModelRes = await draftJobPost(
        new Request('http://localhost/api/draft-job', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.4.2' },
          body: JSON.stringify({ prompt: '3-slot job', horizonSlots: 24 }),
        })
      );
      const invalidModelPayload = (await invalidModelRes.json()) as DraftJobResponse;
      expect(invalidModelPayload.ok).toBe(false);
      expect(invalidModelPayload.source).toBe('gemini');
      expect(invalidModelPayload.error).toMatch(/energyPerSlot|fixedStartSlot/i);

      // 3. HTTP 503 with "not found" in message still retries once via status priority
      mockInteractionsCreate.mockReset();
      mockInteractionsCreate
        .mockRejectedValueOnce(
          Object.assign(new Error('Backend node not found while routing 503'), { status: 503 })
        )
        .mockResolvedValueOnce({
          output_text: JSON.stringify({
            id: 'DRAFT-02',
            name: 'Shifted Batch',
            duration: 2,
            energyPerSlot: 50,
            earliestStart: 2,
            dueTime: 12,
            locked: false,
            started: false,
            fixedStartSlot: null,
            reasoning: 'Mapped with 30-min startHourOfDay=6 timing.',
          }),
        });
      const retryDraftRes = await draftJobPost(
        new Request('http://localhost/api/draft-job', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.4.3' },
          body: JSON.stringify({
            prompt: '2-slot batch, 50 kWh/slot, earliest 07:00, due 12:00',
            horizonSlots: 24,
            slotMinutes: 30,
            startHourOfDay: 6,
          }),
        })
      );
      const retryDraftPayload = (await retryDraftRes.json()) as DraftJobResponse;
      expect(retryDraftPayload.ok).toBe(true);
      expect(retryDraftPayload.source).toBe('gemini');
      expect(retryDraftPayload.modelUsed).toBe(GEMINI_FALLBACK_MODEL_NAME);
      expect(retryDraftPayload.warnings?.some((w) => /retry/i.test(w))).toBe(true);
    } finally {
      if (prevKey !== undefined) {
        process.env.GEMINI_API_KEY = prevKey;
      } else {
        delete process.env.GEMINI_API_KEY;
      }
    }
  });

  it('supports relative tariff edits, unspecified tiers, plural slots, add_job 00:00/post-midnight wrap, and pinned window bounds', () => {
    const scenario = getDefaultScenario();

    // 1. Relative tariff prompt + Gemini proposal $0.44 does NOT get overridden to $0.10
    const relativeOutcome = parseAndValidateModelCopilotJson(
      JSON.stringify({
        status: 'proposal',
        summary: 'Increase evening tariff by $0.10',
        explanation: 'Raises slots 16..19 from $0.34 to $0.44.',
        operations: [
          {
            type: 'update_tariff_range',
            startSlot: 16,
            endSlot: 20,
            pricePerKwh: 0.44,
            tier: 'peak',
          },
        ],
      }),
      scenario,
      'Increase the tariff from 16:00 to 20:00 by $0.10 per kWh.'
    );
    expect(relativeOutcome.ok).toBe(true);

    // 2. Unspecified tier when prompt gives price $0.34 accepts Gemini's valid tier ("peak" vs "shoulder")
    const unspecifiedTierOutcome = parseAndValidateModelCopilotJson(
      JSON.stringify({
        status: 'proposal',
        summary: 'Set tariff $0.34/kWh',
        explanation: 'Sets slots 16..19 to $0.34.',
        operations: [
          {
            type: 'update_tariff_range',
            startSlot: 16,
            endSlot: 20,
            pricePerKwh: 0.34,
            tier: 'peak',
          },
        ],
      }),
      scenario,
      'Set the tariff from 16:00 to 20:00 to $0.34 per kWh.'
    );
    expect(unspecifiedTierOutcome.ok).toBe(true);

    // 3. Plural "slots 16 to 20" on 30-min, 06:00-start machine
    const shiftedHalfHour = cloneScenario(scenario);
    shiftedHalfHour.machine.slotMinutes = 30;
    shiftedHalfHour.machine.startHourOfDay = 6;
    const pluralSlots = parseScenarioPatchDeterministic(
      'Set tariff from slots 16 to 20 to $0.55 per kWh.',
      shiftedHalfHour
    );
    expect(pluralSlots.ok).toBe(true);
    expect(pluralSlots.proposal?.operations[0]).toMatchObject({
      type: 'update_tariff_range',
      startSlot: 16,
      endSlot: 20,
      pricePerKwh: 0.55,
    });

    // 4. Add job with "earliest 00:00" and "slot 0" works cleanly
    const midnightAdd = parseScenarioPatchDeterministic(
      'Add a 2-slot job using 40 kWh/slot, earliest 00:00, due by 08:00.',
      scenario
    );
    expect(midnightAdd.ok).toBe(true);
    expect(midnightAdd.proposal?.operations[0]).toMatchObject({
      type: 'add_job',
      job: { earliestStart: 0, dueTime: 8, duration: 2 },
    });

    // 5. Post-midnight wrap on 05:00-start 24h machine ("due by 01:00" -> slot 20)
    const overnight = cloneScenario(scenario);
    overnight.machine.startHourOfDay = 5;
    overnight.machine.horizonSlots = 24;
    const postMidnightAdd = parseScenarioPatchDeterministic(
      'Add a 2-slot job using 30 kWh/slot, earliest 22:00, due by 01:00.',
      overnight
    );
    expect(postMidnightAdd.ok).toBe(true);
    expect(postMidnightAdd.proposal?.operations[0]).toMatchObject({
      type: 'add_job',
      job: { earliestStart: 17, dueTime: 20 },
    });

    // 6. add_job rejects pinned fixedStartSlot outside [earliestStart, dueTime)
    const badPinnedAdd = parseAndValidateModelCopilotJson(
      JSON.stringify({
        status: 'proposal',
        summary: 'Add invalid pinned job',
        explanation: 'Pinned start outside window.',
        operations: [
          {
            type: 'add_job',
            job: {
              id: 'JOB-BAD',
              name: 'Out of Bounds Pin',
              duration: 3,
              energyPerSlot: 40,
              earliestStart: 4,
              dueTime: 10,
              locked: true,
              started: false,
              fixedStartSlot: 9,
            },
          },
        ],
      }),
      scenario,
      'Add a 3-slot pinned job starting at slot 9.'
    );
    expect(badPinnedAdd.ok).toBe(false);
    if (!badPinnedAdd.ok) {
      expect(badPinnedAdd.error).toMatch(/fixed start slot/i);
    }
  });
});
