# EnergyShift architecture

This document describes the current implementation in the repository. EnergyShift is a single-machine scheduling decision-support MVP. It does not control industrial equipment.

## System overview

```mermaid
flowchart LR
  Operator[Supervisor in browser] --> UI[Next.js and React workspace]
  UI --> Draft[Editable scenario draft]
  UI --> Scheduler[Deterministic scheduler]
  Scheduler --> Baseline[EDD baseline]
  Scheduler --> Optimizer[Branch-and-Bound optimizer]
  Optimizer --> Explain[Metrics and move explanations]
  Explain --> UI
  Draft <--> Storage[Browser localStorage]
  UI --> CopilotAPI[POST /api/copilot]
  UI --> DraftAPI[POST /api/draft-job]
  CopilotAPI --> Guard[Bounded request validation and rate limit]
  DraftAPI --> Guard
  Guard --> Gemini{GEMINI_API_KEY configured?}
  Gemini -->|yes| Model[Gemini structured response]
  Gemini -->|no or transient failure| Fallback[Deterministic parser]
  Model --> Validate[Schema and domain validation]
  Fallback --> Validate
  Validate --> Proposal[Proposal or draft returned to UI]
  Proposal --> UI
  UI --> Review[Human reviews, applies, discards, or accepts]
  UI --> Export[CSV or JSON export]
```

AI translates user intent into candidate input changes. It does not place jobs, calculate the final schedule, or accept a schedule. The deterministic scheduler performs those decisions after the candidate change is simulated.

## Main modules

| Module | Responsibility |
| --- | --- |
| `src/app/page.tsx`, `src/app/EnergyShiftApp.tsx` | Next.js entry and application wiring. |
| `src/components/` | Workspace, editors, timeline, scenario Copilot, demo controls, exports, and accessible dialogs. |
| `src/lib/scheduler/validator.ts` | Validates scheduling inputs and builds slot availability from working windows and downtime. |
| `src/lib/scheduler/baseline.ts` | Builds the tariff-unaware EDD baseline, with earliest-feasible placement when needed. |
| `src/lib/scheduler/optimizer.ts`, `solverCore.ts` | Feasibility search, tariff-cost optimization, limits, and infeasibility diagnostics. |
| `src/lib/scheduler/explainer.ts` | Produces explanations from actual baseline and proposed placements. |
| `src/lib/copilot.ts`, `src/lib/draftParser.ts` | Deterministic parsing, patch validation, draft validation, and fallback behavior. |
| `src/lib/geminiServer.ts` | Server-only Gemini client, bounded calls, response handling, and safe error formatting. |
| `src/lib/data/` | Sample scenarios, CSV parsing/export, and browser persistence. |
| `src/app/api/copilot/route.ts` | Scenario Copilot request validation and optional Gemini interaction. |
| `src/app/api/draft-job/route.ts` | Job-draft request validation and optional Gemini interaction. |

## Scheduling model

### Decision and cost

Each job is assigned a start slot and occupies a contiguous block of slots. Its energy use is specified in kWh per slot, and each slot has a tariff per kWh. Total schedule cost is the sum, across every job and every occupied slot, of (job energy per slot × that slot's tariff). The optimizer minimizes this total.

Slots are discrete; a job occupies the half-open range ([s_j, s_j+d_j)). For example, an edit from 16:00 to 20:00 changes slots 16, 17, 18, and 19; slot 20 is not included.

### Constraints represented

- Single machine: two jobs cannot occupy the same slot.
- Release/deadline bounds: jobs cannot start before their earliest start and must complete by their due-time boundary.
- Availability: work must fit within machine working windows and avoid downtime.
- Contiguous, non-preemptive operation: a job must fit into one uninterrupted block.
- Fixed jobs: locked and started jobs keep their fixed start slot.
- Input validity: horizon, tariff coverage, job values, and ranges are validated before scheduling.

### Baseline and optimization

The baseline dispatch sorts jobs by Earliest Due Date (EDD) and places them at the earliest feasible time. When greedy EDD cannot place all jobs, an earliest-feasible feasibility search may construct a valid baseline.

The optimizer uses Branch-and-Bound with constraint-based feasibility pruning, minimum-remaining-values (MRV) ordering, and admissible tariff-cost lower bounds. It retains a feasible incumbent and reports **Proven Optimal** only when the search exhausts the relevant space within both the 500,000-node and 2,500 ms default limits. If a feasible incumbent exists but the optimization search reaches a limit, the result is a **Heuristic Recommendation**. If the search reaches a limit before finding any feasible assignment, the result identifies search-budget exhaustion and does not claim that the scenario is infeasible. When an exhaustive feasibility search proves there is no assignment, the UI reports infeasibility diagnostics and does not present savings as valid.

The objective is tariff cost for the supplied inputs. The current model does not include production priorities beyond encoded release/deadline/fixed-job constraints, startup costs, demand charges, carbon intensity, labor, or setup/changeover costs.

## AI and API flow

### Scenario Copilot — `POST /api/copilot`

The browser sends a natural-language prompt and the current scenario snapshot. The API caps the JSON body at 48 KB, the prompt at 1,000 characters, the horizon at 168 slots, the scenario at 100 jobs and 32 working/downtime windows each, and requests at 25 per minute per warm server isolate. It then either:

1. Uses Gemini to return a structured proposal, validates that proposal against both its schema and the user request, and returns it; or
2. Uses the deterministic parser when no key is configured or a supported transient failure occurs.

The compact context sent to Gemini omits free-text job notes and non-scheduling labels. The deterministic scheduler computes the simulation shown to the user. The user chooses whether to apply or discard the proposal, so a model response does not directly change the schedule.

### Job draft — `POST /api/draft-job`

The browser sends a job description and optional time-horizon parameters. The API caps the JSON body at 16 KB and the prompt at 1,000 characters, accepts horizons from 1 to 168 slots and slot lengths from 1 to 1,440 minutes, validates generated fields and scheduling constraints, and returns a draft for user review. If Gemini is not configured or a transport failure occurs, a deterministic parser is used. The endpoint does not schedule or approve the job.

### Gemini service behavior

- The key is read from the server-only `GEMINI_API_KEY` environment variable.
- The primary model is `gemini-4-hydrogen` with low thinking. After a transient error, at most one retry may use `gemini-3.5-flash-lite` with minimal thinking.
- Each model attempt has a 12-second timeout; the retry uses a short backoff.
- Model output must be valid structured data and pass domain validation. Malformed or out-of-range output is rejected; it is not silently clamped into a valid schedule.
- Request and response sizes are bounded and sensitive text is redacted from safe errors.
- Rate limiting is in-memory and best-effort per server isolate, not global across all Vercel instances.

## Data handling and trust boundaries

- The active scenario and accepted-schedule history live in browser `localStorage`. History is capped at 25 records. The project has no application database or user-authentication layer.
- User input is validated in the browser/domain logic and again at the API boundary where requests are sent to the server.
- When Gemini is used, the request leaves the application server for Google's Gemini service. The compact Copilot context excludes free-text job notes. Do not enter confidential plant data unless the organization has approved that use.
- The user has final control: proposals are previewed; schedules are accepted manually; the application has no direct connection to PLC/MES/ERP systems or machine controls.

## Source references

- Scheduler: `src/lib/scheduler/`
- Copilot/draft validation: `src/lib/copilot.ts`, `src/lib/draftParser.ts`
- Gemini integration: `src/lib/geminiServer.ts`
- API handlers: `src/app/api/copilot/route.ts`, `src/app/api/draft-job/route.ts`
- Persistence and CSV: `src/lib/data/`
