import type { ScenarioData, TariffSlot, TariffTier } from '@/types/energyshift';

interface TariffBand {
  startSlot: number;
  endSlot: number; // exclusive
  pricePerKwh: number;
  periodLabel: string;
  tier: TariffTier;
}

function buildTariffSlots(horizonSlots: number, bands: TariffBand[]): TariffSlot[] {
  const slots: TariffSlot[] = new Array<TariffSlot>(horizonSlots);

  for (const band of bands) {
    for (let slot = band.startSlot; slot < band.endSlot && slot < horizonSlots; slot += 1) {
      slots[slot] = {
        slot,
        pricePerKwh: band.pricePerKwh,
        periodLabel: band.periodLabel,
        tier: band.tier,
      };
    }
  }

  for (let slot = 0; slot < horizonSlots; slot += 1) {
    if (!slots[slot]) {
      slots[slot] = {
        slot,
        pricePerKwh: 0.12,
        periodLabel: 'Standard Rate',
        tier: 'custom',
      };
    }
  }

  return slots;
}

const STANDARD_PRESS_TARIFFS: TariffSlot[] = buildTariffSlots(24, [
  { startSlot: 0, endSlot: 7, pricePerKwh: 0.08, periodLabel: 'Off-Peak Night', tier: 'off-peak' },
  { startSlot: 7, endSlot: 11, pricePerKwh: 0.15, periodLabel: 'Morning Mid-Peak', tier: 'mid-peak' },
  { startSlot: 11, endSlot: 16, pricePerKwh: 0.18, periodLabel: 'Midday Shoulder', tier: 'shoulder' },
  { startSlot: 16, endSlot: 20, pricePerKwh: 0.34, periodLabel: 'Super-Peak Demand', tier: 'peak' },
  { startSlot: 20, endSlot: 23, pricePerKwh: 0.10, periodLabel: 'Evening Off-Peak', tier: 'off-peak' },
  { startSlot: 23, endSlot: 24, pricePerKwh: 0.08, periodLabel: 'Off-Peak Night', tier: 'off-peak' },
]);

const FOUNDRY_TARIFFS: TariffSlot[] = buildTariffSlots(24, [
  { startSlot: 0, endSlot: 6, pricePerKwh: 0.07, periodLabel: 'Off-Peak Overnight', tier: 'off-peak' },
  { startSlot: 6, endSlot: 10, pricePerKwh: 0.16, periodLabel: 'Morning Ramp', tier: 'mid-peak' },
  { startSlot: 10, endSlot: 14, pricePerKwh: 0.21, periodLabel: 'Midday Shoulder', tier: 'shoulder' },
  { startSlot: 14, endSlot: 20, pricePerKwh: 0.38, periodLabel: 'On-Peak Demand', tier: 'peak' },
  { startSlot: 20, endSlot: 22, pricePerKwh: 0.17, periodLabel: 'Evening Shoulder', tier: 'shoulder' },
  { startSlot: 22, endSlot: 24, pricePerKwh: 0.09, periodLabel: 'Late Off-Peak', tier: 'off-peak' },
]);

const SAMPLE_UPDATED_AT = '2026-01-15T08:00:00.000Z';

