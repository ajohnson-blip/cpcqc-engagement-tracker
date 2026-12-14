import { ExternalLink } from 'lucide-react';
import { fmtDate } from '@/lib/format';
import { INITIATIVES_CALENDAR as CAL } from '@/lib/initiatives-calendar';

/**
 * CPCQC's initiatives calendar for the year: meeting dates and deadlines for
 * every initiative, as text and as the published calendar image.
 */
export default function PortalCalendarPage() {
  return (
    <div>
      <header className="mb-8">
        <h1 className="font-rounded text-3xl font-extrabold text-cpcqc-purple-dark sm:text-4xl">
          {CAL.year} Initiatives Calendar
        </h1>
        <p className="mt-1 max-w-2xl text-cpcqc-purple-dark/70">
          Meeting dates and deadlines for every CPCQC initiative in {CAL.year}. Your tasks in this
          tracker carry the same due dates.
        </p>
      </header>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {CAL.groups.map((g) => (
          <section
            key={g.key}
            aria-labelledby={`cal-${g.key}`}
            className="rounded-2xl bg-white p-5 shadow-card ring-1 ring-cpcqc-purple-dark/5"
          >
            <h2 id={`cal-${g.key}`} className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
              {g.label}
            </h2>
            {g.note && <p className="mt-0.5 text-sm text-cpcqc-purple-dark/70">{g.note}</p>}
            <ul className="mt-3 flex flex-wrap gap-2">
              {g.dates.map((d) => (
                <li
                  key={d}
                  className="rounded-full bg-cpcqc-cream-dark/40 px-3 py-1 text-sm font-semibold text-cpcqc-purple-dark"
                >
                  {fmtDate(d, 'EEE, MMM d')}
                </li>
              ))}
            </ul>
          </section>
        ))}
        <section
          aria-labelledby="cal-dec-data"
          className="rounded-2xl bg-white p-5 shadow-card ring-1 ring-cpcqc-purple-dark/5"
        >
          <h2 id="cal-dec-data" className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
            December {CAL.year - 1} data
          </h2>
          <p className="mt-0.5 text-sm text-cpcqc-purple-dark/70">
            Due in January for the {CAL.year - 1} cohorts, by initiative.
          </p>
          <ul className="mt-3 space-y-1 text-sm text-cpcqc-purple-dark">
            {CAL.december2026.map((r) => (
              <li key={r.label} className="flex justify-between gap-3">
                <span>{r.label}</span>
                <span className="font-semibold">{fmtDate(r.date, 'EEE, MMM d')}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <figure className="mt-8 overflow-hidden rounded-2xl bg-white p-4 shadow-card ring-1 ring-cpcqc-purple-dark/5">
        {/* eslint-disable-next-line @next/next/no-img-element -- a static file, shown as published */}
        <img
          src={CAL.image}
          alt={`CPCQC Initiatives Calendar ${CAL.year}. The dates are listed above.`}
          className="w-full"
        />
        <figcaption className="mt-3 text-sm">
          <a
            href={CAL.image}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 font-semibold text-cpcqc-purple hover:underline"
          >
            Open the calendar full size <ExternalLink size={14} aria-hidden />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </figcaption>
      </figure>
    </div>
  );
}
