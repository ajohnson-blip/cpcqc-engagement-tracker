/**
 * Database and workbook side of the REDCap access requests report
 * (redcap-access.ts builds it).
 */
import { and, desc, eq, ne } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { db, schema } from '@/db/index.js';
import { CHAMPION_ROLES, type Champion } from '@/modules/enrollment-forms/enrollment-forms.service.js';
import { mountainLabel } from '@/modules/enrollment-forms/reminder-schedule.js';
import { buildAccessReport, enrollmentKey, type AccessReport } from './redcap-access.js';
import { redcapDagFor } from './redcap-dags.js';

/** Program years with enrollment forms, newest first. */
export async function accessReportYears(): Promise<number[]> {
  const rows = await db
    .selectDistinct({ year: schema.enrollmentForms.programYear })
    .from(schema.enrollmentForms)
    .orderBy(desc(schema.enrollmentForms.programYear));
  return rows.map((r) => r.year);
}

export async function getAccessReport(programYear: number): Promise<AccessReport> {
  const [forms, lastYear] = await Promise.all([
    db
      .select({
        hospitalId: schema.enrollmentForms.hospitalId,
        hospitalName: schema.hospitals.name,
        chaId: schema.hospitals.chaHospitalId,
        initiativeCode: schema.enrollmentForms.initiativeCode,
        champions: schema.enrollmentForms.champions,
        tttContinuationAttested: schema.enrollmentForms.tttContinuationAttested,
        updatedAt: schema.enrollmentForms.updatedAt,
      })
      .from(schema.enrollmentForms)
      .innerJoin(schema.hospitals, eq(schema.hospitals.id, schema.enrollmentForms.hospitalId))
      .where(eq(schema.enrollmentForms.programYear, programYear)),
    // Enrolled the year before, and not withdrawn: those hospitals already
    // have a DAG and, likely, people with access.
    db
      .selectDistinct({ hospitalId: schema.enrollments.hospitalId, code: schema.initiatives.code })
      .from(schema.enrollments)
      .innerJoin(schema.cohorts, eq(schema.cohorts.id, schema.enrollments.cohortId))
      .innerJoin(schema.initiatives, eq(schema.initiatives.id, schema.cohorts.initiativeId))
      .innerJoin(schema.programYears, eq(schema.programYears.enrollmentId, schema.enrollments.id))
      .where(and(eq(schema.programYears.year, programYear - 1), ne(schema.enrollments.status, 'withdrawn'))),
  ]);

  const chaIdOf = new Map(forms.map((f) => [f.hospitalId, f.chaId]));
  const labels = new Map<string, string>(CHAMPION_ROLES.map((r) => [r.key, r.label]));
  return buildAccessReport({
    programYear,
    forms: forms.map((f) => ({
      hospitalId: f.hospitalId,
      hospitalName: f.hospitalName,
      initiativeCode: f.initiativeCode,
      champions: (f.champions ?? []) as Champion[],
      tttContinuationAttested: f.tttContinuationAttested,
      updatedAt: f.updatedAt.toISOString(),
    })),
    dagFor: (code, hospitalId) => redcapDagFor(code, chaIdOf.get(hospitalId) ?? null),
    enrolledLastYear: new Set(lastYear.map((r) => enrollmentKey(r.hospitalId, r.code))),
    roleLabel: (r) => labels.get(r) ?? r,
  });
}

const PURPLE = 'FF6B529B';
const WHITE = 'FFFFFFFF';
const yes = (b: boolean) => (b ? 'Yes' : '');
const day = (iso: string) => iso.slice(0, 10);

function table(ws: ExcelJS.Worksheet, columns: Array<{ header: string; width: number }>, rows: unknown[][]) {
  ws.columns = columns.map((c) => ({ header: c.header, width: c.width }));
  for (const r of rows) ws.addRow(r);
  const head = ws.getRow(1);
  head.height = 32;
  head.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PURPLE } };
    cell.font = { bold: true, color: { argb: WHITE } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
}

/**
 * Three sheets: one row per person to give access ("Access requests"), one row
 * per enrollment form with anything to check ("By hospital"), and how to read
 * it, so the file still makes sense once it's been mailed around.
 */
