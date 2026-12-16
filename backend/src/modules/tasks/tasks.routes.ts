import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { requireAuth } from '@/middleware/auth.js';
import {
  getCarriedOverAims,
  getQiYearSummary,
  getTaskInstance,
  listTasksForEnrollment,
  manageTask,
  setTaskNote,
  updateAdvisingContent,
} from './tasks.service.js';
import { renderQiSummaryPdf } from './qi-summary-pdf.js';
import {
  MAX_ATTACHMENT_BYTES,
  addAttachment,
  getAttachment,
  removeAttachment,
} from './task-attachments.js';
import { listNoteRecipients, previewQiNotes, sendQiNotes } from './qi-notes-email.js';
import { MAX_OPENING_LENGTH, MAX_SUBJECT_LENGTH } from './qi-notes-content.js';

const router = Router();

router.get('/enrollment/:enrollmentId', requireAuth, async (req, res) => {
  const enrollmentId = z.string().uuid().parse(req.params.enrollmentId);
  const query = z
    .object({
      programYear: z.coerce.number().int().min(2025).max(2100).optional(),
      status: z.enum(['not_started', 'current_activities', 'complete', 'needs_revision']).optional(),
    })
    .parse(req.query);
  const tasks = await listTasksForEnrollment(
    { enrollmentId, programYear: query.programYear, status: query.status },
    req.auth!,
  );
  res.json({ tasks });
});

// The end-of-year QI summary PDF, offered from the year's Q4 1:1.
router.get('/enrollment/:enrollmentId/qi-summary', requireAuth, async (req, res) => {
  const enrollmentId = z.string().uuid().parse(req.params.enrollmentId);
  const { year } = z
    .object({ year: z.coerce.number().int().min(2025).max(2100) })
    .parse(req.query);
  const data = await getQiYearSummary(enrollmentId, year, req.auth!);
  const pdf = await renderQiSummaryPdf(data);
  const filename = `QI-summary-${year}-${data.initiativeCode}-${data.hospitalName}`.replace(
    /[^A-Za-z0-9_.-]/g,
    '_',
  );
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
  res.setHeader('Content-Type', 'application/pdf');
  res.send(pdf);
});

// The open aims a re-enrolled team's first 1:1 starts from: its latest from
// the earlier enrollment in the same initiative.
router.get('/enrollment/:enrollmentId/carried-aims', requireAuth, async (req, res) => {
  const enrollmentId = z.string().uuid().parse(req.params.enrollmentId);
  res.json({ carried: await getCarriedOverAims(enrollmentId, req.auth!) });
});

router.get('/:id', requireAuth, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const task = await getTaskInstance(id, req.auth!);
  res.json({ task });
});

router.post('/:id/manage', requireAuth, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const updated = await manageTask(id, req.body, req.auth!);
  res.json({ task: updated });
});

// Note-only update — available to hospital users (on their hospital's tasks)
// and CPCQC staff. `staffNote` is required: a string saves, `null` clears.
// Separate from /manage so the permission story is unambiguous — task status,
// outcome, and per-type payload are staff-only via /manage.
router.patch('/:id/note', requireAuth, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const body = z
    .object({
      staffNote: z.string().max(5000).nullable(),
    })
    .parse(req.body);
  const updated = await setTaskNote(id, body.staffNote, req.auth!);
  res.json({ task: updated });
});

// QI 1:1 call notes and aims — hospital users (their hospital's 1:1s) and
// CPCQC staff. Attendance and the session's own details stay on /manage.
router.patch('/:id/advising', requireAuth, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const updated = await updateAdvisingContent(id, req.body, req.auth!);
  res.json({ task: updated });
});

// ---- Files on a QI 1:1 (PDF, PNG, JPG; up to 10 MB) ----

// The file's bytes are the body; its name comes in ?name=. A little headroom
// over the limit so a file just over 10 MB gets the friendly message.
const rawFileBody: RequestHandler = express.raw({
  type: () => true,
  limit: MAX_ATTACHMENT_BYTES + 64 * 1024,
});

router.post('/:id/attachments', requireAuth, rawFileBody, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { name } = z.object({ name: z.string().max(500).default('file') }).parse(req.query);
  const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const attachment = await addAttachment(id, bytes, name, req.auth!);
  res.status(201).json({ attachment });
});

router.get('/:id/attachments/:attachmentId', requireAuth, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const attachmentId = z.string().uuid().parse(req.params.attachmentId);
  const file = await getAttachment(id, attachmentId, req.auth!);
  const ascii = file.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.setHeader('Content-Type', file.contentType);
  res.setHeader(
    'Content-Disposition',
    `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.send(file.data);
});

router.delete('/:id/attachments/:attachmentId', requireAuth, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const attachmentId = z.string().uuid().parse(req.params.attachmentId);
  await removeAttachment(id, attachmentId, req.auth!);
  res.status(204).end();
});

// ---- Emailing a 1:1's notes to the hospital team (CPCQC staff) ----

router.get('/:id/advising/recipients', requireAuth, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  res.json(await listNoteRecipients(id, req.auth!));
});

const notesEmailSchema = z.object({
  recipientIds: z.array(z.string().uuid()).min(1).max(40),
  subject: z.string().max(MAX_SUBJECT_LENGTH).optional(),
  opening: z.string().max(MAX_OPENING_LENGTH).optional(),
});

// The email as it would go; sends nothing.
router.post('/:id/advising/preview', requireAuth, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { recipientIds, subject, opening } = notesEmailSchema.parse(req.body);
  res.json(await previewQiNotes(id, recipientIds, { subject, opening }, req.auth!));
});

router.post('/:id/advising/send', requireAuth, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { recipientIds, subject, opening } = notesEmailSchema.parse(req.body);
  const notesSent = await sendQiNotes(id, recipientIds, { subject, opening }, req.auth!);
  res.json({ notesSent });
});

export default router;
