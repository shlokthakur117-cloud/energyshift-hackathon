# EnergyShift

**EnergyShift** is an industrial decision-support application that schedules flexible jobs on one bottleneck machine around time-of-use electricity prices. It seeks a lower-cost feasible schedule while respecting job deadlines, working hours, planned downtime, and jobs that are already started or locked.

- **Live application:** [energyshift-hackathon.vercel.app](https://energyshift-hackathon.vercel.app)
- **Current documented release:** GitHub `main`, commit `ecca7c9`
- **Status:** Hackathon MVP; manual decision support, not an industrial control system.

> **Sample-data notice:** The built-in jobs, tariffs, and displayed savings are illustrative sample data. Results are not measured utility-bill savings and are not a guarantee of savings at a real facility.

## Why this fits the challenge

| Challenge need | EnergyShift response |
| --- | --- |
| Industrial cost and productivity opportunity | Helps a supervisor examine whether flexible machine jobs can move to lower-priced time slots. |
| Functional software, not a static mockup | Users can edit jobs and tariffs, run the optimizer, compare schedules, import/export CSV, and explore what-if proposals. |
| Intelligent decisions | A deterministic constrained optimizer computes the schedule. Optional Gemini features translate natural language into reviewed input changes or draft jobs. |
| Practical and responsible use | Constraints and infeasibility are shown; people review and accept schedules. The app does not issue commands to machines. |

## Try the application

1. Open the [live application](https://energyshift-hackathon.vercel.app).
2. Start with **Sample: Bottleneck Press Line A** and compare the EDD baseline with the proposed schedule.
3. Edit a tariff or job and observe the schedule and metrics recalculate.
4. Use **Scenario Copilot** to propose a what-if input change, inspect its simulation, then apply or discard it.
5. Open the infeasible sample to see which constraints prevent a schedule.

For the timed walkthrough and expected observations, see [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).

## What it does

- Compares a deterministic Earliest Due Date (EDD) baseline with an energy-cost-aware feasible schedule.
- Models one machine, time slots, hourly or slot-based tariffs, operating windows, planned downtime, job deadlines, and fixed/started jobs.
- Uses a Branch-and-Bound optimizer with feasibility pruning and tariff cost bounds.
- Labels a result **Proven Optimal** only when exhaustive search completes within the configured limits (500,000 search nodes and 2,500 ms by default). If a feasible schedule has been found but the optimization search reaches a limit, it reports a **Heuristic Recommendation**. If the search reaches a limit before finding a feasible schedule, it reports that the search budget was exhausted and does not claim infeasibility.
- Explains job moves and reports infeasibility diagnostics rather than presenting an infeasible result as a schedule.
- Provides CSV job/tariff import and schedule export, responsive editors, keyboard-operable dialogs, and a timeline with non-color indicators.
- Offers optional Gemini-backed natural-language scenario proposals and job drafts with validated, deterministic fallback behavior.

## How scheduling works

For each job and each occupied slot, the optimizer multiplies the job's energy use in kWh per slot by that slot's tariff per kWh, then sums the results across the schedule.

The schedule must also satisfy the configured constraints: a job occupies one contiguous block, machine jobs cannot overlap, work must fit within operating windows and outside downtime, job deadlines must be respected, and locked or started jobs remain at their fixed slots.

The baseline uses EDD ordering and earliest-feasible placement; it does not optimize against tariff price. The optimizer searches feasible assignments for a lower energy cost. More implementation details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## AI role and human control

Gemini is optional. When configured, it can interpret a supervisor's what-if request as a proposed set of input edits or turn a job description into a draft. The API validates the proposal, then the deterministic scheduler calculates the schedule shown in the simulation. The user reviews the result and chooses whether to apply or discard a proposal. Job drafts also require review before adding.

If the key is absent or Gemini is unavailable, deterministic parsers handle supported requests where possible and the interface identifies the fallback source. See [AI and API flow](docs/ARCHITECTURE.md#ai-and-api-flow).

## Run locally

### Requirements

- Node.js 20 or newer
- npm

### Install and start

```bash
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Optional Gemini setup

The core optimizer and manual workflow need no API key or database. To enable Gemini-backed features:

1. Copy `.env.example` to `.env.local`.
2. Set `GEMINI_API_KEY` in `.env.local`.
3. Restart the development server.

Keep the key server-side. Do not name it `NEXT_PUBLIC_GEMINI_API_KEY`, add a real key to Git, or include its value in screenshots or documentation. On Vercel, configure the variable in the project's environment settings for the environments you use. A new deployment is required for changed environment variables to take effect.

## Verification commands

```bash
npm test
npm run typecheck
npm run build
```

The test suite covers scheduler behavior, API parsing and validation, CSV and persistence logic, integration flows, and server-rendered UI/accessibility behavior. See [docs/VERIFICATION.md](docs/VERIFICATION.md) for the latest recorded results and the distinction between Preview and Production checks.

## Deployment

This repository is connected to Vercel. In the normal Git flow, pushes to a feature branch produce a Preview deployment; merging to `main` triggers a Production build. Check the Vercel deployment status and smoke-test the deployed URL after a release.

For a first-time local link, use `vercel login` and `vercel link`. A linked project can use `vercel` for a Preview deployment. Use `vercel --prod` only when an operator intends to publish the current source directly to Production.

The current Production environment has `GEMINI_API_KEY` configured (checked 2026-12-08); its secret value is intentionally not documented.

## Data, privacy, and security boundaries

- Active scenarios and accepted-schedule history are stored in the current browser's `localStorage`; there is no application database, sign-in, or cross-device sync.
- The Gemini endpoints receive only the fields needed for scheduling context. Free-text job notes are omitted from the compact Copilot context. Requests are size- and field-bounded and model output is validated.
- The Gemini key is read on the server and is never required for the deterministic scheduling workflow.
- The API uses a best-effort in-memory limit of 25 requests per minute per warm server isolate. It is not a durable, global quota; use platform controls or a shared store if strict multi-instance enforcement is required.
- Schedules are recommendations. A human must review and accept them. The app has no PLC, MES, ERP, or live utility-price integration.

## Known limitations

1. The MVP handles one bottleneck machine; multi-machine routing, changeover times, and precedence between jobs are out of scope.
2. Jobs are non-preemptive contiguous blocks on discrete slots; the application does not split jobs across breaks or downtime.
3. Tariffs and jobs are entered manually or imported from CSV. No live pricing feed or tariff forecast is connected.
4. Persistence is local to one browser. Clearing browser storage removes saved drafts and history unless they were exported.
5. Exact optimization is bounded by node and time budgets. Larger or harder instances may receive a labeled heuristic recommendation.
6. Gemini availability can vary. Deterministic fallbacks support the core workflow, but natural-language coverage is narrower when Gemini is unavailable.

## Troubleshooting

- **Gemini response falls back:** Confirm `GEMINI_API_KEY` exists in the environment used by this deployment, then redeploy after changing it. The UI can use a deterministic fallback when Gemini is unavailable.
- **A Copilot request is rejected:** Use a supported tariff or job edit and times within the machine horizon. Multi-machine routing, job splitting, and precedence requests are outside this MVP.
- **No schedule is available:** Read the infeasibility diagnostics. Widen a tight job window, adjust a deadline, or review downtime and fixed jobs. A reported search-budget limit means the solver did not finish proving the result.
- **Saved data is missing on another device:** The app stores drafts and acceptance history in browser `localStorage`; it does not sync them between browsers or devices. Export important schedules.

## Documentation map

- [Demo script](docs/DEMO_SCRIPT.md) — short judge walkthrough with expected observations.
- [Architecture](docs/ARCHITECTURE.md) — modules, optimization model, AI boundary, and API behavior.
- [Verification record](docs/VERIFICATION.md) — test/build results and deployment smoke-check evidence.
