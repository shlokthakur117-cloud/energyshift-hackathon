# EnergyShift

**EnergyShift** is a deterministic decision-support web application that helps a production supervisor schedule flexible manufacturing jobs on a single bottleneck machine to reduce electricity tariff cost while strictly honoring delivery deadlines, operating windows, planned downtime, and locked/started jobs.

> **Sample Data & Savings Notice:** Built-in scenarios, electricity tariffs, and calculated savings shown on first launch are clearly labeled as **Sample Data** for demonstration. Demo savings do not prove or guarantee real-world utility bill reductions.

---

## Core Capabilities

- **Instant Sample Launch:** Loads with realistic 24-hour Time-of-Use (TOU) sample scenarios (`Sample: Bottleneck Press Line A`, `Sample: Induction Furnace Shift`, and an `Infeasible Maintenance Conflict` demo).
- **Baseline vs. Optimized Timeline:** Compares an Earliest Due Date (EDD) / tariff-unaware baseline dispatch against a lower-cost feasible schedule alongside hourly tariff bands, plant operating windows, and planned maintenance downtime.
- **Deterministic Exact Optimization:** Uses a single-machine **Branch-and-Bound** solver (with MRV ordering, capacity bounds, and admissible lower bounds) that minimizes exact slot-by-slot energy cost.
  - Reports **`Proven Optimal`** only when exhaustive search completes within both the node budget (`500,000` nodes by default) and wall-clock budget (`2,500 ms` by default).
  - Reports **`Heuristic Recommendation`** (never "Optimal") if a large custom instance reaches either the node or time budget.
  - Never reports an infeasible schedule as optimized; runs conflict isolation (capacity, downtime, locked collisions, and Minimal Unsatisfiable Subset detection) to name blocking constraints and affected jobs.
- **Guided Demo Path & Safe AI Scenario Copilot:** Includes a judge walkthrough bar (`Load Default -> What-If Copilot -> Infeasible Diagnostics`) plus a preview-first **Scenario Copilot** (`/api/copilot`) that translates plain-language edits into validated input patches with before/after solver comparisons and honest fallback behavior without ever letting AI compute or accept schedules.
- **Locked & Started Jobs:** Pin already-running (`started`) or supervisor-locked (`locked`) jobs at their assigned slots during recalculation.
- **Deterministic Explanations:** Every move explanation (`Peak Avoidance`, `Cost Reduction`, `Displacement Tradeoff`, `Locked / Started Fixed`, `Unchanged Optimal`) is computed directly from baseline vs. proposed slot placements and costs.
- **Editing, CSV Import/Export, Accessibility & Local Persistence:** Edit jobs (responsive card view on mobile, inline table on desktop), hourly or range tariffs, working windows, and downtime; navigate an accessible WAI-ARIA `grid` timeline with non-color-only tier/pin/track encodings and keyboard focus-trapped dialogs; import/export Jobs and Tariffs via RFC-4180 CSV; save drafts and acceptance audit history in `localStorage` with edit-drift detection that prevents stale `Accepted` metadata on modified or infeasible exports.
- **Optional Server-Side Gemini Endpoints with Fallback & Rate Limiting:** `/api/copilot` and `/api/draft-job` use `@google/genai` (`gemini-4-hydrogen` with `thinking_level: "low"`, plus at most one bounded transient retry on `gemini-3.5-flash-lite` via `retries: { strategy: 'none' }`) when `GEMINI_API_KEY` is configured on the server, paired with minimized prompt context (no internal operator notes), bounded payloads, 12s per-attempt timeouts, secret redaction, strict model JSON rejection on malformed output, best-effort per-isolate rate limiting, and automatic deterministic fallbacks on outage/timeout.

---

## Architecture Overview

```text
src/
├── types/energyshift.ts       # Shared domain models (MachineConfig, TariffSlot, JobInput, OptimizationResult, etc.)
├── lib/
│   ├── contracts.ts           # Module contracts decoupling scheduler, data/persistence, and UI
│   ├── copilot.ts             # Safe AI Scenario Copilot validator, patch applier & fallback
│   ├── draftParser.ts         # Deterministic fallback parser + schema sanitizer for /api/draft-job
│   ├── geminiServer.ts        # Shared server-only @google/genai client & safe error/body bounds
│   ├── rateLimit.ts           # In-memory per-IP sliding window rate limiter
│   ├── scheduler/             # Pure deterministic scheduling engine
│   │   ├── validator.ts       # Input validation, availability mask, slot time formatting
│   │   ├── solverCore.ts      # Multi-word Int32Array bitmask & MRV feasibility solver
│   │   ├── baseline.ts        # EDD baseline dispatch + earliest-feasible fallback
│   │   ├── optimizer.ts       # Exact Branch-and-Bound + MUS infeasibility analyzer
│   │   └── explainer.ts       # Mathematical move-by-move & net-system explanations
│   └── data/                  # Sample presets, CSV import/export, localStorage persistence
│       ├── sampleScenarios.ts # 3 sample scenarios (2 feasible, 1 infeasible demo)
│       ├── csv.ts             # RFC-4180 parser & CSV/JSON schedule exporters
│       └── persistence.ts     # SSR-safe localStorage state & input fingerprint hashing
├── components/                # Responsive operations UI + SSR accessibility tests (timeline, editors, copilot, guided demo)
└── app/
    ├── page.tsx               # App Router entry
    ├── EnergyShiftApp.tsx     # Client module wiring
    ├── api/copilot/route.ts   # Server-side Scenario Copilot endpoint (Gemini + deterministic fallback)
    └── api/draft-job/route.ts # Optional server-side Gemini 4 Hydrogen draft endpoint
```

