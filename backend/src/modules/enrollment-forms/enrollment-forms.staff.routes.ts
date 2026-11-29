/**
 * Staff enrollment-form endpoints, mounted at /staff/enrollment-forms.
 *
 * Staff review enrollment forms and send them out, but never edit one.
 * Enrollment is the record that satisfies the statute, so corrections go back
 * through the hospital's own emailed edit link.
 */
import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import ExcelJS from 'exceljs';
import { requireAuth, requireStaff } from '@/middleware/auth.js';
import { CHAMPION_ROLES, ENROLLABLE, sendNewEditLink } from './enrollment-forms.service.js';
import {
  getRecipientSuggestions,
  getStaffEnrollmentOverview,
  restoreToList,
  sendEnrollmentForms,
  withdrawFromList,
} from './enrollment-forms.staff.js';
import { previewWelcome, saveWelcomeSheet, sendWelcome, sendWelcomeTest } from './enrollment-welcome.js';
import {
  cancelScheduledReminders,
  previewReminders,
  sendReminderTest,
  sendReminders,
} from './enrollment-reminders.js';
import { onboardingTemplate } from './enrollment-emails.js';
import {
  getOnboardingDetails,
  previewOnboarding,
  saveOnboardingDetails,
  sendOnboarding,
  sendOnboardingTest,
} from './enrollment-onboarding.js';

const router = Router();

const programYearSchema = z.coerce.number().int().min(2026).max(2100);

router.get('/', requireAuth, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  res.json(await getStaffEnrollmentOverview(programYear, req.auth!));
});

router.get('/recipients', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const hospitalId = z.string().min(1).parse(req.query.hospitalId);
  res.json(await getRecipientSuggestions(hospitalId, programYear, req.auth!));
});

// The welcome-to-enroll send. The acceptances sheet (.xlsx or .csv) is
// uploaded once as the raw request body and saved; the preview, test and send
// then work from the saved copy, so a page refresh loses nothing. Test and
// send name the sheet they were previewed from.
const rawSheetBody: RequestHandler = express.raw({ type: () => true, limit: '10mb' });

router.get('/welcome', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  res.json({ preview: await previewWelcome(programYear, req.auth!) });
});

router.post('/welcome/sheet', requireAuth, requireStaff, rawSheetBody, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const fileName = z.string().max(300).optional().parse(req.query.fileName);
  res.json({ preview: await saveWelcomeSheet(req.body as Buffer, fileName ?? null, programYear, req.auth!) });
});

router.post('/welcome/test', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const sheetId = z.string().min(1).parse(req.query.sheetId);
  const index = z.coerce.number().int().min(0).parse(req.query.index ?? 0);
  res.json(await sendWelcomeTest(programYear, sheetId, index, req.auth!));
});

router.post('/welcome/send', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const sheetId = z.string().min(1).parse(req.query.sheetId);
  const max = z.coerce.number().int().min(1).max(50).parse(req.query.max ?? 20);
  res.json(await sendWelcome(programYear, sheetId, max, req.auth!));
});

// Reminders to hospitals that still owe a form: preview, a test copy to the
// caller, then the send in batches (the page calls until none remain), or
// scheduled for a Colorado time (?sendAt=2026-11-30T08:00) and cancellable.
// ?final=true gives the final reminder's wording.
const reminderOptions = (q: Record<string, unknown>) => ({ final: q.final === 'true' });

router.get('/reminders', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  res.json({ preview: await previewReminders(programYear, req.auth!, reminderOptions(req.query)) });
});

router.post('/reminders/test', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const index = z.coerce.number().int().min(0).parse(req.query.index ?? 0);
  res.json(await sendReminderTest(programYear, index, req.auth!, reminderOptions(req.query)));
});

router.post('/reminders/send', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const max = z.coerce.number().int().min(1).max(50).parse(req.query.max ?? 20);
  const sendAt = z.string().max(32).optional().parse(req.query.sendAt);
  res.json(await sendReminders(programYear, max, req.auth!, { ...reminderOptions(req.query), sendAt }));
});

