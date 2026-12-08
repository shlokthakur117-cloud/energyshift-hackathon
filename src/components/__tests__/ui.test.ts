import type React from 'react';
import { describe, expect, it, vi } from 'vitest';
import * as dataModule from '@/lib/data';
import { schedulerApi } from '@/lib/scheduler';
import type { DataModuleContract } from '@/lib/contracts';
import type {
  AcceptedScheduleRecord,
  OptimizationResult,
  ScenarioData,
} from '@/types/energyshift';
import type { AcceptExportBarProps } from '../AcceptExportBar';
import type { CsvModalProps } from '../CsvModal';
import type { DraftJobModalProps } from '../DraftJobModal';
import type { EnergyShiftWorkspaceProps } from '../EnergyShiftWorkspace';
import type { ExplanationPanelProps } from '../ExplanationPanel';
import type { GuidedDemoBarProps } from '../GuidedDemoBar';
import type { InfeasibilityPanelProps } from '../InfeasibilityPanel';
import type { JobsEditorProps } from '../JobsEditor';
import type { MethodologyDrawerProps } from '../MethodologyDrawer';
import type { MetricsCardsProps } from '../MetricsCards';
import type {
  CopilotAppliedSummary,
  ScenarioCopilotProps,
} from '../ScenarioCopilot';
import type { ScheduleTimelineProps } from '../ScheduleTimeline';
import type { TariffAndMachineEditorProps } from '../TariffAndMachineEditor';
import { parseCopilotResponse } from '../uiHelpers';
import { getCjsReact, loadComponent } from './tsxLoader';

const { createElement, renderToStaticMarkup } = getCjsReact();

const MetricsCards = loadComponent<MetricsCardsProps>(
  '../MetricsCards.tsx',
  'MetricsCards'
);
const ScheduleTimeline = loadComponent<ScheduleTimelineProps>(
  '../ScheduleTimeline.tsx',
  'ScheduleTimeline'
);
const ScenarioCopilot = loadComponent<ScenarioCopilotProps>(
  '../ScenarioCopilot.tsx',
  'ScenarioCopilot'
);
const AcceptExportBar = loadComponent<AcceptExportBarProps>(
  '../AcceptExportBar.tsx',
  'AcceptExportBar'
);
const MethodologyDrawer = loadComponent<MethodologyDrawerProps>(
  '../MethodologyDrawer.tsx',
  'MethodologyDrawer'
);
const ExplanationPanel = loadComponent<ExplanationPanelProps>(
  '../ExplanationPanel.tsx',
  'ExplanationPanel'
);
const InfeasibilityPanel = loadComponent<InfeasibilityPanelProps>(
  '../InfeasibilityPanel.tsx',
  'InfeasibilityPanel'
);
const GuidedDemoBar = loadComponent<GuidedDemoBarProps>(
  '../GuidedDemoBar.tsx',
  'GuidedDemoBar'
);
const JobsEditor = loadComponent<JobsEditorProps>(
  '../JobsEditor.tsx',
  'JobsEditor'
);
const TariffAndMachineEditor = loadComponent<TariffAndMachineEditorProps>(
  '../TariffAndMachineEditor.tsx',
  'TariffAndMachineEditor'
);
const CsvModal = loadComponent<CsvModalProps>('../CsvModal.tsx', 'CsvModal');
const DraftJobModal = loadComponent<DraftJobModalProps>(
  '../DraftJobModal.tsx',
  'DraftJobModal'
);
const EnergyShiftWorkspace = loadComponent<EnergyShiftWorkspaceProps>(
  '../EnergyShiftWorkspace.tsx',
  'EnergyShiftWorkspace'
);

