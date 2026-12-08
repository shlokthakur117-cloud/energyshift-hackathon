import type {
  JobMoveExplanation,
  MoveCategory,
  OptimalityStatus,
  ScenarioData,
  ScheduledJobPlacement,
  SchedulePlan,
  TariffSlot,
} from '@/types/energyshift';
import { EPS, formatSlotRange, round4 } from './validator';

function describePeriodLabels(
  tariffs: TariffSlot[],
  startSlot: number,
  endSlot: number
): string {
  const labels: string[] = [];
  for (let t = startSlot; t < endSlot; t++) {
    const label = tariffs[t]?.periodLabel || tariffs[t]?.tier || 'Standard';
    if (labels.length === 0 || labels[labels.length - 1] !== label) {
      labels.push(label);
    }
  }
  return labels.join(' -> ');
}

function computePeakEnergyInWindow(
  energyPerSlot: number,
  tariffs: TariffSlot[],
  startSlot: number,
  endSlot: number
): number {
  let peakKwh = 0;
  for (let t = startSlot; t < endSlot; t++) {
    if (tariffs[t]?.tier === 'peak') {
      peakKwh += energyPerSlot;
    }
  }
  return round4(peakKwh);
}

/**
 * Generates deterministic, exact mathematical summary bullets and per-job move explanations
 * comparing `baseline` and `proposed`.
 */
