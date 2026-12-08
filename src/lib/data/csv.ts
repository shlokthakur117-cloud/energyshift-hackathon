import type {
  AcceptedScheduleRecord,
  CsvParseResult,
  JobInput,
  OptimizationResult,
  ScenarioData,
  TariffSlot,
  TariffTier,
} from '@/types/energyshift';
import { computeInputFingerprint } from './persistence';

const VALID_TIER_BY_KEY: Readonly<Record<string, TariffTier>> = {
  'off-peak': 'off-peak',
  'mid-peak': 'mid-peak',
  shoulder: 'shoulder',
  peak: 'peak',
  custom: 'custom',
};

const REQUIRED_TARIFF_FIELDS: readonly TariffCanonicalField[] = [
  'slot',
  'pricePerKwh',
];

interface ParsedCsvRow {
  lineNumber: number;
  cells: string[];
  hadQuotedFirstCell: boolean;
}

interface ParsedCsvDocument {
  rows: ParsedCsvRow[];
  errors: string[];
}

function parseCsvDocument(csvText: string): ParsedCsvDocument {
  const errors: string[] = [];
  const rows: ParsedCsvRow[] = [];

  if (typeof csvText !== 'string') {
    return { rows: [], errors: ['CSV input must be a string.'] };
  }

  const text = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;

  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  let fieldStarted = false;
  let currentFieldWasQuoted = false;
  let firstCellWasQuoted = false;
  let currentLine = 1;
  let rowStartLine = 1;
  let quoteStartLine = 1;
  let rowHasSyntaxError = false;

  const pushField = () => {
    if (currentRow.length === 0) {
      firstCellWasQuoted = currentFieldWasQuoted;
    }
    currentRow.push(currentField);
    currentField = '';
    fieldStarted = false;
    currentFieldWasQuoted = false;
  };

  const pushRow = () => {
    const isEmptyRow =
      currentRow.length === 1 && currentRow[0].trim() === '' && !firstCellWasQuoted;
    if (!isEmptyRow && !rowHasSyntaxError) {
      rows.push({
        lineNumber: rowStartLine,
        cells: currentRow,
        hadQuotedFirstCell: firstCellWasQuoted,
      });
    }
    currentRow = [];
    firstCellWasQuoted = false;
    rowHasSyntaxError = false;
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          currentField += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        // Consume optional spaces before comma/EOL? Strictly RFC-4180 expects delimiter or EOF right after closing quote.
        if (i < text.length) {
          const next = text[i];
          if (next !== ',' && next !== '\r' && next !== '\n') {
            errors.push(
              `Line ${currentLine}: unexpected character "${next}" after closing quote.`
            );
            rowHasSyntaxError = true;
          }
        }
        continue;
      }

      if (ch === '\r') {
        currentField += '\n';
        currentLine += 1;
        if (i + 1 < text.length && text[i + 1] === '\n') {
          i += 2;
        } else {
          i += 1;
        }
        continue;
      }

      if (ch === '\n') {
        currentField += '\n';
        currentLine += 1;
        i += 1;
        continue;
      }

      currentField += ch;
      i += 1;
      continue;
    }

    if (!fieldStarted) {
      rowStartLine = currentRow.length === 0 ? currentLine : rowStartLine;
      if (ch === '"') {
        inQuotes = true;
        fieldStarted = true;
        currentFieldWasQuoted = true;
        quoteStartLine = currentLine;
        i += 1;
        continue;
      }
      fieldStarted = true;
    }

    if (ch === '"') {
      errors.push(
        `Line ${currentLine}: unexpected quote character inside unquoted field.`
      );
      rowHasSyntaxError = true;
      currentField += ch;
      i += 1;
      continue;
    }

    if (ch === ',') {
      pushField();
      i += 1;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      pushField();
      pushRow();
      currentLine += 1;
      if (ch === '\r' && i + 1 < text.length && text[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
      rowStartLine = currentLine;
      continue;
    }

    currentField += ch;
    i += 1;
  }

  if (inQuotes) {
    errors.push(`Line ${quoteStartLine}: unclosed quoted field.`);
    rowHasSyntaxError = true;
  }

  if (fieldStarted || currentRow.length > 0) {
    pushField();
    pushRow();
  }

  // Strip leading unquoted `#` metadata comment lines
  while (
    rows.length > 0 &&
    !rows[0].hadQuotedFirstCell &&
    rows[0].cells[0].trimStart().startsWith('#')
  ) {
    rows.shift();
  }

  return { rows, errors };
}

function normalizeHeaderKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function parseStrictInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

function parsePositiveFloat(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return value;
}

function parseNonNegativeFloat(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

function parseBooleanCell(raw: string, defaultValue: boolean): boolean | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === '') {
    return defaultValue;
  }
  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'y') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'n') {
    return false;
  }
  return null;
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r') ||
    str.trim() !== str
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function sanitizeCommentText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function formatNumberForCsv(value: number): string {
  const rounded = Math.round(value * 10000) / 10000;
  if (Math.abs(rounded * 100 - Math.round(rounded * 100)) < 1e-6) {
    return rounded.toFixed(2);
  }
  return String(rounded);
}

function formatSignedCurrency(currencySymbol: string, value: number): string {
  if (value < 0) {
    return `-${currencySymbol}${formatNumberForCsv(Math.abs(value))}`;
  }
  return `${currencySymbol}${formatNumberForCsv(value)}`;
}

type JobCanonicalField =
  | 'id'
  | 'name'
  | 'duration'
  | 'energyPerSlot'
  | 'earliestStart'
  | 'dueTime'
  | 'locked'
  | 'started'
  | 'fixedStartSlot'
  | 'notes';

const JOB_HEADER_ALIASES: Record<string, JobCanonicalField> = {
  id: 'id',
  jobid: 'id',
  name: 'name',
  jobname: 'name',
  duration: 'duration',
  slots: 'duration',
  energyperslot: 'energyPerSlot',
  kwhperslot: 'energyPerSlot',
  earlieststart: 'earliestStart',
  duetime: 'dueTime',
  deadline: 'dueTime',
  locked: 'locked',
  started: 'started',
  fixedstartslot: 'fixedStartSlot',
  notes: 'notes',
};

const REQUIRED_JOB_FIELDS: JobCanonicalField[] = [
  'id',
  'name',
  'duration',
  'energyPerSlot',
  'earliestStart',
  'dueTime',
];