const testDataContract: DataModuleContract = {
  SAMPLE_SCENARIOS: dataModule.SAMPLE_SCENARIOS,
  getDefaultScenario: dataModule.getDefaultScenario,
  cloneScenario: dataModule.cloneScenario,
  computeInputFingerprint: dataModule.computeInputFingerprint,
  loadPersistedScenario: dataModule.loadPersistedScenario,
  savePersistedScenario: dataModule.savePersistedScenario,
  clearPersistedScenario: dataModule.clearPersistedScenario,
  loadAcceptedHistory: dataModule.loadAcceptedHistory,
  saveAcceptedRecord: dataModule.saveAcceptedRecord,
  clearAcceptedHistory: dataModule.clearAcceptedHistory,
  parseJobsCsv: dataModule.parseJobsCsv,
  parseTariffsCsv: dataModule.parseTariffsCsv,
  exportJobsCsvTemplate: dataModule.exportJobsCsvTemplate,
  exportTariffsCsvTemplate: dataModule.exportTariffsCsvTemplate,
  exportScheduleCsv: dataModule.exportScheduleCsv,
  exportScheduleJson: dataModule.exportScheduleJson,
};

function renderEl<P extends object>(
  component: React.ComponentType<P>,
  props: P
): string {
  return renderToStaticMarkup(createElement(component, props));
}

function getScenarioById(id: string): ScenarioData {
  const found = dataModule.SAMPLE_SCENARIOS.find((s) => s.id === id);
  if (!found) {
    throw new Error(`Expected sample scenario ${id} to exist`);
  }
  return dataModule.cloneScenario(found);
}

