'use client';

/**
 * Emailing a QI 1:1's notes to the hospital team, from the staff 1:1 window:
 * tick the box and choose who gets it from the hospital's contacts for the
 * initiative (all ticked to start). Saving the 1:1 then shows the email as it
 * will go, with its subject and opening open to change, and nothing is sent
 * until the advisor presses Send. One email to the team, with the sender
 * copied and replies coming to them.
 */

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Mail, Send } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import type { QiNotesSent } from '@/lib/types';

interface Recipient {
  id: string;
  name: string;
  role: string | null;
  email: string;
}

export interface SendNotesState {
  send: boolean;
  recipientIds: string[];
}

export interface NotesWording {
  subject?: string;
  opening?: string;
}

export async function sendNotes(
  taskId: string,
  recipientIds: string[],
  wording: NotesWording = {},
): Promise<{ notesSent: QiNotesSent } | { error: string }> {
  if (recipientIds.length === 0) return { error: 'Pick at least one person.' };
  try {
    return await api.post<{ notesSent: QiNotesSent }>(`/tasks/${taskId}/advising/send`, { recipientIds, ...wording });
  } catch (err) {
    return { error: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.' };
  }
}

interface NotesPreview {
  subject: string;
  opening: string;
  html: string;
  to: { name: string; email: string }[];
  cc: string | null;
}

/**
 * The email as it will go, after the 1:1 is saved. The subject and opening
 * can be changed here; the notes come from the saved 1:1, so the tracker and
 * the email say the same thing (Back to change them).
 */
export function NotesEmailPreview({
  taskId,
  recipientIds,
  onBack,
  onSent,
  onSkip,
}: {
  taskId: string;
  recipientIds: string[];
  onBack: () => void;
  onSent: (notesSent: QiNotesSent) => void;
  onSkip: () => void;
}) {
  const [subject, setSubject] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [preview, setPreview] = useState<NotesPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [frameHeight, setFrameHeight] = useState(480);
  const shown = useRef<string>('');

  // First load: the standard wording, to start the boxes from.
  useEffect(() => {
    let live = true;
    api
      .post<NotesPreview>(`/tasks/${taskId}/advising/preview`, { recipientIds })
      .then((p) => {
        if (!live) return;
        shown.current = JSON.stringify([p.subject, p.opening]);
        setPreview(p);
        setSubject(p.subject);
        setOpening(p.opening);
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Could not show the email.'));
    return () => {
      live = false;
    };
  }, [taskId, recipientIds]);

  // Then redraw the email as the advisor types, a moment after they stop.
  useEffect(() => {
    if (subject === null || opening === null) return;
    const key = JSON.stringify([subject, opening]);
    if (key === shown.current) return;
    const timer = setTimeout(() => {
      api
        .post<NotesPreview>(`/tasks/${taskId}/advising/preview`, { recipientIds, subject, opening })
        .then((p) => {
          shown.current = key;
          setPreview(p);
          setError(null);
        })
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not show the email.'));
    }, 400);
    return () => clearTimeout(timer);
  }, [taskId, recipientIds, subject, opening]);

  async function send() {
    setSending(true);
    setError(null);
    const res = await sendNotes(taskId, recipientIds, { subject: subject ?? '', opening: opening ?? '' });
    setSending(false);
    if ('error' in res) setError(res.error);
    else onSent(res.notesSent);
  }

  return (
    <div className="space-y-4">
      <p className="rounded-lg bg-cpcqc-teal/15 px-3 py-2 text-sm text-cpcqc-purple-dark">
        The 1:1 is saved. Check the email below, change the subject or opening if you like, then send it. Nothing goes
        out until you press Send.
      </p>

      {preview && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm text-cpcqc-purple-dark">
          <dt className="font-semibold">To</dt>
          <dd className="min-w-0">
            {preview.to.map((r) => (
              <span key={r.email} className="mr-3 inline-block">
                {r.name} <span className="text-cpcqc-purple-dark/60">&lt;{r.email}&gt;</span>
              </span>
            ))}
          </dd>
          {preview.cc && (
            <>
              <dt className="font-semibold">Cc</dt>
              <dd className="break-all">
                {preview.cc} <span className="text-cpcqc-purple-dark/60">(you; replies come to you)</span>
              </dd>
            </>
          )}
        </dl>
      )}

      <label className="block">
        <span className="mb-1 block text-sm font-semibold text-cpcqc-purple-dark">Subject</span>
        <input
          type="text"
          maxLength={200}
          value={subject ?? ''}
          disabled={subject === null}
          onChange={(e) => setSubject(e.target.value)}
          className="modal-input"
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold text-cpcqc-purple-dark">Opening</span>
        <textarea
          rows={4}
          maxLength={4000}
          value={opening ?? ''}
          disabled={opening === null}
          onChange={(e) => setOpening(e.target.value)}
          className="modal-input"
        />
        <span className="mt-1 block text-xs text-cpcqc-purple-dark/60">
          The greeting and anything you want to say before the notes. Leave a blank line between paragraphs.
          To change the notes themselves, go back to the 1:1, so the tracker says the same.
        </span>
      </label>

      <div>
        <span className="mb-1 block text-sm font-semibold text-cpcqc-purple-dark">The email</span>
        {preview ? (
          <iframe
            title="Email preview"
            srcDoc={`<base target="_blank">${preview.html}`}
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            onLoad={(e) => {
              const doc = e.currentTarget.contentDocument;
              if (doc) setFrameHeight(Math.min(Math.max(doc.documentElement.scrollHeight + 8, 200), 1800));
            }}
            style={{ height: frameHeight }}
            className="w-full rounded-lg border border-cpcqc-purple-dark/15"
          />
        ) : (
          !error && <p className="text-sm text-cpcqc-purple-dark/60">Loading the email…</p>
        )}
      </div>

      {error && (
        <p className="rounded-lg bg-cpcqc-pink-dark/10 px-3 py-2 text-sm text-cpcqc-pink-dark">{error}</p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <button
          type="button"
          onClick={onBack}
          disabled={sending}
          className="inline-flex items-center gap-1.5 rounded-full border border-cpcqc-purple-dark/20 px-4 py-2 font-rounded text-sm font-bold uppercase tracking-wide text-cpcqc-purple-dark hover:bg-cpcqc-purple-dark/5"
        >
          <ArrowLeft size={14} aria-hidden /> Back to the notes
        </button>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onSkip}
            disabled={sending}
            className="rounded-full border border-cpcqc-purple-dark/20 px-4 py-2 font-rounded text-sm font-bold uppercase tracking-wide text-cpcqc-purple-dark hover:bg-cpcqc-purple-dark/5"
          >
            Don&apos;t send
          </button>
          <button
            type="button"
            onClick={send}
            disabled={sending || !preview}
            className="inline-flex items-center gap-1.5 rounded-full bg-cpcqc-purple px-5 py-2 font-rounded text-sm font-bold uppercase tracking-wide text-white hover:bg-cpcqc-purple/90 disabled:opacity-60"
          >
            <Send size={14} aria-hidden /> {sending ? 'Sending…' : 'Send email'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SendNotesChoice({
  taskId,
  value,
  onChange,
}: {
  taskId: string;
  value: SendNotesState;
  onChange: (next: SendNotesState) => void;
}) {
  const [recipients, setRecipients] = useState<Recipient[] | null>(null);
  const [lastSent, setLastSent] = useState<QiNotesSent | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .get<{ recipients: Recipient[]; lastSent: QiNotesSent | null }>(`/tasks/${taskId}/advising/recipients`)
      .then((r) => {
        if (!live) return;
        setRecipients(r.recipients);
        setLastSent(r.lastSent);
      })
      .catch(() => live && setError('Could not load the hospital’s contacts.'));
    return () => {
      live = false;
    };
  }, [taskId]);

  const toggleSend = (send: boolean) =>
    onChange({ send, recipientIds: send ? (recipients ?? []).map((r) => r.id) : [] });
  const toggleOne = (id: string) =>
    onChange({
      ...value,
      recipientIds: value.recipientIds.includes(id)
        ? value.recipientIds.filter((x) => x !== id)
        : [...value.recipientIds, id],
    });

  return (
    <section className="rounded-xl border border-cpcqc-purple-dark/15 p-3">
      <label className="flex items-start gap-2 text-sm font-semibold text-cpcqc-purple-dark">
        <input
          type="checkbox"
          checked={value.send}
          disabled={!recipients || recipients.length === 0}
          onChange={(e) => toggleSend(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          <Mail size={14} className="mr-1 inline align-[-2px]" aria-hidden />
          Email these notes to the team
          {lastSent && (
            <span className="block text-xs font-normal text-cpcqc-purple-dark/60">
              Last emailed {fmtDate(lastSent.at)} to {lastSent.count} {lastSent.count === 1 ? 'person' : 'people'} by{' '}
              {lastSent.byName}
            </span>
          )}
        </span>
      </label>

      {error && <p className="mt-2 text-xs text-cpcqc-pink-dark">{error}</p>}
      {recipients && recipients.length === 0 && (
        <p className="mt-2 text-xs text-cpcqc-purple-dark/65">
          No one on this hospital’s team for the initiative has an email in the tracker yet.
        </p>
      )}

      {value.send && recipients && recipients.length > 0 && (
        <div className="mt-3 space-y-2">
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {recipients.map((r) => (
              <li key={r.id}>
                <label className="flex items-start gap-2 text-sm text-cpcqc-purple-dark">
                  <input
                    type="checkbox"
                    checked={value.recipientIds.includes(r.id)}
                    onChange={() => toggleOne(r.id)}
                    className="mt-0.5"
                  />
                  <span className="min-w-0">
                    {r.name}
                    <span className="block break-all text-xs text-cpcqc-purple-dark/60">
                      {[r.role, r.email].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="text-xs text-cpcqc-purple-dark/60">
            When you save, you&apos;ll see the email first and can change its subject and opening. One email to
            everyone ticked, with you copied; replies come to you. It holds the housekeeping, notes, open aims and next
            1:1, lists any files, and links to the tracker, where the files stay.
          </p>
        </div>
      )}
    </section>
  );
}