export function parseJobsCsv(
  csvText: string,
  horizonSlots: number
): CsvParseResult<JobInput> {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!Number.isInteger(horizonSlots) || horizonSlots <= 0) {
    return {
      ok: false,
      rows: [],
      errors: ['horizonSlots must be a positive integer.'],
      warnings: [],
    };
  }

  const doc = parseCsvDocument(csvText);
  errors.push(...doc.errors);

  if (doc.rows.length === 0) {
    if (errors.length === 0) {
      errors.push('CSV is empty or contains no header row.');
    }
    return { ok: false, rows: [], errors, warnings };
  }

  const headerRow = doc.rows[0];
  const columnMap = new Map<JobCanonicalField, number>();

  headerRow.cells.forEach((rawHeader, idx) => {
    const normalized = normalizeHeaderKey(rawHeader);
    const canonical = JOB_HEADER_ALIASES[normalized];
    if (!canonical) {
      if (normalized !== '') {
        warnings.push(`Unrecognized column "${rawHeader.trim()}" ignored.`);
      }
      return;
    }
    if (columnMap.has(canonical)) {
      errors.push(`Duplicate column mapping for "${canonical}" at header "${rawHeader.trim()}".`);
      return;
    }
    columnMap.set(canonical, idx);
  });

  const missingColumns = REQUIRED_JOB_FIELDS.filter((field) => !columnMap.has(field));
  if (missingColumns.length > 0) {
    errors.push(`Missing required CSV column(s): ${missingColumns.join(', ')}.`);
    return { ok: false, rows: [], errors, warnings };
  }

  const dataRows = doc.rows.slice(1);
  if (dataRows.length === 0) {
    errors.push('CSV contains a header row but no job rows.');
    return { ok: false, rows: [], errors, warnings };
  }

  const parsedJobs: JobInput[] = [];
  const seenIds = new Set<string>();

  for (const row of dataRows) {
    const rowErrors: string[] = [];
    const getCell = (field: JobCanonicalField): string => {
      const idx = columnMap.get(field);
      if (idx === undefined || idx >= row.cells.length) {
        return '';
      }
      return row.cells[idx];
    };

    const rawId = getCell('id').trim();
    const rowLabel = rawId ? `Row ${row.lineNumber} (${rawId})` : `Row ${row.lineNumber}`;

    if (row.cells.length > headerRow.cells.length) {
      rowErrors.push(
        `${rowLabel}: expected at most ${headerRow.cells.length} columns, got ${row.cells.length}.`
      );
    }

    if (!rawId) {
      rowErrors.push(`Row ${row.lineNumber}: id is required.`);
    } else if (seenIds.has(rawId)) {
      rowErrors.push(`${rowLabel}: duplicate job ID "${rawId}".`);
    } else {
      seenIds.add(rawId);
    }

    const name = getCell('name').trim();
    if (!name) {
      rowErrors.push(`${rowLabel}: name is required.`);
    }

    const duration = parseStrictInteger(getCell('duration'));
    if (duration === null || duration <= 0 || duration > horizonSlots) {
      rowErrors.push(
        `${rowLabel}: duration must be a positive integer between 1 and ${horizonSlots}.`
      );
    }

    const energyPerSlot = parsePositiveFloat(getCell('energyPerSlot'));
    if (energyPerSlot === null) {
      rowErrors.push(`${rowLabel}: energyPerSlot must be a finite number greater than 0.`);
    }

    const earliestStart = parseStrictInteger(getCell('earliestStart'));
    if (earliestStart === null || earliestStart < 0 || earliestStart >= horizonSlots) {
      rowErrors.push(
        `${rowLabel}: earliestStart must be an integer between 0 and ${horizonSlots - 1}.`
      );
    }

    const dueTime = parseStrictInteger(getCell('dueTime'));
    if (dueTime === null || dueTime <= 0 || dueTime > horizonSlots) {
      rowErrors.push(
        `${rowLabel}: dueTime must be an integer between 1 and ${horizonSlots}.`
      );
    }

    if (
      duration !== null &&
      duration > 0 &&
      earliestStart !== null &&
      dueTime !== null &&
      dueTime < earliestStart + duration
    ) {
      rowErrors.push(
        `${rowLabel}: dueTime (${dueTime}) must be >= earliestStart + duration (${earliestStart + duration}).`
      );
    }

    const locked = parseBooleanCell(getCell('locked'), false);
    if (locked === null) {
      rowErrors.push(`${rowLabel}: locked must be a boolean (true/false).`);
    }

    const started = parseBooleanCell(getCell('started'), false);
    if (started === null) {
      rowErrors.push(`${rowLabel}: started must be a boolean (true/false).`);
    }

    const rawFixedStart = getCell('fixedStartSlot').trim();
    let fixedStartSlot: number | null = null;
    if (rawFixedStart !== '') {
      const parsedFixed = parseStrictInteger(rawFixedStart);
      if (parsedFixed === null || parsedFixed < 0 || parsedFixed >= horizonSlots) {
        rowErrors.push(
          `${rowLabel}: fixedStartSlot must be an integer between 0 and ${horizonSlots - 1}.`
        );
      } else {
        fixedStartSlot = parsedFixed;
        if (duration !== null && duration > 0 && fixedStartSlot + duration > horizonSlots) {
          rowErrors.push(
            `${rowLabel}: fixedStartSlot + duration (${fixedStartSlot + duration}) exceeds horizonSlots (${horizonSlots}).`
          );
        }
        if (
          earliestStart !== null &&
          dueTime !== null &&
          duration !== null &&
          duration > 0 &&
          (fixedStartSlot < earliestStart || fixedStartSlot + duration > dueTime)
        ) {
          rowErrors.push(
            `${rowLabel}: fixedStartSlot (${fixedStartSlot}) must place the job within [${earliestStart}, ${dueTime}).`
          );
        }
      }
    }

    if ((locked === true || started === true) && rawFixedStart === '') {
      rowErrors.push(
        `${rowLabel}: fixedStartSlot is required when locked=true or started=true.`
      );
    } else if (locked === false && started === false && fixedStartSlot !== null) {
      warnings.push(
        `${rowLabel}: fixedStartSlot (${fixedStartSlot}) is provided while locked and started are both false.`
      );
    }

    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
      continue;
    }

    const rawNotes = getCell('notes');
    const job: JobInput = {
      id: rawId,
      name,
      duration: duration!,
      energyPerSlot: energyPerSlot!,
      earliestStart: earliestStart!,
      dueTime: dueTime!,
      locked: locked!,
      started: started!,
      fixedStartSlot,
      ...(rawNotes.trim().length > 0 ? { notes: rawNotes } : {}),
    };

    parsedJobs.push(job);
  }

  return {
    ok: errors.length === 0 && parsedJobs.length > 0,
    rows: parsedJobs,
    errors,
    warnings,
  };
}

