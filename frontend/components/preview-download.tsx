'use client';

import { Download } from 'lucide-react';
import { previewCsv, previewFileName, type PreviewProgram } from '@/lib/preview-csv';

/**
 * Saves the preview on screen as a spreadsheet (CSV): one row per hospital and
 * period, with what the sync decided and why. Nothing is re-read; the file is
 * exactly the preview being reviewed.
 */
export function PreviewDownload({
  program,
  result,
}: {
  program: PreviewProgram;
  result: Parameters<typeof previewCsv>[1];
}) {
  function download() {
    const blob = new Blob([previewCsv(program, result)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = previewFileName(program, result);
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoked on the next tick: some browsers cancel a download whose URL is
    // revoked in the same task as the click.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="mt-2 flex justify-end">
      <button
        type="button"
        onClick={download}
        disabled={result.rows.length === 0}
        className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide text-cpcqc-purple hover:bg-cpcqc-purple/5 disabled:opacity-40"
      >
        <Download size={13} aria-hidden /> Download preview (.csv)
      </button>
    </div>
  );
}
