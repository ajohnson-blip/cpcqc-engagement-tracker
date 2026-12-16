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
}

export function buildQiNotesEmail(input: QiNotesEmailInput): {
  subject: string;
  text: string;
  html: string;
} {
  const initiative = initiativeShortName(input.initiativeName);
  const date = longDate(input.sessionDate);
  const notes = notesOf({ payload: input.payload });
  const aims = (Array.isArray(input.payload['aims']) ? (input.payload['aims'] as QiAim[]) : []).filter(
    (a) => !a.completedOn,
  );
  const next = typeof input.payload['nextSessionOn'] === 'string' ? (input.payload['nextSessionOn'] as string) : '';

  const subject = `${initiative} QI 1:1 notes: ${date}`;
  const intro = `Hello ${input.hospitalName} team,`;
  const lead = `Here are the notes from your ${initiative} QI 1:1 on ${date}.`;
  const testLine = (t: QiAim['tests'][number]) =>
    `${t.change} (${STAGE[t.stage] ?? t.stage}${t.decision ? `, ${DECISION[t.decision] ?? t.decision}` : ''})`;

  // Plain text
  const text: string[] = [intro, '', lead, ''];
  for (const n of notes) text.push(NOTE_LABELS[n.key], n.text, '');
  if (aims.length > 0) {
    text.push('Aims and PDSA tests');
    aims.forEach((a, i) => {
      text.push(`${i + 1}. ${a.statement}`);
      for (const t of a.tests) {
        text.push(`   - ${testLine(t)}${t.learning ? `: ${t.learning}` : ''}`);
      }
    });
    text.push('');
  }
  if (input.fileNames.length > 0) {
    text.push(`Files in the tracker: ${input.fileNames.join(', ')}`, '');
  }
  if (next) text.push(`Next 1:1: ${longDate(next)}`, '');
  text.push(
    `See these notes, your aims and any files in the CPCQC Engagement Tracker: ${input.trackerUrl}`,
    '',
    'Reply to this email with any questions.',
    '',
    input.senderName,
    'Colorado Perinatal Care Quality Collaborative',
  );

  // HTML
  const P = 'margin:0 0 12px;';
  const H = 'margin:18px 0 4px;font-size:15px;color:#5B2C83;';
  const html: string[] = [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#2D1A3F;max-width:640px;">`,
    `<p style="${P}">${escapeHtml(intro)}</p>`,
    `<p style="${P}">${escapeHtml(lead)}</p>`,
  ];
  for (const n of notes) {
    html.push(`<h3 style="${H}">${escapeHtml(NOTE_LABELS[n.key])}</h3>`, `<p style="${P}">${htmlText(n.text)}</p>`);
  }
  if (aims.length > 0) {
    html.push(`<h3 style="${H}">Aims and PDSA tests</h3>`, `<ol style="margin:0 0 12px;padding-left:22px;">`);
    for (const a of aims) {
      html.push(`<li style="margin-bottom:6px;"><strong>${htmlText(a.statement)}</strong>`);
      if (a.tests.length > 0) {
        html.push(`<ul style="margin:4px 0 0;padding-left:18px;">`);
        for (const t of a.tests) {
          html.push(
            `<li>${htmlText(testLine(t))}${t.learning ? `<br><span style="color:#6B5A7B;">${htmlText(t.learning)}</span>` : ''}</li>`,
          );
        }
        html.push('</ul>');
      }
      html.push('</li>');
    }
    html.push('</ol>');
  }
  if (input.fileNames.length > 0) {
    html.push(
      `<p style="${P}"><strong>Files in the tracker:</strong> ${input.fileNames.map(escapeHtml).join(', ')}</p>`,
    );
  }
  if (next) html.push(`<p style="${P}"><strong>Next 1:1:</strong> ${escapeHtml(longDate(next))}</p>`);
  html.push(
    `<p style="${P}"><a href="${escapeHtml(input.trackerUrl)}" style="color:#5B2C83;font-weight:bold;">See these notes, your aims and any files in the CPCQC Engagement Tracker</a></p>`,
    `<p style="${P}">Reply to this email with any questions.</p>`,
    `<p style="${P}">${escapeHtml(input.senderName)}<br>Colorado Perinatal Care Quality Collaborative</p>`,
    '</div>',
  );

  return { subject, text: text.join('\n'), html: html.join('\n') };
}

/** Whether a 1:1 has anything to send: notes, or open aims. */
export function hasNotesToSend(payload: Record<string, unknown>): boolean {
  const aims = Array.isArray(payload['aims']) ? (payload['aims'] as QiAim[]) : [];
  return notesOf({ payload }).length > 0 || aims.some((a) => !a.completedOn);
}