type TariffCanonicalField = 'slot' | 'pricePerKwh' | 'periodLabel' | 'tier';

const TARIFF_HEADER_ALIASES: Record<string, TariffCanonicalField> = {
  slot: 'slot',
  priceperkwh: 'pricePerKwh',
  price: 'pricePerKwh',
  periodlabel: 'periodLabel',
  label: 'periodLabel',
  tier: 'tier',
};

export function parseTariffsCsv(
  csvText: string,
  horizonSlots: number
): CsvParseResult<TariffSlot> {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!Number.isInteger(horizonSlots) || horizonSlots <= 0) {
    return {
      ok: false,
      rows: [],
      errors: ['horizonSlots must be a positive integer.'],
      warnings: [],
    };
  }

  const doc = parseCsvDocument(csvText);
  errors.push(...doc.errors);

  if (doc.rows.length === 0) {
    if (errors.length === 0) {
      errors.push('CSV is empty or contains no header row.');
    }
    return { ok: false, rows: [], errors, warnings };
  }

  const headerRow = doc.rows[0];
  const columnMap = new Map<TariffCanonicalField, number>();

  headerRow.cells.forEach((rawHeader, idx) => {
    const normalized = normalizeHeaderKey(rawHeader);
    const canonical = TARIFF_HEADER_ALIASES[normalized];
    if (!canonical) {
      if (normalized !== '') {
        warnings.push(`Unrecognized column "${rawHeader.trim()}" ignored.`);
      }
      return;
    }
    if (columnMap.has(canonical)) {
      errors.push(`Duplicate column mapping for "${canonical}" at header "${rawHeader.trim()}".`);
      return;
    }
    columnMap.set(canonical, idx);
  });

  const missingColumns = REQUIRED_TARIFF_FIELDS.filter(
    (field) => !columnMap.has(field)
  );
  if (missingColumns.length > 0) {
    errors.push(`Missing required CSV column(s): ${missingColumns.join(', ')}.`);
    return { ok: false, rows: [], errors, warnings };
  }

  const hasPeriodLabelCol = columnMap.has('periodLabel');
  const hasTierCol = columnMap.has('tier');

  if (!hasPeriodLabelCol) {
    warnings.push('No periodLabel column found; defaulting period labels.');
  }
  if (!hasTierCol) {
    warnings.push('No tier column found; defaulting tariff tiers to "custom".');
  }

  const dataRows = doc.rows.slice(1);
  if (dataRows.length === 0) {
    errors.push('CSV contains a header row but no tariff rows.');
    return { ok: false, rows: [], errors, warnings };
  }

  const parsedTariffs: TariffSlot[] = [];
  const seenSlots = new Set<number>();

  for (const row of dataRows) {
    const rowErrors: string[] = [];
    const getCell = (field: TariffCanonicalField): string => {
      const idx = columnMap.get(field);
      if (idx === undefined || idx >= row.cells.length) {
        return '';
      }
      return row.cells[idx];
    };

    const rawSlot = getCell('slot').trim();
    const slot = parseStrictInteger(rawSlot);
    const rowLabel =
      slot !== null ? `Row ${row.lineNumber} (slot ${slot})` : `Row ${row.lineNumber}`;

    if (row.cells.length > headerRow.cells.length) {
      rowErrors.push(
        `${rowLabel}: expected at most ${headerRow.cells.length} columns, got ${row.cells.length}.`
      );
    }

    if (slot === null || slot < 0 || slot >= horizonSlots) {
      rowErrors.push(
        `Row ${row.lineNumber}: slot must be an integer between 0 and ${horizonSlots - 1}.`
      );
    } else if (seenSlots.has(slot)) {
      rowErrors.push(`${rowLabel}: duplicate tariff slot ${slot}.`);
    } else {
      seenSlots.add(slot);
    }

    const pricePerKwh = parseNonNegativeFloat(getCell('pricePerKwh'));
    if (pricePerKwh === null) {
      rowErrors.push(
        `${rowLabel}: pricePerKwh must be a finite non-negative number.`
      );
    }

    let periodLabel = slot !== null ? `Slot ${slot}` : 'Standard';
    if (hasPeriodLabelCol) {
      const rawLabel = getCell('periodLabel').trim();
      if (!rawLabel) {
        rowErrors.push(`${rowLabel}: periodLabel cannot be empty.`);
      } else {
        periodLabel = rawLabel;
      }
    }

    let tier: TariffTier = 'custom';
    if (hasTierCol) {
      const normalizedTier = getCell('tier').trim().toLowerCase();
      const parsedTier = VALID_TIER_BY_KEY[normalizedTier];
      if (!parsedTier) {
        rowErrors.push(
          `${rowLabel}: invalid tier "${getCell('tier').trim()}". Expected one of: off-peak, mid-peak, shoulder, peak, custom.`
        );
      } else {
        tier = parsedTier;
      }
    }

    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
      continue;
    }

    parsedTariffs.push({
      slot: slot!,
      pricePerKwh: pricePerKwh!,
      periodLabel,
      tier,
    });
  }

  const missingSlots: number[] = [];
  for (let s = 0; s < horizonSlots; s += 1) {
    if (!seenSlots.has(s)) {
      missingSlots.push(s);
    }
  }
  if (missingSlots.length > 0) {
    errors.push(
      `Missing tariff definitions for slot(s): ${missingSlots.join(', ')} (expected complete coverage 0..${horizonSlots - 1}).`
    );
  }

  parsedTariffs.sort((a, b) => a.slot - b.slot);

  return {
    ok: errors.length === 0 && parsedTariffs.length === horizonSlots,
    rows: parsedTariffs,
    errors,
    warnings,
  };
}

