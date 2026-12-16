/**
 * What may be attached to a QI 1:1, decided from the file itself. Pure, so it
 * is testable without a database.
 */

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_TASK = 10;

export type AttachmentType = 'application/pdf' | 'image/png' | 'image/jpeg';

const EXTENSION: Record<AttachmentType, string> = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
};

/** What a file is, from its first bytes; null for anything else. */
export function detectAttachmentType(bytes: Buffer): AttachmentType | null {
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}

/**
 * A safe display name: no folders, no control characters, at most 120
 * characters, ending in the extension its type calls for.
 */
export function cleanFileName(raw: string, type: AttachmentType): string {
  const base = (raw.split(/[\\/]/).pop() ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"<>|*?]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const ext = EXTENSION[type];
  const hasExt =
    type === 'image/jpeg' ? /\.(jpe?g)$/i.test(base) : base.toLowerCase().endsWith(ext);
  const stem = (hasExt ? base.replace(/\.[^.]+$/, '') : base).slice(0, 120 - ext.length).trim();
  const keptExt = hasExt ? base.slice(base.lastIndexOf('.')).toLowerCase() : ext;
  return `${stem || 'file'}${keptExt}`;
}