router.post('/reminders/cancel-scheduled', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  res.json(await cancelScheduledReminders(programYear, req.auth!));
});

// Onboarding dates and registration: each initiative's details, written by
// its PM, then a preview, test copy and batched send to hospitals that have
// already submitted. New submissions get them in their receipts.
router.get('/onboarding/details', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  res.json({
    details: await getOnboardingDetails(programYear),
    templates: Object.fromEntries(ENROLLABLE.map((code) => [code, onboardingTemplate(programYear, code)])),
  });
});

// The message's own checks (template text left in, a link without an
// address) are in saveOnboardingDetails, so they read as plain sentences.
const onboardingDetailsSchema = z.object({ message: z.string().max(6000) });

router.put('/onboarding/details/:code', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const code = z.enum(ENROLLABLE).parse(req.params.code);
  const body = onboardingDetailsSchema.parse(req.body);
  res.json({
    details: await saveOnboardingDetails(programYear, code, { message: body.message }, req.auth!),
  });
});

const onboardingOptions = (q: Record<string, unknown>) => ({
  includeUpdated: q.includeUpdated === 'true',
  includeFailed: q.includeFailed === 'true',
  attemptedSince: z.string().datetime().optional().parse(q.since) ?? null,
  initiative: z.enum(ENROLLABLE).optional().parse(q.initiative || undefined) ?? null,
});

router.get('/onboarding', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  res.json({ preview: await previewOnboarding(programYear, onboardingOptions(req.query)) });
});

router.post('/onboarding/test', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const index = z.coerce.number().int().min(0).parse(req.query.index ?? 0);
  res.json(await sendOnboardingTest(programYear, index, onboardingOptions(req.query), req.auth!));
});

router.post('/onboarding/send', requireAuth, requireStaff, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const max = z.coerce.number().int().min(1).max(50).parse(req.query.max ?? 20);
  res.json(await sendOnboarding(programYear, max, onboardingOptions(req.query), req.auth!));
});

/**
 * A fresh edit link for a submitted form, to the submitter or another address
 * at the hospital. The old link stops working.
 */
router.post('/:formId/edit-link', requireAuth, requireStaff, async (req, res) => {
  const formId = z.string().min(1).parse(req.params.formId);
  const body = z
    .object({ toEmail: z.string().trim().email().max(254), toName: z.string().trim().max(200).optional() })
    .parse(req.body);
  res.json(await sendNewEditLink(formId, { email: body.toEmail, name: body.toName ?? null }, req.auth!));
});

/**
 * Takes a hospital off one initiative's list — e.g. it switched initiatives
 * before submitting. No email; DELETE puts it back.
 */
router.post('/withdrawals', requireAuth, requireStaff, async (req, res) => {
  const body = z
    .object({
      programYear: programYearSchema,
      hospitalId: z.string().min(1),
      initiativeCode: z.enum(ENROLLABLE),
      reason: z.string().trim().max(500).optional(),
    })
    .parse(req.body);
  res.json(await withdrawFromList(body, req.auth!));
});

router.delete('/withdrawals/:id', requireAuth, requireStaff, async (req, res) => {
  await restoreToList(z.string().min(1).parse(req.params.id), req.auth!);
  res.json({ ok: true });
});

/** Emails the hospital a link per initiative and adds it to each chase list. */
router.post('/send', requireAuth, requireStaff, async (req, res) => {
  const body = z
    .object({
      programYear: programYearSchema,
      hospitalId: z.string().min(1),
      initiatives: z.array(z.enum(ENROLLABLE)).min(1).max(ENROLLABLE.length),
      toEmail: z.string().trim().email().max(254),
      toName: z.string().trim().max(200).optional(),
    })
    .parse(req.body);
  res.json(await sendEnrollmentForms(body, req.auth!));
});

/**
 * Two sheets, because there are two jobs.
 *
 * "Enrollments" is one row per submitted form — the roll-up for cohort
 * rosters. "Champions" is one row per person, which is what CPCQC actually
 * works from when granting REDCap and dashboard access and building
 * distribution lists; flattening it by hand from the first sheet was the
 * step most likely to drop someone.
 */