export function exportJobsCsvTemplate(jobs: JobInput[]): string {
  const header = [
    'id',
    'name',
    'duration',
    'energyPerSlot',
    'earliestStart',
    'dueTime',
    'locked',
    'started',
    'fixedStartSlot',
    'notes',
  ].join(',');

  const lines = jobs.map((job) =>
    [
      escapeCsvCell(job.id),
      escapeCsvCell(job.name),
      escapeCsvCell(job.duration),
      escapeCsvCell(job.energyPerSlot),
      escapeCsvCell(job.earliestStart),
      escapeCsvCell(job.dueTime),
      escapeCsvCell(job.locked),
      escapeCsvCell(job.started),
      escapeCsvCell(job.fixedStartSlot),
      escapeCsvCell(job.notes ?? ''),
    ].join(',')
  );

  return [header, ...lines].join('\n');
}

export function exportTariffsCsvTemplate(tariffs: TariffSlot[]): string {
  const header = ['slot', 'pricePerKwh', 'periodLabel', 'tier'].join(',');

  const sorted = [...tariffs].sort((a, b) => a.slot - b.slot);
  const lines = sorted.map((tariff) =>
    [
      escapeCsvCell(tariff.slot),
      escapeCsvCell(tariff.pricePerKwh),
      escapeCsvCell(tariff.periodLabel),
      escapeCsvCell(tariff.tier),
    ].join(',')
  );

  return [header, ...lines].join('\n');
}