export const SAMPLE_SCENARIOS: ScenarioData[] = [
  {
    id: 'sample-press-shift',
    name: 'Sample: Bottleneck Press Line A (24h TOU)',
    description:
      'Sample 24-hour TOU scenario for Bottleneck Press Line A demonstrating a locked started run, midday PM downtime, peak avoidance, and displacement tradeoffs.',
    isSampleData: true,
    machine: {
      machineId: 'PRESS-LINE-A',
      machineName: 'Hydraulic Stamping Press Line A',
      horizonSlots: 24,
      slotMinutes: 60,
      startHourOfDay: 0,
      currencySymbol: '$',
      workingWindows: [
        {
          id: 'ww-day',
          label: 'Plant Operating Hours (05:00–23:00)',
          startSlot: 5,
          endSlot: 23,
        },
      ],
      downtimeWindows: [
        {
          id: 'dt-pm',
          reason: 'Planned Midday Tooling Check & PM',
          startSlot: 12,
          endSlot: 13,
        },
      ],
    },
    tariffs: STANDARD_PRESS_TARIFFS,
    jobs: [
      {
        id: 'JOB-101',
        name: 'Batch A Stamping (Started)',
        duration: 2,
        energyPerSlot: 45,
        earliestStart: 5,
        dueTime: 9,
        locked: true,
        started: true,
        fixedStartSlot: 5,
        notes: 'Currently running on press; pinned to 05:00–07:00.',
      },
      {
        id: 'JOB-102',
        name: 'Urgent Bracket Trim',
        duration: 2,
        energyPerSlot: 30,
        earliestStart: 7,
        dueTime: 10,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Morning customer commit due 10:00.',
      },
      {
        id: 'JOB-103',
        name: 'High-Draw Heat Treat',
        duration: 3,
        energyPerSlot: 80,
        earliestStart: 9,
        dueTime: 23,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Highest energy intensity (80 kWh/hr); prime candidate for evening off-peak shift.',
      },
      {
        id: 'JOB-104',
        name: 'Housing Drill Run',
        duration: 2,
        energyPerSlot: 25,
        earliestStart: 9,
        dueTime: 12,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Must finish prior to 12:00 tooling PM.',
      },
      {
        id: 'JOB-105',
        name: 'Valve Milling Lot',
        duration: 3,
        energyPerSlot: 35,
        earliestStart: 10,
        dueTime: 20,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Lower power draw; can absorb unavoidable peak window so heavier lots shift out.',
      },
      {
        id: 'JOB-106',
        name: 'Anodize Prep Batch',
        duration: 2,
        energyPerSlot: 40,
        earliestStart: 11,
        dueTime: 19,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Needs 2 contiguous slots after PM with 19:00 handoff deadline.',
      },
      {
        id: 'JOB-107',
        name: 'Laser Etch Finish',
        duration: 2,
        energyPerSlot: 50,
        earliestStart: 13,
        dueTime: 23,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Material ready after 13:00; swaps earlier to free evening off-peak for JOB-103.',
      },
    ],
    updatedAt: SAMPLE_UPDATED_AT,
  },
  {
    id: 'sample-foundry-locked',
    name: 'Sample: Induction Furnace Shift (2 Locked Jobs)',
    description:
      'Sample 24-hour continuous foundry schedule with two locked melts (06:00–08:00 and 11:00–13:00), slag-skim downtime (14:00–15:00), and five flexible batches.',
    isSampleData: true,
    machine: {
      machineId: 'FURNACE-B2',
      machineName: 'Induction Melt Furnace B2',
      horizonSlots: 24,
      slotMinutes: 60,
      startHourOfDay: 0,
      currencySymbol: '$',
      workingWindows: [
        {
          id: 'ww-24h',
          label: 'Continuous 24h Foundry Shift (00:00–24:00)',
          startSlot: 0,
          endSlot: 24,
        },
      ],
      downtimeWindows: [
        {
          id: 'dt-slag',
          reason: 'Slag Skim & Refractory Check',
          startSlot: 14,
          endSlot: 15,
        },
      ],
    },
    tariffs: FOUNDRY_TARIFFS,
    jobs: [
      {
        id: 'JOB-201',
        name: 'Charge #1 Iron Melt (Started)',
        duration: 2,
        energyPerSlot: 70,
        earliestStart: 6,
        dueTime: 8,
        locked: true,
        started: true,
        fixedStartSlot: 6,
        notes: 'In-progress melt locked to 06:00–08:00.',
      },
      {
        id: 'JOB-202',
        name: 'Alloy Hold & Pour (Locked)',
        duration: 2,
        energyPerSlot: 55,
        earliestStart: 11,
        dueTime: 13,
        locked: true,
        started: false,
        fixedStartSlot: 11,
        notes: 'Crane pour window locked to 11:00–13:00.',
      },
      {
        id: 'JOB-203',
        name: 'Ductile Annealing Run',
        duration: 3,
        energyPerSlot: 40,
        earliestStart: 0,
        dueTime: 11,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Yields overnight window to heavier steel melt and runs 08:00–11:00.',
      },
      {
        id: 'JOB-204',
        name: 'Billet Reheat Lot',
        duration: 3,
        energyPerSlot: 45,
        earliestStart: 3,
        dueTime: 14,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Must complete before 14:00 refractory check.',
      },
      {
        id: 'JOB-205',
        name: 'Sintering Core Cycle',
        duration: 2,
        energyPerSlot: 35,
        earliestStart: 8,
        dueTime: 19,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Lowest-draw batch; absorbs peak slot when morning capacity is needed.',
      },
      {
        id: 'JOB-206',
        name: 'High-Power Steel Melt',
        duration: 3,
        energyPerSlot: 95,
        earliestStart: 0,
        dueTime: 24,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: '95 kWh/hr heavy melt; pulls forward into overnight off-peak 00:00–03:00.',
      },
      {
        id: 'JOB-207',
        name: 'Quench & Temper Batch',
        duration: 3,
        energyPerSlot: 60,
        earliestStart: 15,
        dueTime: 24,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Available after 15:00; delays past peak to 21:00–24:00.',
      },
    ],
    updatedAt: SAMPLE_UPDATED_AT,
  },
  {
    id: 'sample-infeasible-conflict',
    name: 'Sample: Overbooked Maintenance Conflict (Infeasible Demo)',
    description:
      'Sample infeasible scenario caused by a 4-hour planned maintenance outage (10:00–14:00) colliding with tight afternoon deadlines. Relax JOB-304 dueTime to 23 or remove the 10:00–14:00 downtime to resolve.',
    isSampleData: true,
    machine: {
      machineId: 'CNC-MILL-C1',
      machineName: '5-Axis Gantry Mill C1',
      horizonSlots: 24,
      slotMinutes: 60,
      startHourOfDay: 0,
      currencySymbol: '$',
      workingWindows: [
        {
          id: 'ww-extended',
          label: 'Extended Plant Shift (06:00–23:00)',
          startSlot: 6,
          endSlot: 23,
        },
      ],
      downtimeWindows: [
        {
          id: 'dt-overhaul',
          reason: 'Emergency Spindle Rebuild (4h Planned Downtime)',
          startSlot: 10,
          endSlot: 14,
        },
      ],
    },
    tariffs: STANDARD_PRESS_TARIFFS,
    jobs: [
      {
        id: 'JOB-301',
        name: 'CNC Roughing Lot A (Started)',
        duration: 2,
        energyPerSlot: 40,
        earliestStart: 6,
        dueTime: 9,
        locked: true,
        started: true,
        fixedStartSlot: 6,
        notes: 'Started at shift open; leaves only 08:00–10:00 before downtime.',
      },
      {
        id: 'JOB-302',
        name: 'Precision Bore Batch',
        duration: 2,
        energyPerSlot: 50,
        earliestStart: 8,
        dueTime: 15,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Fits cleanly into 08:00–10:00 ahead of spindle rebuild.',
      },
      {
        id: 'JOB-303',
        name: 'Gear Hobbing Run',
        duration: 3,
        energyPerSlot: 65,
        earliestStart: 9,
        dueTime: 17,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Requires 3 contiguous hours; cannot fit before 10:00 and contends for 14:00–17:00.',
      },
      {
        id: 'JOB-304',
        name: 'Thermal Stress Relief',
        duration: 3,
        energyPerSlot: 75,
        earliestStart: 9,
        dueTime: 18,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Tight 18:00 due time conflicts with JOB-303 inside 14:00–18:00 (try setting dueTime to 23).',
      },
      {
        id: 'JOB-305',
        name: 'Final Surface Grind',
        duration: 3,
        energyPerSlot: 45,
        earliestStart: 14,
        dueTime: 22,
        locked: false,
        started: false,
        fixedStartSlot: null,
        notes: 'Needs 3 afternoon/evening hours before 22:00.',
      },
    ],
    updatedAt: SAMPLE_UPDATED_AT,
  },
];