export function buildDeterministicExplanations(
  scenario: ScenarioData,
  baseline: SchedulePlan | null,
  proposed: SchedulePlan,
  optimalityStatus: OptimalityStatus = 'proven_optimal'
): {
  summaryBullets: string[];
  jobMoves: JobMoveExplanation[];
} {
  const isProvenOptimal = optimalityStatus === 'proven_optimal';
  const { machine, tariffs } = scenario;
  const currency = machine.currencySymbol || '$';
  const baselineByJob = new Map<string, ScheduledJobPlacement>();

  if (baseline) {
    for (const placement of baseline.placements) {
      baselineByJob.set(placement.jobId, placement);
    }
  }

  const baselineCost = baseline ? baseline.metrics.totalCost : proposed.metrics.totalCost;
  const proposedCost = proposed.metrics.totalCost;
  const totalSavings = round4(baselineCost - proposedCost);
  const savingsPct =
    baselineCost > 0 ? round4((totalSavings / baselineCost) * 100) : 0;
  const peakEnergyAvoidedKwh = baseline
    ? round4(baseline.metrics.peakEnergyKwh - proposed.metrics.peakEnergyKwh)
    : 0;

  // Pre-compute cost deltas so displacement explanations can cite beneficiary jobs
  const deltaByJob = new Map<string, number>();
  for (const prop of proposed.placements) {
    const base = baselineByJob.get(prop.jobId);
    const delta = base ? round4(prop.totalCost - base.totalCost) : 0;
    deltaByJob.set(prop.jobId, delta);
  }

  const jobMoves: JobMoveExplanation[] = [];
  let jobsMoved = 0;
  let jobsUnchanged = 0;
  let jobsFixed = 0;

  for (const prop of proposed.placements) {
    const base = baselineByJob.get(prop.jobId) ?? null;
    const costDelta = base ? round4(prop.totalCost - base.totalCost) : 0;
    const slotShift = base ? prop.startSlot - base.startSlot : 0;
    const propRange = formatSlotRange(prop.startSlot, prop.endSlot, machine);
    const propLabels = describePeriodLabels(tariffs, prop.startSlot, prop.endSlot);

    const baseRange = base
      ? formatSlotRange(base.startSlot, base.endSlot, machine)
      : propRange;
    const baseLabels = base
      ? describePeriodLabels(tariffs, base.startSlot, base.endSlot)
      : propLabels;

    const basePeakKwh = base
      ? computePeakEnergyInWindow(base.energyPerSlot, tariffs, base.startSlot, base.endSlot)
      : 0;
    const propPeakKwh = computePeakEnergyInWindow(
      prop.energyPerSlot,
      tariffs,
      prop.startSlot,
      prop.endSlot
    );

    let category: MoveCategory;
    let headline: string;
    let detail: string;

    if (prop.locked || prop.started) {
      category = 'fixed_locked_or_started';
      jobsFixed++;
      const statusWord = prop.started ? 'already started' : 'locked';
      headline = `${prop.started ? 'Started' : 'Locked'} at ${propRange}`;
      detail = `Job "${prop.jobName}" is ${statusWord} and remains pinned at ${propRange} (${propLabels}) at ${currency}${prop.totalCost.toFixed(2)}.`;
    } else if (!base || prop.startSlot === base.startSlot) {
      category = 'unchanged_optimal';
      jobsUnchanged++;
      headline = isProvenOptimal
        ? `Held at ${propRange} (already optimal)`
        : `Held at ${propRange} (unchanged within budget)`;
      detail = isProvenOptimal
        ? `Job "${prop.jobName}" stays in its baseline window ${propRange} (${propLabels}) at ${currency}${prop.totalCost.toFixed(2)}; no cheaper feasible placement improves total cost.`
        : `Job "${prop.jobName}" stays in its baseline window ${propRange} (${propLabels}) at ${currency}${prop.totalCost.toFixed(2)}; search node budget was reached before proving global optimality.`;
    } else {
      jobsMoved++;
      if (costDelta >= -EPS) {
        category = 'displacement_tradeoff';
        // Identify any job that moved into or overlapped the vacated baseline slots at lower cost
        const beneficiaries = proposed.placements.filter((other) => {
          if (other.jobId === prop.jobId) {
            return false;
          }
          const otherDelta = deltaByJob.get(other.jobId) ?? 0;
          const overlapsVacated =
            other.startSlot < base.endSlot && base.startSlot < other.endSlot;
          return overlapsVacated && otherDelta < -EPS;
        });

        const beneficiaryText =
          beneficiaries.length > 0
            ? ` for ${beneficiaries.map((b) => `"${b.jobName}"`).join(', ')}`
            : ' for higher-impact jobs';
        const deltaPrefix = costDelta > 0 ? `+${currency}${costDelta.toFixed(2)}` : `${currency}0.00`;

        headline = `Displaced to ${propRange} (${deltaPrefix}) for net system gain`;
        detail = `Moved "${prop.jobName}" from ${baseRange} (${baseLabels}, ${currency}${base.totalCost.toFixed(2)}) to ${propRange} (${propLabels}, ${currency}${prop.totalCost.toFixed(2)}) to free lower-cost capacity${beneficiaryText}, enabling net system savings of ${currency}${totalSavings.toFixed(2)} (${savingsPct.toFixed(2)}%).`;
      } else if (propPeakKwh < basePeakKwh - EPS) {
        category = 'peak_avoidance';
        const savedAbs = Math.abs(costDelta);
        headline = `Shifted out of peak to ${propRange} (saves ${currency}${savedAbs.toFixed(2)})`;
        detail = `Moved "${prop.jobName}" from ${baseRange} (${baseLabels}, ${basePeakKwh.toFixed(2)} kWh peak) to ${propRange} (${propLabels}, ${propPeakKwh.toFixed(2)} kWh peak), reducing cost from ${currency}${base.totalCost.toFixed(2)} to ${currency}${prop.totalCost.toFixed(2)} (-${currency}${savedAbs.toFixed(2)}).`;
      } else {
        category = 'cost_reduction';
        const savedAbs = Math.abs(costDelta);
        headline = `Moved to cheaper window ${propRange} (saves ${currency}${savedAbs.toFixed(2)})`;
        detail = `Shifted "${prop.jobName}" from ${baseRange} (${baseLabels}) to ${propRange} (${propLabels}), lowering cost from ${currency}${base.totalCost.toFixed(2)} to ${currency}${prop.totalCost.toFixed(2)} (-${currency}${savedAbs.toFixed(2)}).`;
      }
    }

    jobMoves.push({
      jobId: prop.jobId,
      jobName: prop.jobName,
      category,
      baselineStartSlot: base ? base.startSlot : null,
      baselineEndSlot: base ? base.endSlot : null,
      baselineCost: base ? base.totalCost : null,
      proposedStartSlot: prop.startSlot,
      proposedEndSlot: prop.endSlot,
      proposedCost: prop.totalCost,
      costDelta,
      slotShift,
      headline,
      detail,
    });
  }

  const summaryBullets: string[] = [];

  if (baseline && totalSavings > EPS) {
    summaryBullets.push(
      `Total electricity cost drops from ${currency}${baselineCost.toFixed(2)} to ${currency}${proposedCost.toFixed(2)}, saving ${currency}${totalSavings.toFixed(2)} (${savingsPct.toFixed(2)}%).`
    );
  } else if (baseline) {
    summaryBullets.push(
      isProvenOptimal
        ? `Baseline schedule is already cost-optimal at ${currency}${proposedCost.toFixed(2)} (0.00% change).`
        : `Heuristic recommendation matches the baseline schedule at ${currency}${proposedCost.toFixed(2)} (0.00% change; search budget reached before proving global optimality).`
    );
  } else {
    summaryBullets.push(
      `Proposed schedule achieves a feasible dispatch cost of ${currency}${proposedCost.toFixed(2)}.`
    );
  }

  if (baseline && peakEnergyAvoidedKwh > EPS) {
    summaryBullets.push(
      `Peak-tariff consumption drops by ${peakEnergyAvoidedKwh.toFixed(2)} kWh (from ${baseline.metrics.peakEnergyKwh.toFixed(2)} kWh to ${proposed.metrics.peakEnergyKwh.toFixed(2)} kWh).`
    );
  } else if (proposed.metrics.peakEnergyKwh <= EPS) {
    summaryBullets.push(
      'Zero energy is scheduled during peak tariff slots (0.00 kWh peak consumption).'
    );
  } else if (baseline) {
    const deltaPeak = round4(
      proposed.metrics.peakEnergyKwh - baseline.metrics.peakEnergyKwh
    );
    const signStr = deltaPeak > 0 ? `+${deltaPeak.toFixed(2)}` : `${deltaPeak.toFixed(2)}`;
    summaryBullets.push(
      `Peak-tariff consumption is ${proposed.metrics.peakEnergyKwh.toFixed(2)} kWh (${signStr} kWh vs baseline).`
    );
  } else {
    summaryBullets.push(
      `Peak-tariff consumption is ${proposed.metrics.peakEnergyKwh.toFixed(2)} kWh.`
    );
  }

  summaryBullets.push(
    `${jobsMoved} flexible job(s) rescheduled, ${jobsUnchanged} flexible job(s) held unchanged, and ${jobsFixed} job(s) pinned as locked or started.`
  );

  summaryBullets.push(
    `Total energy demand remains invariant at ${proposed.metrics.totalEnergyKwh.toFixed(2)} kWh across ${proposed.metrics.onTimeJobs}/${proposed.metrics.totalJobs} on-time jobs.`
  );

  return {
    summaryBullets,
    jobMoves,
  };
}
