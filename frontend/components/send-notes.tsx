'use client';

/**
 * Emailing a QI 1:1's notes to the hospital team, from the staff 1:1 window:
 * tick the box, choose who gets it from the hospital's contacts for the
 * initiative (all ticked to start), and the notes go once they are saved.
 * One email to the team, with the sender copied and replies coming to them.
 */

import { useEffect, useState } from 'react';
import { Mail } from 'lucide-react';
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

export async function sendNotes(
  taskId: string,
  recipientIds: string[],
): Promise<{ notesSent: QiNotesSent } | { error: string }> {
  if (recipientIds.length === 0) return { error: 'Pick at least one person.' };
  try {
    return await api.post<{ notesSent: QiNotesSent }>(`/tasks/${taskId}/advising/send`, { recipientIds });
  } catch (err) {
    return { error: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.' };
  }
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
          Email these notes to the team when I save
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
            One email to everyone ticked, with you copied; replies come to you. It holds the housekeeping, notes,
            open aims and next 1:1, lists any files, and links to the tracker, where the files stay.
          </p>
        </div>
      )}
    </section>
  );
}