export function cloneScenario(scenario: ScenarioData): ScenarioData {
  return {
    id: scenario.id,
    name: scenario.name,
    description: scenario.description,
    isSampleData: scenario.isSampleData,
    machine: {
      machineId: scenario.machine.machineId,
      machineName: scenario.machine.machineName,
      horizonSlots: scenario.machine.horizonSlots,
      slotMinutes: scenario.machine.slotMinutes,
      startHourOfDay: scenario.machine.startHourOfDay,
      currencySymbol: scenario.machine.currencySymbol,
      workingWindows: scenario.machine.workingWindows.map((window) => ({
        id: window.id,
        label: window.label,
        startSlot: window.startSlot,
        endSlot: window.endSlot,
      })),
      downtimeWindows: scenario.machine.downtimeWindows.map((window) => ({
        id: window.id,
        reason: window.reason,
        startSlot: window.startSlot,
        endSlot: window.endSlot,
      })),
    },
    tariffs: scenario.tariffs.map((tariff) => ({
      slot: tariff.slot,
      pricePerKwh: tariff.pricePerKwh,
      periodLabel: tariff.periodLabel,
      tier: tariff.tier,
    })),
    jobs: scenario.jobs.map((job) => ({
      id: job.id,
      name: job.name,
      duration: job.duration,
      energyPerSlot: job.energyPerSlot,
      earliestStart: job.earliestStart,
      dueTime: job.dueTime,
      locked: job.locked,
      started: job.started,
      fixedStartSlot: job.fixedStartSlot,
      ...(job.notes !== undefined ? { notes: job.notes } : {}),
    })),
    updatedAt: scenario.updatedAt,
  };
}

export function getDefaultScenario(): ScenarioData {
  return cloneScenario(SAMPLE_SCENARIOS[0]);
}