---

## Local Setup & Run Instructions

### Prerequisites
- **Node.js** 20+ (verified with Node `v26.13.0`) and **npm**

### Install & Run
```bash
npm install
npm run dev
```
Open [http://localhost:3000](http://localhost:3000).

### Environment Variables (Optional)
No backend database or API key is required for the core workflow. If you want Gemini-assisted natural-language scenario proposals and job drafting:

1. Copy `.env.example` to `.env.local`:
   ```bash
   cp .env.example .env.local
   ```
2. Set `GEMINI_API_KEY=...` in `.env.local` (server-side only; never use `NEXT_PUBLIC_`).

Without `GEMINI_API_KEY`, or when Gemini returns a transient `503 high demand` capacity error or timeout, `/api/copilot` and `/api/draft-job` automatically fall back to deterministic local parsers and display their source honestly in the UI. Note that adding or updating environment variables in Vercel Production requires creating a new Production deployment before the live site uses them.

### Quick Demo Flow (Local or Vercel)
1. **Default Sample (`Sample: Bottleneck Press Line A`):** Inspect `Proven Optimal` status, Baseline vs. Proposed cost, Peak Energy Avoided, On-Time Jobs, and pinned `JOB-101`.
2. **What-If Scenario Copilot:** Choose an example request (e.g., `Set the tariff from 16:00 to 20:00 to $0.50 per kWh.`), click **Propose Changes**, review the proposed edits and solver simulation preview, then click **Apply Proposed Changes** (or **Discard Proposal**).
3. **Infeasible Diagnostics Demo:** Switch via the **Guided Demo Path** to `Sample: Overbooked Maintenance Conflict (Infeasible Demo)` to confirm blocking constraints and affected jobs are named cleanly without misleading savings, then click **Return to Default Scenario**.

### Verification Commands
```bash
npm run typecheck   # TypeScript strict check
npm test            # Vitest suite (scheduler, data/CSV/persistence, copilot & API safety, SSR UI/a11y)
npm run build       # Production Next.js build
```

---

## Deployment (Vercel)

`vercel.json` is preconfigured for Next.js.

```bash
# 1. Authenticate and link project (first time)
vercel login
vercel link

# 2. Optional: configure server-side Gemini API key for draft intake
vercel env add GEMINI_API_KEY preview

# 3. Create a preview deployment
vercel deploy
```

> Do not deploy to production (`vercel --prod`) without explicit operator approval.

---

## Known MVP Limitations

1. **Single Bottleneck Machine Only:** Multi-machine routing, parallel lines, and sequence-dependent changeover times are out of scope for the MVP.
2. **Discrete Uniform Time Slots:** Jobs occupy contiguous integer slots (default 1 hour per slot); sub-slot preemption or splitting across downtime is disallowed by design.
3. **Manual / CSV Inputs Only:** Does not connect to live utility pricing APIs, perform tariff forecasting, or send automated PLC/MES machine commands.
4. **Local Browser Persistence:** Scenarios and accepted schedule logs are stored in `localStorage` on the user's browser; clearing browser data removes saved drafts unless exported as CSV/JSON.
5. **Combinatorial Search Limit:** Exact Branch-and-Bound proves optimality quickly for typical single-shift job counts (e.g., 5–15 jobs). Very large custom datasets exceeding `500,000` search nodes or the `2,500 ms` time budget return a clearly labeled `Heuristic Recommendation` instead of `Proven Optimal`.
6. **In-Memory API Rate Limiting:** `/api/copilot` and `/api/draft-job` apply a best-effort in-memory per-IP limit (25 req/min per warm server isolate). Because serverless instances do not share process memory across cold starts or concurrent workers, durable global quotas require external storage (e.g., Redis) or platform WAF rules.