export function exportScheduleCsv(
  scenario: ScenarioData,
  result: OptimizationResult,
  acceptedRecord?: AcceptedScheduleRecord | null
): string {
  const currency = scenario.machine.currencySymbol || '$';

  const baselineCostStr = result.baseline
    ? `${currency}${formatNumberForCsv(result.baseline.metrics.totalCost)}`
    : 'N/A';

  const proposedCostStr = result.proposed
    ? `${currency}${formatNumberForCsv(result.proposed.metrics.totalCost)}`
    : 'N/A';

  const savingsStr = result.savings
    ? `${formatSignedCurrency(currency, result.savings.costDelta)} (${result.savings.costSavingsPct.toFixed(1)}%)`
    : 'N/A';

  const effectiveAcceptedRecord =
    acceptedRecord &&
    result.feasible &&
    result.optimalityStatus !== 'infeasible' &&
    acceptedRecord.inputFingerprint === computeInputFingerprint(scenario)
      ? acceptedRecord
      : null;

  const acceptedStr = effectiveAcceptedRecord
    ? `YES (${sanitizeCommentText(effectiveAcceptedRecord.acceptanceId)} at ${sanitizeCommentText(effectiveAcceptedRecord.acceptedAt)})`
    : 'NO';

  const metadataLines = [
    '# EnergyShift Decision-Support Schedule Export',
    `# Sample Data: ${scenario.isSampleData ? 'YES' : 'NO'}`,
    `# Scenario: ${sanitizeCommentText(scenario.name)} (${sanitizeCommentText(scenario.id)})`,
    `# Machine: ${sanitizeCommentText(scenario.machine.machineName)} (${sanitizeCommentText(scenario.machine.machineId)})`,
    `# Optimality Status: ${result.optimalityStatus}`,
    `# Baseline Cost: ${baselineCostStr}`,
    `# Proposed Cost: ${proposedCostStr}`,
    `# Savings: ${savingsStr}`,
    `# Accepted: ${acceptedStr}`,
  ];

  const columnsHeader = [
    'jobId',
    'jobName',
    'startSlot',
    'endSlot',
    'durationSlots',
    'energyPerSlotKwh',
    'totalEnergyKwh',
    'proposedCost',
    'baselineStartSlot',
    'baselineCost',
    'costDelta',
    'onTime',
    'locked',
    'started',
  ].join(',');

  const baselineMap = new Map(
    (result.baseline?.placements ?? []).map((placement) => [placement.jobId, placement])
  );
  const moveMap = new Map(
    (result.explanations?.jobMoves ?? []).map((move) => [move.jobId, move])
  );

  const placements = result.proposed?.placements ?? [];
  const dataLines = placements.map((placement) => {
    const baselinePlacement = baselineMap.get(placement.jobId);
    const move = moveMap.get(placement.jobId);

    const baselineStartSlot =
      baselinePlacement?.startSlot ?? move?.baselineStartSlot ?? '';
    const baselineCostVal =
      baselinePlacement?.totalCost ?? move?.baselineCost ?? null;
    const costDeltaVal =
      move !== undefined
        ? move.costDelta
        : baselineCostVal !== null
          ? placement.totalCost - baselineCostVal
          : null;

    return [
      escapeCsvCell(placement.jobId),
      escapeCsvCell(placement.jobName),
      escapeCsvCell(placement.startSlot),
      escapeCsvCell(placement.endSlot),
      escapeCsvCell(placement.duration),
      escapeCsvCell(placement.energyPerSlot),
      escapeCsvCell(placement.totalEnergyKwh),
      escapeCsvCell(formatNumberForCsv(placement.totalCost)),
      escapeCsvCell(baselineStartSlot),
      escapeCsvCell(baselineCostVal !== null ? formatNumberForCsv(baselineCostVal) : ''),
      escapeCsvCell(costDeltaVal !== null ? formatNumberForCsv(costDeltaVal) : ''),
      escapeCsvCell(placement.onTime),
      escapeCsvCell(placement.locked),
      escapeCsvCell(placement.started),
    ].join(',');
  });

  return [...metadataLines, columnsHeader, ...dataLines].join('\n');
}

export function exportScheduleJson(
  scenario: ScenarioData,
  result: OptimizationResult,
  acceptedRecord?: AcceptedScheduleRecord | null
): string {
  const effectiveAcceptedRecord =
    acceptedRecord &&
    result.feasible &&
    result.optimalityStatus !== 'infeasible' &&
    acceptedRecord.inputFingerprint === computeInputFingerprint(scenario)
      ? acceptedRecord
      : null;

  const disclaimer = scenario.isSampleData
    ? 'EnergyShift decision-support export. SAMPLE DATA: verify electricity tariffs, machine availability, and job due times against live plant systems before execution.'
    : 'EnergyShift decision-support export. Verify electricity tariffs, machine availability, and job due times against live plant systems before execution.';

  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      disclaimer,
      isSampleData: scenario.isSampleData,
      scenario,
      result,
      acceptedRecord: effectiveAcceptedRecord,
    },
    null,
    2
  );
}
