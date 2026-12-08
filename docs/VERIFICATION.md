# Verification record

This page records checks reported for the EnergyShift hardening release and the deployment status checked after it was merged. It is an evidence log, not a claim that every check was rerun for a later documentation-only edit.

## Release identity

- **Feature source commit:** `0643fd8a93bc822103cfac4111d0606dc50bd69c`
- **GitHub merge commit on `main`:** `ecca7c941492edd843d0d382b7c8695e2e95f33c`
- **Production URL:** [https://energyshift-hackathon.vercel.app](https://energyshift-hackathon.vercel.app)
- **Production deployment:** `dpl_9nqshMoeWj185sYVjWzcu532eYJZ` — Vercel reported `READY`.
- **Snapshot date:** 2026-12-08

## Automated checks

Antigravity's completion report records the following results for the feature source commit before it was squash-merged to `main`:

| Check | Recorded result |
| --- | --- |
| `npm test` | 70 passed across 5 test files: data 13, integration 7, scheduler 27, UI 12, Copilot 11. |
| `npm run typecheck` | Passed with 0 TypeScript errors. |
| `npm run build` | Production Next.js build passed. |
| `git diff --check` | Passed with no whitespace errors. |

The documentation update does not change application code or test files. These automated checks have not been rerun specifically for the documentation update.

## Browser smoke checks

### Preview

Antigravity's report records a Chrome DevTools smoke test on the Preview deployment for the feature source commit:

- Default sample schedule and the **Sample Data** label rendered.
- Timeline exposed grid semantics and job labels.
- A tariff request for 16:00–20:00 updated slots 16–19 and preserved slot 20; proposal discard/reset restored the prior scenario.
- Infeasible scenario displayed diagnostics and disabled **Accept Schedule**.
- Desktop and 390px mobile layouts had no page-level horizontal overflow.
- The report recorded zero browser console errors during that smoke test.

The Preview smoke test is evidence for the feature build. It is not a full Production browser interaction test.

### Production

After merge, Vercel reported the Production deployment as **Ready**. The live Production homepage was fetched successfully and returned HTTP 200. A complete interactive smoke test was not repeated on Production in this verification session.

## Re-run locally

From the repository root, with Node.js 20+ and npm installed:

```bash
npm ci
npm test
npm run typecheck
npm run build
```

For deployed changes, also follow the steps in [the demo script](DEMO_SCRIPT.md) on the target URL and confirm that the status label, constraints, and proposal controls behave as described.

## Evidence and limits

- The test counts and Preview browser details above come from the Antigravity run report supplied in the project conversation; they were not independently rerun during this documentation update.
- Sample cost figures are illustrative outputs for the recorded sample scenario, not a measured production or customer result.
- Gemini availability may vary. A completed request can use either Gemini or the deterministic fallback; the UI reports which source produced the proposal.
