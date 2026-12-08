# Roadmap: EnergyShift Hardening & Architecture Review

## Milestones
- ✅ **v1.1 Multi-Agent Engineering, Security, UX & Accessibility Hardening** (branch `feat/architecture-ux-hardening` from `f65467e`)

## Phases

### Phase 1: Backend, Security & Performance (`backend-security-agent`)
**Goal:** Audit and harden `src/app/api/**` and `src/lib/**` for strict validation, off-by-one `[start, end)` tariff boundary integrity, prompt minimization, safe error/secret hygiene, solver worst-case CPU/memory bounds, code modularity, and regression tests.
**Acceptance Criteria:**
- Tariff `[startSlot, endSlot)` exclusive boundaries and off-by-one mismatch rejection verified via tests (no unrelated fallback on malformed JSON; clear explicit request checks).
- Request payload minimized before Gemini calls (no long operator notes or unnecessary fields leaked to external LLM), zero secrets/stack traces in logs or responses, zero `any` / unsafe casts.
- Branch-and-Bound solver worst-case node/time/allocation behavior assessed and bounded cleanly.
- All `src/app/api/**` and `src/lib/**` tests and `npm run typecheck` pass.

### Phase 2: Product UX, State Clarity & Accessibility (`ux-accessibility-agent`)
**Goal:** Improve operational clarity, non-color-only visual differentiation, Proposal -> Simulation -> Applied -> Accepted state distinctions, keyboard/screen-reader accessibility, mobile usability, and deterministic UI tests across `src/components/**` and `src/app/*.css|tsx`.
**Acceptance Criteria:**
- Baseline vs. Proposed placements, downtime, tariff tiers, and locked/started jobs distinguished via explicit text/icon/ARIA markers in addition to color.
- Copilot Proposal Preview, Deterministic Simulation Preview, Applied Scenario Recalculation, and Accepted Schedule states are visually distinct with clear Apply/Discard controls and realistic fallback/disclaimer text.
- Zero `any`/unsafe casts, responsive 390px + desktop layouts verified, keyboard focus & ARIA labels verified, and deterministic UI tests added cleanly without extra dependencies.

### Phase 3: Independent Read-Only Review & Bounded Verification Loop (`independent-reviewer-agent` + Lead + Ralph Wiggum)
**Goal:** Perform read-only cross-cutting review across product alignment, vulnerabilities, architecture, and accessibility; run bounded verify-and-fix Ralph Wiggum loop (max 3 iterations); update README/GSD status; push feature branch and verify Vercel Preview.
**Acceptance Criteria:**
- Independent review findings triaged and resolved or documented honestly.
- Full verification passes after final edit (`npm test`, `npm run typecheck`, `npm run build`, `git diff --check`).
- Pushed to reviewable feature branch `feat/architecture-ux-hardening` and verified live on Vercel Preview via Chrome DevTools (default schedule, tariff boundary, proposal discard, infeasible demo, 0 console errors) without modifying Production.
