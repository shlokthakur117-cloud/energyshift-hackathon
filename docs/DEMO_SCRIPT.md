# EnergyShift judge demo

**Target duration:** 2–3 minutes
**Live app:** [energyshift-hackathon.vercel.app](https://energyshift-hackathon.vercel.app)
**Starting point:** Load the built-in **Sample: Bottleneck Press Line A** scenario.

## Before the demo

- Open the live app and wait until the sample schedule and metrics finish loading.
- Keep the sample-data badge visible.
- If Gemini is unavailable, use the deterministic fallback and state that the feature reports its source. The optimizer and manual workflow do not depend on Gemini.

## Walkthrough

### 0:00–0:25 — Problem and user

> “A production supervisor has flexible jobs to run on one bottleneck machine. Electricity prices vary by hour, but jobs still have deadlines, operating windows, maintenance downtime, and work already in progress. EnergyShift compares a tariff-unaware baseline with a lower-cost schedule that respects those constraints.”

Point to the sample-data label and the baseline/proposed schedule comparison. Explain that the example values are illustrative, not measured plant savings.

### 0:25–1:05 — Show the working optimizer

1. Point out the baseline and proposed costs, schedule timeline, and optimality status.
2. Identify the started, pinned job and the downtime window.
3. Explain: “The optimizer minimizes energy use multiplied by the tariff for each occupied slot. It reports **Proven Optimal** only when its bounded search completes; otherwise it labels the result as a heuristic.”

A recorded Preview smoke test showed the default sample at **$140.60 baseline** and **$122.20 proposed**. These are sample-data results and can change if inputs or code change.

### 1:05–1:45 — Show an AI what-if proposal

Enter:

```text
Set the tariff from 16:00 to 20:00 to $0.50 per kWh.
```

Click **Propose Changes**. Show the proposed tariff edit and simulation, then explain the boundaries: slots 16–19 change, while slot 20 remains unchanged. In the recorded Preview run, the simulated schedule cost changed from **$122.20 to $145.40** because the request raises the tariff. Use this to show that the app recalculates honestly; it does not promise every what-if will lower cost.

Click **Discard Proposal** to demonstrate that a proposal is not applied automatically. If desired, repeat and choose **Apply Proposed Changes** to show the state change.

### 1:45–2:20 — Show infeasibility handling

1. Use the Guided Demo Path to open **Sample: Overbooked Maintenance Conflict (Infeasible Demo)**.
2. Point to the named conflict and affected jobs.
3. Show that the app does not present savings for an infeasible schedule and disables acceptance.

### 2:20–2:40 — Close with limits and value

> “EnergyShift is a decision-support MVP. It currently handles one machine and manually entered or CSV tariffs. A supervisor reviews every proposal and schedule. A real pilot should start by validating it with plant data and an approved tariff source; machine commands remain outside this MVP.”

## Questions judges may ask

**How are AI and scheduling divided?**
Gemini can propose validated input changes or draft a job. The deterministic optimizer computes the schedule from validated inputs.

**What if Gemini is unavailable?**
The app uses deterministic fallback parsing for supported requests and labels the source. Core manual scheduling and optimization continue without Gemini.

**Are these real savings?**
No. Built-in scenarios and tariffs are samples. The displayed amounts demonstrate the calculation only.

**Can it run a factory machine?**
It provides schedules for human review and has no PLC/MES connection or machine-control output.

**Why not use a spreadsheet?**
The app recomputes a constrained schedule when inputs change, checks feasibility, shows why jobs moved, distinguishes a proven optimum from a heuristic, and prevents acceptance of infeasible output. A spreadsheet could reproduce some calculations, but this workflow combines them in one interactive tool.
