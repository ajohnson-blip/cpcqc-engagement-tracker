/**
 * A sync preview as a spreadsheet (CSV), one row per hospital and period.
 *
 * Made for comparing the same program's preview from two places — straight
 * from REDCap, and from CHA's nightly file — hospital-month by hospital-month,
 * so its columns are what each sync decided and why, in the same order on
 * both. Hospital-level statuses, dates and counts only: the preview rows carry
 * no REDCap record IDs, and nothing patient-level reaches the browser.
 *
 * Built in the browser from the preview already on screen, so a download never
 * re-reads REDCap or CHA's file, and is exactly what was reviewed.
 */
import type { NestSyncRow, SoarSyncRow, SparkSyncRow, TttSyncRow } from '@/lib/types';

export type PreviewProgram = 'SPARK' | 'NEST' | 'SOAR' | 'TTT';

type Cell = string | number | boolean | null | undefined;
type Column<R> = [header: string, value: (row: R) => Cell];

type MissingGroups = Array<{ form: string; records: number; fields: Array<{ field: string; label: string }> }>;

/** "NTSV: 2 records missing Date of delivery, Parity" — one group per form. */
function missingGroups(groups: MissingGroups | undefined): string {
  return (groups ?? [])
    .map(
      (g) =>
        `${g.form}: ${g.records} record${g.records === 1 ? '' : 's'} missing ` +
        g.fields.map((f) => f.label || f.field).join(', '),
    )
    .join(' | ');
}

// What every program shares, either side of its own columns.
function lead<R extends { hospitalName: string }>(id: Column<R>, period: Column<R>): Column<R>[] {
  return [['Hospital', (r) => r.hospitalName], id, period];
}

type Common = {
  category: string;
  onTime: boolean | null;
  deadline: string;
  submissionDate: string | null;
  currentStatus: string;
  currentOutcome: string | null;
  newStatus: string;
  newOutcome: string | null;
  willChange: boolean;
  overridden: boolean;
  staffEdit: boolean;
  finalized: boolean;
  note: string;
};

function tail<R extends Common>(): Column<R>[] {
  return [
    ['Current status', (r) => r.currentStatus],
    ['Current outcome', (r) => r.currentOutcome],
    ['New status', (r) => r.newStatus],
    ['New outcome', (r) => r.newOutcome],
    ['Will change', (r) => r.willChange],
    ['Overridden', (r) => r.overridden],
    ['Kept staff edit', (r) => r.staffEdit],
    ['Finalized', (r) => r.finalized],
    ['Note', (r) => r.note],
  ];
}

const SPARK: Column<SparkSyncRow>[] = [
  ...lead<SparkSyncRow>(['DAG', (r) => r.dagCode], ['Period', (r) => r.quarter]),
  ['Decision', (r) => r.category],
  ['Submitted', (r) => r.submitted],
  ['Complete', (r) => r.complete],
  ['% complete', (r) => r.pctComplete],
  ['Missing fields', (r) => r.missingTotal],
  ['Missing summary', (r) => r.missingSummary],
  ['Duplicate records', (r) => r.duplicateRecords],
  ['Competing records', (r) => r.competingRecordCount],
  ['Submission date', (r) => r.submissionDate],
  ['Deadline', (r) => r.deadline],
  ['On time', (r) => r.onTime],
  ['Days from deadline', (r) => r.daysFromDeadline],
  ...tail<SparkSyncRow>(),
];

const NEST: Column<NestSyncRow>[] = [
  ...lead<NestSyncRow>(['DAG', (r) => r.dagCode], ['Period', (r) => r.period]),
  ['Decision', (r) => r.category],
  ['Audit submitted', (r) => r.sspSubmitted],
  ['Chart review submitted', (r) => r.chartSubmitted],
  ['Audit rows', (r) => r.sspRows],
  ['Audit rows complete', (r) => r.sspComplete],
  ['Chart review rows', (r) => r.chartRows],
  ['Chart review rows complete', (r) => r.chartComplete],
  ['Data complete', (r) => r.dataComplete],
  ['Missing', (r) => missingGroups(r.incompleteGroups)],
  ['Submission date', (r) => r.submissionDate],
  ['Deadline', (r) => r.deadline],
  ['On time', (r) => r.onTime],
  ['Days from deadline', (r) => r.daysFromDeadline],
  ...tail<NestSyncRow>(),
];

