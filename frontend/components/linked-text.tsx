'use client';

/**
 * Free text with its web addresses as links that open in a new tab, for QI
 * 1:1 notes and PDSA learnings. Only http(s) and www. addresses are linked.
 */
import { Fragment } from 'react';
import { ExternalLink } from 'lucide-react';
import { splitLinks } from '@/lib/links';

const LINK = 'break-all font-semibold text-cpcqc-purple underline underline-offset-2 hover:text-cpcqc-purple-dark';

export function LinkedText({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((r, i) =>
        r.href ? (
          <a key={i} href={r.href} target="_blank" rel="noopener noreferrer" className={LINK}>
            {r.text}
          </a>
        ) : (
          <Fragment key={i}>{r.text}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * The links typed into a text box, listed under it so they can be opened
 * while editing (a text box can't hold a clickable link).
 */
export function LinksIn({ text }: { text: string | undefined }) {
  const links = splitLinks(text ?? '').filter((r) => r.href);
  if (links.length === 0) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {links.map((r, i) => (
        <a
          key={i}
          href={r.href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex max-w-full items-center gap-1 break-all font-semibold text-cpcqc-purple hover:underline"
        >
          <ExternalLink size={12} className="shrink-0" aria-hidden />
          {r.text.replace(/^https?:\/\//i, '')}
        </a>
      ))}
    </p>
  );
}
