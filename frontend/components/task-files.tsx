'use client';

/**
 * Files on a QI 1:1: handouts (PDF) and data snapshots (PNG, JPG), up to
 * 10 MB each. Anyone who can see the 1:1 can add and open them; a file can be
 * removed by whoever added it, or by CPCQC staff. A file saves as soon as it
 * is added, apart from the window's Save button.
 */

import { useRef, useState } from 'react';
import { FileText, Image as ImageIcon, Paperclip, Trash2 } from 'lucide-react';
import { ApiError, apiFetch, api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { fmtDate } from '@/lib/format';
import type { TaskAttachment, TaskRow } from '@/lib/types';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 10;
const TYPES = ['application/pdf', 'image/png', 'image/jpeg'];

export function fileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Open a file in a new tab. The tab opens on the click, so pop-up blockers allow it. */
export async function openTaskFile(taskId: string, file: TaskAttachment): Promise<void> {
  const tab = window.open('', '_blank');
  try {
    const res = await apiFetch(`/tasks/${taskId}/attachments/${file.id}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const url = URL.createObjectURL(await res.blob());
    if (tab) {
      tab.location.href = url;
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = file.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch {
    tab?.close();
    window.alert('Could not open the file. Please try again.');
  }
}

/** A file's name as a button that opens it, with its size. */
export function FileLink({ taskId, file }: { taskId: string; file: TaskAttachment }) {
  const Icon = file.contentType === 'application/pdf' ? FileText : ImageIcon;
  return (
    <button
      type="button"
      onClick={() => void openTaskFile(taskId, file)}
      className="inline-flex max-w-full items-center gap-1.5 text-left text-sm font-semibold text-cpcqc-purple hover:underline"
    >
      <Icon size={14} className="shrink-0" aria-hidden />
      <span className="break-all">{file.fileName}</span>
      <span className="shrink-0 font-normal text-cpcqc-purple-dark/50">{fileSize(file.sizeBytes)}</span>
    </button>
  );
}

interface Props {
  task: TaskRow;
  /** Called with the new list after a file is added or removed. */
  onChange?: (files: TaskAttachment[]) => void;
}

export function TaskFiles({ task, onChange }: Props) {
  const { user } = useAuth();
  const isStaff = user?.role === 'cpcqc_staff' || user?.role === 'cpcqc_admin';
  const [files, setFiles] = useState<TaskAttachment[]>(task.attachments ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const update = (next: TaskAttachment[]) => {
    setFiles(next);
    onChange?.(next);
  };

  async function add(file: File) {
    setError(null);
    if (!TYPES.includes(file.type) && !/\.(pdf|png|jpe?g)$/i.test(file.name)) {
      setError('Only PDF, PNG and JPG files can be attached.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(`${file.name} is ${fileSize(file.size)}. Files can be up to 10 MB.`);
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch(`/tasks/${task.id}/attachments?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      const data = (await res.json().catch(() => ({}))) as {
        attachment?: TaskAttachment;
        error?: { message?: string };
      };
      if (!res.ok || !data.attachment) {
        throw new Error(
          res.status === 413 ? 'Files can be up to 10 MB.' : (data.error?.message ?? 'Could not add the file.'),
        );
      }
      update([...files, data.attachment]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the file.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function remove(file: TaskAttachment) {
    if (!window.confirm(`Remove ${file.fileName} from this 1:1?`)) return;
    setError(null);
    try {
      await api.del(`/tasks/${task.id}/attachments/${file.id}`);
      update(files.filter((f) => f.id !== file.id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove the file.');
    }
  }

  return (
    <section className="space-y-2">
      <h3 className="font-rounded text-base font-extrabold text-cpcqc-purple-dark">Files</h3>
      {files.length > 0 ? (
        <ul className="space-y-1.5">
          {files.map((f) => (
            <li key={f.id} className="flex items-start justify-between gap-2 rounded-lg bg-cpcqc-cream-dark/30 px-3 py-2">
              <span className="min-w-0">
                <FileLink taskId={task.id} file={f} />
                <span className="block text-xs text-cpcqc-purple-dark/60">
                  Added {fmtDate(f.createdAt)}
                  {f.uploadedByName ? ` by ${f.uploadedByName}` : ''}
                </span>
              </span>
              {(isStaff || f.uploadedBy === user?.userId) && (
                <button
                  type="button"
                  onClick={() => void remove(f)}
                  className="shrink-0 rounded-full p-1.5 text-cpcqc-purple-dark/50 hover:bg-cpcqc-pink-dark/10 hover:text-cpcqc-pink-dark"
                  aria-label={`Remove ${f.fileName}`}
                >
                  <Trash2 size={14} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-cpcqc-purple-dark/60">No files yet.</p>
      )}
      {files.length < MAX_FILES && (
        <div>
          <input
            ref={input}
            type="file"
            accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg"
            className="sr-only"
            id={`task-file-${task.id}`}
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void add(f);
            }}
          />
          <label
            htmlFor={`task-file-${task.id}`}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-full border border-cpcqc-purple-dark/20 px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark hover:bg-cpcqc-purple-dark/5 ${busy ? 'pointer-events-none opacity-50' : ''}`}
          >
            <Paperclip size={13} aria-hidden /> {busy ? 'Adding…' : 'Add a file'}
          </label>
          <p className="mt-1 text-xs text-cpcqc-purple-dark/60">
            PDF, PNG or JPG, up to 10 MB. No patient-level information.
            {isStaff && ' For data, point teams to Power BI; a snapshot is fine here.'}
          </p>
        </div>
      )}
      {error && <p className="text-xs text-cpcqc-pink-dark">{error}</p>}
    </section>
  );
}