const SOAR: Column<SoarSyncRow>[] = [
  ...lead<SoarSyncRow>(['DAG', (r) => r.dagCode], ['Period', (r) => r.period]),
  ['Decision', (r) => r.category],
  ['NTSV submitted', (r) => r.ntsvSubmitted],
  ['No-NTSV attestation', (r) => r.noNtsvSubmitted],
  ['Attestation only', (r) => r.attestationOnly],
  ['NTSV cases', (r) => r.ntsvRows],
  ['NTSV cases complete', (r) => r.ntsvComplete],
  ['Attestations', (r) => r.noNtsvRows],
  ['Data complete', (r) => r.dataComplete],
  ['Missing', (r) => missingGroups(r.incompleteGroups)],
  ['First entry date', (r) => r.submissionDate],
  ['Last entry date', (r) => r.lastSubmissionDate],
  ['Deadline', (r) => r.deadline],
  ['On time', (r) => r.onTime],
  ['Days from deadline', (r) => r.daysFromDeadline],
  ...tail<SoarSyncRow>(),
];

const TTT: Column<TttSyncRow>[] = [
  ...lead<TttSyncRow>(['CHA ID', (r) => r.chaId], ['Period', (r) => r.period]),
  ['Decision', (r) => r.category],
  ['Report submitted', (r) => r.submitted],
  ['Report complete', (r) => r.reportComplete],
  ['Missing fields', (r) => r.missingFields.join(', ')],
  ['Positive screens', (r) => r.positiveScreens],
  ['Patient forms', (r) => r.patientForms],
  ['Shortfall', (r) => r.shortfall],
  ['Linkage floor met', (r) => r.linkageFloor],
  ['Linkage ideal met', (r) => r.linkageIdeal],
  ['Submission date', (r) => r.submissionDate],
  ['Deadline', (r) => r.deadline],
  ['On time', (r) => r.onTime],
  ...tail<TttSyncRow>(),
];

const COLUMNS = { SPARK, NEST, SOAR, TTT } as const;

/**
 * Text a spreadsheet would read as a formula (=, +, -, @) is prefixed with an
 * apostrophe, since notes and PM rationales are free text. Numbers, negative
 * day counts included, are left as numbers.
 */
function csvCell(v: Cell): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

interface PreviewLike {
  fetchedAt: string;
  rows: unknown[];
  /** Present where syncs can read CHA's file; absent means a live REDCap read. */
  dataSource?: { kind?: string; generatedAt?: string } | null;
}

/** Where the preview's data came from, and when it was produced. */
export function previewSource(result: PreviewLike): { source: string; asOf: string } {
  return {
    source: result.dataSource?.kind === 'cha' ? 'CHA file' : 'REDCap',
    asOf: result.dataSource?.generatedAt ?? result.fetchedAt,
  };
}

export function previewCsv(program: PreviewProgram, result: PreviewLike): string {
  const columns = COLUMNS[program] as Column<unknown>[];
  const { source, asOf } = previewSource(result);
  const header = [...columns.map(([h]) => h), 'Data source', 'Data as of'];
  const lines = [header.map(csvCell).join(',')];
  for (const row of result.rows) {
    lines.push([...columns.map(([, value]) => value(row)), source, asOf].map(csvCell).join(','));
  }
  // The byte-order mark makes Excel read it as UTF-8 (en dashes, accents).
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** e.g. SOAR-preview-CHA-file-2026-11-24-0915.csv, in Mountain time. */
export function previewFileName(program: PreviewProgram, result: PreviewLike, now = new Date()): string {
  const { source } = previewSource(result);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Denver',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const stamp = `${parts.year}-${parts.month}-${parts.day}-${parts.hour}${parts.minute}`;
  return `${program}-preview-${source.replace(/\s+/g, '-')}-${stamp}.csv`;
}