export async function renderAccessReportXlsx(report: AccessReport, generatedAt: Date): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const year = report.programYear;

  table(
    wb.addWorksheet('Access requests'),
    [
      { header: 'Initiative', width: 11 },
      { header: 'Hospital', width: 40 },
      { header: 'REDCap data access group', width: 22 },
      { header: `New to initiative in ${year}`, width: 14 },
      { header: 'Name', width: 24 },
      { header: 'Title', width: 30 },
      { header: 'Email', width: 34 },
      { header: 'Champion role', width: 28 },
      { header: 'Primary contact', width: 10 },
      { header: 'REDCap data entry', width: 11 },
      { header: 'QI dashboard', width: 11 },
      { header: 'Form last updated', width: 12 },
    ],
    report.people.map((p) => [
      p.initiativeCode,
      p.hospitalName,
      p.dag ?? '',
      yes(p.newToInitiative),
      p.name,
      p.title,
      p.email,
      p.roles.join(', '),
      yes(p.primary),
      yes(p.redcap),
      yes(p.dashboard),
      day(p.formUpdatedAt),
    ]),
  );

  const byHospital = wb.addWorksheet('By hospital');
  table(
    byHospital,
    [
      { header: 'Initiative', width: 11 },
      { header: 'Hospital', width: 40 },
      { header: 'REDCap data access group', width: 22 },
      { header: `New to initiative in ${year}`, width: 14 },
      { header: 'REDCap requests', width: 10 },
      { header: 'Dashboard requests', width: 10 },
      { header: 'Note', width: 70 },
      { header: 'Form last updated', width: 12 },
    ],
    report.hospitals.map((h) => [
      h.initiativeCode,
      h.hospitalName,
      h.dag ?? '',
      yes(h.newToInitiative),
      h.redcapRequests,
      h.dashboardRequests,
      h.notes.join(' '),
      day(h.formUpdatedAt),
    ]),
  );
  byHospital.getColumn(7).alignment = { wrapText: true, vertical: 'top' };

  const about = wb.addWorksheet('About this list');
  about.getColumn(1).width = 22;
  for (const c of [2, 3, 4]) about.getColumn(c).width = 18;
  const count = (code: string | null, pick: (p: AccessReport['people'][number]) => boolean) =>
    report.people.filter((p) => (code === null || p.initiativeCode === code) && pick(p)).length;
  const codes = [...new Set(report.hospitals.map((h) => h.initiativeCode))];
  const lines: unknown[][] = [
    [`${year} REDCap and QI dashboard access requests`],
    [
      `From the ${report.hospitals.length} enrollment forms for ${year} in the Engagement Tracker, as of ${mountainLabel(generatedAt)}. ` +
        'Download it again from Reports in the tracker for the latest.',
    ],
    [],
    ['Initiative', 'People', 'REDCap data entry', 'QI dashboard'],
    ...codes.map((c) => [c, count(c, () => true), count(c, (p) => p.redcap), count(c, (p) => p.dashboard)]),
    ['Total', report.people.length, count(null, (p) => p.redcap), count(null, (p) => p.dashboard)],
    [],
    ['How to read it'],
    ['REDCap data entry: the hospital ticked "Needs REDCap access for data entry" for this person.'],
    ["QI dashboard: the hospital ticked \"Needs access to your hospital's QI data dashboard\"."],
    ["Some people may already have access from last year; the form doesn't ask, so check against current REDCap users."],
    ['Someone on two initiatives appears once for each, since access is per REDCap project.'],
    [`New to initiative in ${year}: the hospital wasn't enrolled in that initiative in ${year - 1}.`],
    [
      'REDCap data access group: from the crosswalks the CHA nightly script uses, matched by CHA ID. ' +
        "Blank means the hospital has no group in that project's crosswalk yet.",
    ],
    ['Continuing Turning the Tide hospitals attest instead of re-enrolling, so their forms collect no team or access requests.'],
    ['Form last updated: a hospital can still change its form with an edit link; sort by this to see what changed since you last looked.'],
  ];
  for (const l of lines) about.addRow(l);
  about.getCell('A1').font = { bold: true, size: 14 };
  about.getRow(4).font = { bold: true };
  about.getRow(5 + codes.length).font = { bold: true };
  about.getCell(`A${7 + codes.length}`).font = { bold: true };

  return Buffer.from(await wb.xlsx.writeBuffer());
}

