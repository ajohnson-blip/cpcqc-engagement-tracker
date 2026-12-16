/**
 * The email that sends a hospital team its QI 1:1 notes. Pure, so it is
 * testable without a database; qi-notes-email.ts sends it.
 */
import { splitLinks } from '../../utils/links.js';
import { NOTE_LABELS, notesOf, type QiAim } from './qi-advising.js';

const STAGE: Record<string, string> = { plan: 'Plan', do: 'Do', study: 'Study', act: 'Act' };
const DECISION: Record<string, string> = { adopt: 'Adopt', adapt: 'Adapt', abandon: 'Abandon' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-12-16" → "December 16, 2026". */
export function longDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${d}, ${y}`;
}

/** "SPARK: Postpartum Discharge Transitions" → "SPARK"; "Turning the Tide: …" → "Turning the Tide". */
export function initiativeShortName(name: string): string {
  return name.split(':')[0]!.trim();
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Escaped HTML with web addresses as links and line breaks kept. */
function htmlText(text: string): string {
  return splitLinks(text)
    .map((r) =>
      r.href
        ? `<a href="${escapeHtml(r.href)}" style="color:#5B2C83;">${escapeHtml(r.text)}</a>`
        : escapeHtml(r.text),
    )
    .join('')
    .replace(/\n/g, '<br>');
}

export interface QiNotesEmailInput {
  hospitalName: string;
  initiativeName: string;
  payload: Record<string, unknown>;
  /** The date the 1:1 was held, else today. */
  sessionDate: string;
  fileNames: string[];
  trackerUrl: string;
  senderName: string;
  /** The advisor's own subject line; blank means the standard one. */
  subject?: string;
  /** The advisor's own opening (greeting and message); blank means the standard one. */
  opening?: string;
}

export const MAX_SUBJECT_LENGTH = 200;
export const MAX_OPENING_LENGTH = 4000;

/** The subject and opening an email starts with, before the advisor edits them. */
export function standardWording(input: Pick<QiNotesEmailInput, 'hospitalName' | 'initiativeName' | 'sessionDate'>): {
  subject: string;
  opening: string;
} {
  const initiative = initiativeShortName(input.initiativeName);
  const date = longDate(input.sessionDate);
  return {
    subject: `${initiative} QI 1:1 notes: ${date}`,
    opening: `Hello ${input.hospitalName} team,\n\nHere are the notes from your ${initiative} QI 1:1 on ${date}.`,
  };
}

// Brand colors, from the tracker's palette; body text darker for reading.
const C = {
  purple: '#6B529B',
  muted: '#6A6587',
  text: '#3B3551',
  pink: '#CE7672',
  cream: '#FAF6EE',
  creamDark: '#F1EAD9',
  pill: '#EEE9F6',
};

export function buildQiNotesEmail(input: QiNotesEmailInput): {
  subject: string;
  opening: string;
  text: string;
  html: string;
} {
  const initiative = initiativeShortName(input.initiativeName);
  const date = longDate(input.sessionDate);
  const standard = standardWording(input);
  const subject = input.subject?.trim().replace(/\s+/g, ' ') || standard.subject;
  const opening = input.opening?.trim() || standard.opening;
  const notes = notesOf({ payload: input.payload });
  const aims = (Array.isArray(input.payload['aims']) ? (input.payload['aims'] as QiAim[]) : []).filter(
    (a) => !a.completedOn,
  );
  const next = typeof input.payload['nextSessionOn'] === 'string' ? (input.payload['nextSessionOn'] as string) : '';
  const stageOf = (t: QiAim['tests'][number]) =>
    `${STAGE[t.stage] ?? t.stage}${t.decision ? `, ${DECISION[t.decision] ?? t.decision}` : ''}`;

  // ---- Plain text, for mail programs that don't show HTML ----
  const text: string[] = [opening, ''];
  for (const n of notes) text.push(NOTE_LABELS[n.key].toUpperCase(), n.text, '');
  if (aims.length > 0) {
    text.push('AIMS AND PDSA TESTS');
    aims.forEach((a, i) => {
      text.push(`Aim ${i + 1}: ${a.statement}`);
      for (const t of a.tests) {
        text.push(`   - ${t.change} (${stageOf(t)})${t.learning ? `: ${t.learning}` : ''}`);
      }
    });
    text.push('');
  }
  if (next) text.push(`NEXT 1:1: ${longDate(next)}`, '');
  if (input.fileNames.length > 0) {
    text.push('FILES IN THE TRACKER', ...input.fileNames.map((f) => `   - ${f}`), '');
  }
  text.push(
    `Open your notes, aims and files in the CPCQC Engagement Tracker: ${input.trackerUrl}`,
    '',
    'Reply to this email with any questions.',
    '',
    input.senderName,
    'Colorado Perinatal Care Quality Collaborative',
  );

  // ---- HTML: tables and inline styles, which mail programs handle best ----
  const P = `margin:0 0 12px;`;
  const H2 = `margin:24px 0 8px;padding-bottom:6px;border-bottom:2px solid ${C.creamDark};font-size:16px;line-height:1.3;color:${C.purple};`;
  const para = (t: string) => `<p style="${P}">${htmlText(t)}</p>`;
  const paragraphs = (t: string) =>
    t
      .split(/\n\s*\n/)
      .map((chunk) => para(chunk.trim()))
      .join('\n');

  const body: string[] = [paragraphs(opening)];
  for (const n of notes) {
    body.push(`<h2 style="${H2}">${escapeHtml(NOTE_LABELS[n.key])}</h2>`, paragraphs(n.text));
  }
  if (aims.length > 0) {
    body.push(`<h2 style="${H2}">Aims and PDSA tests</h2>`);
    aims.forEach((a, i) => {
      const tests = a.tests
        .map(
          (t) =>
            `<tr><td style="padding:6px 0 0;vertical-align:top;width:1%;white-space:nowrap;">` +
            `<span style="display:inline-block;padding:2px 9px;border-radius:10px;background:${C.pill};color:${C.purple};font-size:12px;font-weight:bold;">${escapeHtml(stageOf(t))}</span></td>` +
            `<td style="padding:6px 0 0 10px;vertical-align:top;font-size:14px;">${htmlText(t.change)}` +
            (t.learning ? `<br><span style="color:${C.muted};">${htmlText(t.learning)}</span>` : '') +
            `</td></tr>`,
        )
        .join('');
      body.push(
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 10px;background:${C.cream};border-radius:8px;">` +
          `<tr><td style="padding:12px 14px;">` +
          `<p style="margin:0;font-weight:bold;">Aim ${i + 1}: ${htmlText(a.statement)}</p>` +
          (tests
            ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:2px;">${tests}</table>`
            : `<p style="margin:4px 0 0;font-size:14px;color:${C.muted};">No PDSA tests yet.</p>`) +
          `</td></tr></table>`,
      );
    });
  }
  if (next) {
    body.push(`<h2 style="${H2}">Next 1:1</h2>`, `<p style="${P}"><strong>${escapeHtml(longDate(next))}</strong></p>`);
  }
  if (input.fileNames.length > 0) {
    body.push(
      `<h2 style="${H2}">Files in the tracker</h2>`,
      `<ul style="margin:0 0 12px;padding-left:20px;">${input.fileNames.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>`,
    );
  }
  body.push(
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 20px;"><tr>` +
      `<td style="border-radius:22px;background:${C.purple};">` +
      `<a href="${escapeHtml(input.trackerUrl)}" style="display:inline-block;padding:11px 22px;font-size:14px;font-weight:bold;color:#FFFFFF;text-decoration:none;">Open your notes in the tracker</a>` +
      `</td></tr></table>`,
    `<p style="${P}">Reply to this email with any questions.</p>`,
    `<p style="margin:0;">${escapeHtml(input.senderName)}<br><span style="color:${C.muted};">Colorado Perinatal Care Quality Collaborative</span></p>`,
  );

  const html = [
    `<div style="margin:0;padding:24px 12px;background:${C.cream};">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:640px;margin:0 auto;background:#FFFFFF;border-radius:12px;font-family:Arial,Helvetica,sans-serif;color:${C.text};">`,
    `<tr><td style="height:6px;line-height:6px;font-size:0;background:${C.pink};border-radius:12px 12px 0 0;">&nbsp;</td></tr>`,
    `<tr><td style="padding:24px 32px 6px;">`,
    `<p style="margin:0;font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:${C.muted};">Colorado Perinatal Care Quality Collaborative</p>`,
    `<h1 style="margin:8px 0 4px;font-size:22px;line-height:1.3;color:${C.purple};">${escapeHtml(initiative)} QI 1:1 notes</h1>`,
    `<p style="margin:0;font-size:14px;color:${C.muted};">${escapeHtml(input.hospitalName)} &middot; ${escapeHtml(date)}</p>`,
    `</td></tr>`,
    `<tr><td style="padding:18px 32px 30px;font-size:15px;line-height:1.55;">`,
    ...body,
    `</td></tr>`,
    `</table>`,
    `<p style="max-width:640px;margin:14px auto 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:${C.muted};text-align:center;">Sent from the CPCQC Engagement Tracker to the ${escapeHtml(input.hospitalName)} ${escapeHtml(initiative)} team.</p>`,
    `</div>`,
  ].join('\n');

  return { subject, opening, text: text.join('\n'), html };
}

/** Whether a 1:1 has anything to send: notes, or open aims. */
export function hasNotesToSend(payload: Record<string, unknown>): boolean {
  const aims = Array.isArray(payload['aims']) ? (payload['aims'] as QiAim[]) : [];
  return notesOf({ payload }).length > 0 || aims.some((a) => !a.completedOn);
}