router.get('/export', requireAuth, async (req, res) => {
  const programYear = programYearSchema.parse(req.query.programYear);
  const { forms, coverage } = await getStaffEnrollmentOverview(programYear, req.auth!);

  const roleLabel = new Map(CHAMPION_ROLES.map((r) => [r.key, r.label]));
  const wb = new ExcelJS.Workbook();

  const ws = wb.addWorksheet('Enrollments');
  ws.columns = [
    { header: 'Hospital', key: 'hospital', width: 38 },
    { header: 'Initiative', key: 'initiative', width: 12 },
    { header: 'Submitter', key: 'submitter', width: 24 },
    { header: 'Submitter role', key: 'submitterRole', width: 24 },
    { header: 'Submitter email', key: 'submitterEmail', width: 30 },
    { header: 'EHR', key: 'ehr', width: 22 },
    { header: 'Champions', key: 'championCount', width: 12 },
    { header: 'TtT continuation attested', key: 'ttt', width: 24 },
    { header: 'Email confirmed', key: 'verified', width: 16 },
    { header: 'Submitted', key: 'submittedAt', width: 14 },
    { header: 'Last updated', key: 'updatedAt', width: 14 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const f of forms) {
    ws.addRow({
      hospital: f.hospital.name,
      initiative: f.initiativeCode,
      submitter: f.submitterName,
      submitterRole: f.submitterRole,
      submitterEmail: f.submitterEmail,
      // "Other…" alone tells a PM nothing; carry what they typed.
      ehr: f.ehr === 'Other…' && f.ehrOther ? `Other: ${f.ehrOther}` : (f.ehr ?? ''),
      championCount: f.champions.length,
      ttt: f.tttContinuationAttested ? 'Yes' : '',
      verified: f.verifiedAt ? 'Yes' : 'No',
      submittedAt: f.createdAt.slice(0, 10),
      updatedAt: f.updatedAt.slice(0, 10),
    });
  }

  const cs = wb.addWorksheet('Champions');
  cs.columns = [
    { header: 'Hospital', key: 'hospital', width: 38 },
    { header: 'Initiative', key: 'initiative', width: 12 },
    { header: 'Role', key: 'role', width: 20 },
    { header: 'Name', key: 'name', width: 26 },
    { header: 'Title', key: 'title', width: 30 },
    { header: 'Email', key: 'email', width: 32 },
    { header: 'Primary contact', key: 'primary', width: 16 },
    { header: 'REDCap access requested', key: 'redcap', width: 24 },
    { header: 'Dashboard access requested', key: 'dashboard', width: 26 },
  ];
  cs.getRow(1).font = { bold: true };
  for (const f of forms) {
    for (const c of f.champions) {
      cs.addRow({
        hospital: f.hospital.name,
        initiative: f.initiativeCode,
        role: roleLabel.get(c.role) ?? c.role,
        name: c.name,
        title: c.title,
        email: c.email,
        primary: c.isPrimary ? 'Yes' : '',
        redcap: c.redcapAccess ? 'Yes' : '',
        dashboard: c.dashboardAccess ? 'Yes' : '',
      });
    }
  }

  // The chase list, so it survives being mailed around as a spreadsheet.
  const os = wb.addWorksheet('Outstanding');
  os.columns = [
    { header: 'Initiative', key: 'initiative', width: 12 },
    { header: 'Hospital', key: 'hospital', width: 38 },
  ];
  os.getRow(1).font = { bold: true };
  for (const c of coverage) {
    for (const h of c.outstanding) {
      os.addRow({ initiative: c.initiativeCode, hospital: h.name });
    }
  }

  res
    .status(200)
    .setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    .setHeader(
      'Content-Disposition',
      `attachment; filename="cpcqc-${programYear}-enrollment-forms.xlsx"`,
    );
  await wb.xlsx.write(res);
  res.end();
});

export default router;