describe('Phase 2 UI & Accessibility Rendering', () => {
  describe('MetricsCards', () => {
    it('renders Proven Optimal metrics, Sample Estimate badge, and all 6 KPI cards', () => {
      const scenario = getScenarioById('sample-press-shift');
      const result = schedulerApi.optimizeSchedule(scenario);
      const totalEnergy = scenario.jobs.reduce(
        (sum, j) => sum + j.duration * j.energyPerSlot,
        0
      );

      const html = renderEl(MetricsCards, {
        result,
        currencySymbol: '$',
        isSampleData: true,
        totalConfiguredJobs: scenario.jobs.length,
        totalConfiguredEnergyKwh: totalEnergy,
      });

      expect(result.optimalityStatus).toBe('proven_optimal');
      expect(html).toContain('Proven Optimal');
      expect(html).toContain('Baseline Cost');
      expect(html).toContain('Proposed Cost');
      expect(html).toContain('Estimated Savings');
      expect(html).toContain('Sample Estimate');
      expect(html).toContain('Peak Energy Avoided');
      expect(html).toContain('Total Energy Use');
      expect(html).toContain('On-Time Jobs');
    });

    it('renders Heuristic Recommendation honestly and never as Proven Optimal', () => {
      const scenario = getScenarioById('sample-press-shift');
      const baseResult = schedulerApi.optimizeSchedule(scenario);
      const heuristicResult: OptimizationResult = {
        ...baseResult,
        optimalityStatus: 'heuristic_recommendation',
        searchStats: {
          ...baseResult.searchStats,
          exhaustive: false,
        },
      };

      const html = renderEl(MetricsCards, {
        result: heuristicResult,
        currencySymbol: '$',
        isSampleData: false,
        totalConfiguredJobs: scenario.jobs.length,
        totalConfiguredEnergyKwh: 500,
      });

      expect(html).toContain('Heuristic Recommendation (Not Proven Optimal)');
      expect(html).toContain('lower-cost valid schedules may exist');
      expect(html).not.toContain('>Proven Optimal<');
    });

    it('never displays savings or peak kWh reductions on infeasible schedules', () => {
      const infeasibleScenario = getScenarioById('sample-infeasible-conflict');
      const rawInfeasible = schedulerApi.optimizeSchedule(infeasibleScenario);

      const guardedResult: OptimizationResult = {
        ...rawInfeasible,
        feasible: false,
        optimalityStatus: 'infeasible',
        proposed: null,
        savings: {
          costDelta: 123.45,
          costSavingsPct: 42.5,
          peakEnergyAvoidedKwh: 88,
          jobsMoved: 2,
          jobsLockedOrStarted: 1,
        },
      };

      const html = renderEl(MetricsCards, {
        result: guardedResult,
        currencySymbol: '$',
        isSampleData: true,
        totalConfiguredJobs: infeasibleScenario.jobs.length,
        totalConfiguredEnergyKwh: 420,
      });

      expect(html).toContain('Infeasible — No Valid Schedule');
      expect(html).toContain('Infeasible');
      expect(html).toContain('No savings — schedule infeasible');
      expect(html).not.toContain('$123.45');
      expect(html).not.toContain('42.5%');
      expect(html).not.toContain('88 kWh');
    });
  });

  describe('ScheduleTimeline', () => {
    it('renders non-color tier abbreviations, DOWN/CLSD markers, Baseline vs Proposed, and Locked/Started cues', () => {
      const scenario = getScenarioById('sample-press-shift');
      scenario.tariffs[0] = {
        ...scenario.tariffs[0],
        tier: 'custom',
        periodLabel: 'Custom Night Rate',
      };
      scenario.jobs[1] = {
        ...scenario.jobs[1],
        locked: true,
        started: false,
        fixedStartSlot: 7,
      };
      const result = schedulerApi.optimizeSchedule(scenario);

      const html = renderEl(ScheduleTimeline, {
        scenario,
        result,
        scheduler: schedulerApi,
        selectedJobId: 'JOB-101',
        onSelectJob: vi.fn(),
      });

      expect(html).toContain('OFF');
      expect(html).toContain('MID');
      expect(html).toContain('SHD');
      expect(html).toContain('PEAK');
      expect(html).toContain('CUST');
      expect(html).toContain('Off-Peak');
      expect(html).toContain('Mid-Peak');
      expect(html).toContain('Shoulder');
      expect(html).toContain('Peak');
      expect(html).toContain('Custom');

      expect(html).toContain('DOWN');
      expect(html).toContain('Planned Midday Tooling Check');
      expect(html).toContain('CLSD');
      expect(html).toContain('OPEN');

      expect(html).toContain('Baseline (EDD)');
      expect(html).toContain('Proposed Optimal');
      expect(html).toContain('Locked');
      expect(html).toContain('Started');
      expect(html).toContain('aria-pressed="true"');
      expect(html).toContain('aria-label="Baseline EDD placement:');
      expect(html).toContain('aria-label="Proposed placement:');
    });
  });

  describe('ScenarioCopilot', () => {
    it('renders single-machine scope limits, sample prompts, and unaccepted applied deterministic fallback summary', () => {
      const scenario = getScenarioById('sample-press-shift');
      const beforeResult = schedulerApi.optimizeSchedule(scenario);
      const afterScenario = dataModule.cloneScenario(scenario);
      afterScenario.tariffs = afterScenario.tariffs.map((t) =>
        t.slot >= 16 && t.slot < 20 ? { ...t, pricePerKwh: 0.5 } : t
      );
      const afterResult = schedulerApi.optimizeSchedule(afterScenario);

      const appliedSummary: CopilotAppliedSummary = {
        summary: 'Raise tariff to $0.50/kWh from 16:00 to 20:00',
        source: 'deterministic-fallback',
        changePreviews: ['Tariff slots 16–19 set to $0.50/kWh'],
        before: beforeResult,
        after: afterResult,
        isSampleData: true,
      };

      const html = renderEl(ScenarioCopilot, {
        scenario,
        scheduler: schedulerApi,
        promptValue: 'Set the tariff from 16:00 to 20:00 to $0.50 per kWh.',
        onPromptChange: vi.fn(),
        onApplyProposedScenario: vi.fn(() => afterResult),
        appliedSummary,
        onDismissAppliedSummary: vi.fn(),
      });

      expect(html).toContain('Single-Machine Scope &amp; Model Guardrails');
      expect(html).toContain('multi-machine routing');
      expect(html).toContain('continuous and non-preemptive');
      expect(html).toContain('MES/PLC connections');

      expect(html).toContain('Set the tariff from 16:00 to 20:00 to $0.50 per kWh.');
      expect(html).toContain('Change JOB-103&#x27;s due time to 23:00.');

      expect(html).toContain('Applied &amp; Recalculated · Not Yet Accepted');
      expect(html).toContain('Deterministic Fallback');
      expect(html).toContain('Sample Data Estimate');
      expect(html).toContain('Dismiss');
    });
  });

  describe('AcceptExportBar', () => {
    it('renders pending manual accept/export state, Sample Data badge, and no-live-MES disclaimer', () => {
      const scenario = getScenarioById('sample-press-shift');
      const result = schedulerApi.optimizeSchedule(scenario);

      const html = renderEl(AcceptExportBar, {
        scenario,
        result,
        data: testDataContract,
        activeAcceptedRecord: null,
        acceptedHistory: [],
        isModifiedSinceAcceptance: false,
        hasUnsavedChanges: false,
        hasAppliedCopilotChanges: true,
        lastCalculatedMeta: {
          timestamp: '10:00:00',
          elapsedMs: 1.25,
          recalculatedFlash: false,
        },
        onRecalculate: vi.fn(),
        onSaveLocally: vi.fn(),
        onAcceptSchedule: vi.fn(),
        onClearHistory: vi.fn(),
      });

      expect(html).toContain('Working Scenario — Pending Manual Acceptance');
      expect(html).toContain('SAMPLE DATA');
      expect(html).toContain('Applied Copilot Edits (Unaccepted)');
      expect(html).toContain('Accept Schedule');
      expect(html).toContain('Export CSV');
      expect(html).toContain('Export JSON');
      expect(html).toContain('does not auto-dispatch to any live MES, SCADA, or PLC');
    });

    it('renders Accepted, Modified Since Acceptance drift, and blocks acceptance on infeasible schedules', () => {
      const scenario = getScenarioById('sample-press-shift');
      const result = schedulerApi.optimizeSchedule(scenario);
      const record: AcceptedScheduleRecord = {
        acceptanceId: 'acc-test-1',
        acceptedAt: '2026-12-08T10:00:00.000Z',
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        isSampleData: true,
        optimalityStatus: result.optimalityStatus,
        baselineCost: result.baseline?.metrics.totalCost ?? 0,
        acceptedCost: result.proposed?.metrics.totalCost ?? 0,
        costSavings: result.savings?.costDelta ?? 0,
        costSavingsPct: result.savings?.costSavingsPct ?? 0,
        totalEnergyKwh: result.proposed?.metrics.totalEnergyKwh ?? 0,
        onTimeJobs: result.proposed?.metrics.onTimeJobs ?? 0,
        totalJobs: result.proposed?.metrics.totalJobs ?? 0,
        placements: result.proposed?.placements ?? [],
        summaryBullets: [],
        inputFingerprint: 'old-fp',
      };

      const acceptedHtml = renderEl(AcceptExportBar, {
        scenario,
        result,
        data: testDataContract,
        activeAcceptedRecord: record,
        acceptedHistory: [record],
        isModifiedSinceAcceptance: false,
        hasUnsavedChanges: false,
        lastCalculatedMeta: null,
        onRecalculate: vi.fn(),
        onSaveLocally: vi.fn(),
        onAcceptSchedule: vi.fn(),
        onClearHistory: vi.fn(),
      });
      expect(acceptedHtml).toContain('Accepted Schedule (');

      const driftHtml = renderEl(AcceptExportBar, {
        scenario,
        result,
        data: testDataContract,
        activeAcceptedRecord: record,
        acceptedHistory: [record],
        isModifiedSinceAcceptance: true,
        hasUnsavedChanges: true,
        lastCalculatedMeta: null,
        onRecalculate: vi.fn(),
        onSaveLocally: vi.fn(),
        onAcceptSchedule: vi.fn(),
        onClearHistory: vi.fn(),
      });

      expect(driftHtml).toContain('Modified Since Acceptance — Re-Acceptance Required');
      expect(driftHtml).toContain('Re-Accept Schedule');

      const infeasibleScenario = getScenarioById('sample-infeasible-conflict');
      const infeasibleResult = schedulerApi.optimizeSchedule(infeasibleScenario);
      const blockedHtml = renderEl(AcceptExportBar, {
        scenario: infeasibleScenario,
        result: infeasibleResult,
        data: testDataContract,
        activeAcceptedRecord: null,
        acceptedHistory: [],
        isModifiedSinceAcceptance: false,
        hasUnsavedChanges: false,
        lastCalculatedMeta: null,
        onRecalculate: vi.fn(),
        onSaveLocally: vi.fn(),
        onAcceptSchedule: vi.fn(),
        onClearHistory: vi.fn(),
      });

      expect(blockedHtml).toContain('Infeasible — Resolve Conflicts Before Accepting');
      expect(blockedHtml).toContain('disabled=""');
    });
  });

  describe('Modals, Editors, Panels, and Workspace SSR', () => {
    it('renders MethodologyDrawer, CsvModal, and DraftJobModal with accessible dialog attributes', () => {
      const scenario = getScenarioById('sample-press-shift');
      expect(
        renderEl(MethodologyDrawer, { isOpen: false, onClose: vi.fn() })
      ).toBe('');

      const drawerHtml = renderEl(MethodologyDrawer, {
        isOpen: true,
        onClose: vi.fn(),
      });
      expect(drawerHtml).toContain('role="dialog"');
      expect(drawerHtml).toContain('aria-describedby="methodology-desc"');
      expect(drawerHtml).toContain('Scope &amp; Unsupported Constraint Boundaries');

      const csvHtml = renderEl(CsvModal, {
        isOpen: true,
        onClose: vi.fn(),
        scenario,
        data: testDataContract,
        onApplyJobs: vi.fn(),
        onApplyTariffs: vi.fn(),
      });
      expect(csvHtml).toContain('role="dialog"');
      expect(csvHtml).toContain('role="tabpanel"');
      expect(csvHtml).toContain('aria-describedby="csv-modal-desc"');

      const draftHtml = renderEl(DraftJobModal, {
        isOpen: true,
        onClose: vi.fn(),
        scenario,
        scheduler: schedulerApi,
        onConfirmAddJob: vi.fn(),
      });
      expect(draftHtml).toContain('role="dialog"');
      expect(draftHtml).toContain('aria-describedby="draft-job-modal-desc"');
    });

    it('renders ExplanationPanel, InfeasibilityPanel, GuidedDemoBar, JobsEditor, and TariffAndMachineEditor cleanly', () => {
      const defaultScenario = getScenarioById('sample-press-shift');
      const defaultResult = schedulerApi.optimizeSchedule(defaultScenario);
      expect(defaultResult.explanations).not.toBeNull();
      if (defaultResult.explanations) {
        const expHtml = renderEl(ExplanationPanel, {
          explanations: defaultResult.explanations,
          machine: defaultScenario.machine,
          scheduler: schedulerApi,
          optimalityStatus: defaultResult.optimalityStatus,
          selectedJobId: null,
          onSelectJob: vi.fn(),
        });
        expect(expHtml).toContain('aria-pressed="true"');
        expect(expHtml).toContain('Executive Summary');
      }

      const infScenario = getScenarioById('sample-infeasible-conflict');
      const infResult = schedulerApi.optimizeSchedule(infScenario);
      expect(infResult.infeasibility).not.toBeNull();
      if (infResult.infeasibility) {
        const infHtml = renderEl(InfeasibilityPanel, {
          infeasibility: infResult.infeasibility,
          validationIssues: infResult.validationIssues,
          machine: infScenario.machine,
          scheduler: schedulerApi,
          onSelectJob: vi.fn(),
        });
        expect(infHtml).toContain('Infeasibility Diagnostics');
        expect(infHtml).toContain('Suggested fix:');
      }

      const demoHtml = renderEl(GuidedDemoBar, {
        currentScenarioId: 'sample-press-shift',
        onSelectDefaultScenario: vi.fn(),
        onFocusCopilot: vi.fn(),
        onSelectInfeasibleScenario: vi.fn(),
      });
      expect(demoHtml).toContain('Guided Demo Path');
      expect(demoHtml).toContain('aria-current="step"');

      const jobsHtml = renderEl(JobsEditor, {
        jobs: defaultScenario.jobs,
        machine: defaultScenario.machine,
        result: defaultResult,
        scheduler: schedulerApi,
        selectedJobId: null,
        onSelectJob: vi.fn(),
        onUpdateJobs: vi.fn(),
      });
      expect(jobsHtml).toContain('Production Jobs Queue');
      expect(jobsHtml).toContain('aria-label="Lock job JOB-101"');

      const tariffHtml = renderEl(TariffAndMachineEditor, {
        machine: defaultScenario.machine,
        tariffs: defaultScenario.tariffs,
        scheduler: schedulerApi,
        onUpdateMachine: vi.fn(),
        onUpdateTariffs: vi.fn(),
      });
      expect(tariffHtml).toContain('role="tabpanel"');
      expect(tariffHtml).toContain('aria-controls="hourly-tariff-grid"');
    });

    it('renders full EnergyShiftWorkspace cleanly via SSR', () => {
      const html = renderEl(EnergyShiftWorkspace, {
        scheduler: schedulerApi,
        data: testDataContract,
      });
      expect(html).toContain('EnergyShift');
      expect(html).toContain('SAMPLE DATA');
      expect(html).toContain('Working Draft (Pending Acceptance)');
      expect(html).toContain('5. Manual Accept &amp; Export');
    });

    it('enforces valid ARIA grid semantics on ScheduleTimeline and preserves 1-slot jobId visibility', () => {
      const base = getScenarioById('sample-press-shift');
      base.jobs = [
        {
          id: 'JOB-ONE',
          name: 'Single Slot Job',
          duration: 1,
          energyPerSlot: 50,
          earliestStart: 0,
          dueTime: 24,
          locked: false,
          started: false,
          fixedStartSlot: null,
        },
      ];
      const result = schedulerApi.optimizeSchedule(base);
      const html = renderEl(ScheduleTimeline, {
        scenario: base,
        result,
        scheduler: schedulerApi,
        selectedJobId: null,
        onSelectJob: vi.fn(),
      });

      expect(html).toContain('role="grid"');
      expect(html).toContain('role="row"');
      expect(html).toContain('role="rowheader"');
      expect(html).toContain('role="gridcell"');
      expect(html).not.toContain('role="cell"');
      expect(html).toContain('JOB-ONE');
    });

    it('rejects malformed proposal sub-arrays in parseCopilotResponse and advertises 2 MB CSV upload limit', () => {
      const malformedProposal = parseCopilotResponse({
        ok: true,
        source: 'gemini',
        proposal: {
          summary: 'Edit',
          explanation: 'Details',
          operations: [{ bad: true }],
          changePreviews: [123],
          warnings: [],
        },
      });
      expect(malformedProposal?.proposal).toBeUndefined();

      const scenario = getScenarioById('sample-press-shift');
      const csvHtml = renderEl(CsvModal, {
        isOpen: true,
        onClose: vi.fn(),
        scenario,
        data: testDataContract,
        onApplyJobs: vi.fn(),
        onApplyTariffs: vi.fn(),
      });
      expect(csvHtml).toContain('max 2 MB upload');
    });
  });
});
