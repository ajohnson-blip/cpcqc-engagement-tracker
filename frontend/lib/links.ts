/**
 * Web addresses in free text (QI 1:1 notes, PDSA learnings), so the page can
 * make them clickable. Mirrors the backend's src/utils/links.ts, which the
 * notes email and the end-of-year PDF use.
 *
 * Only http(s) and bare "www." addresses become links, never other schemes.
 * Punctuation that ends a sentence ("see https://x.org.") stays outside.
 */

export interface TextRun {
  text: string;
  /** Set when the run is a web address. */
  href?: string;
}

const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const TRAILING = /[.,;:!?'"\]]+$/;

/** Drop trailing punctuation, and a closing bracket the address didn't open. */
function trimAddress(raw: string): string {
  let url = raw.replace(TRAILING, '');
  while (url.endsWith(')') && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) {
    url = url.slice(0, -1).replace(TRAILING, '');
  }
  return url;
}

export function splitLinks(text: string): TextRun[] {
  const runs: TextRun[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_PATTERN)) {
    const url = trimAddress(m[0]);
    if (!url || /^(https?:\/\/|www\.)$/i.test(url)) continue;
    const start = m.index ?? 0;
    if (start > last) runs.push({ text: text.slice(last, start) });
    runs.push({ text: url, href: /^www\./i.test(url) ? `https://${url}` : url });
    last = start + url.length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs;
}
