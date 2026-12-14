'use client';

import { useProgramYears } from '@/lib/program-years';

/**
 * The year switch on staff screens: one program year at a time, so a hospital
 * in both a 2026 and a 2027 cohort isn't listed twice. Shows nothing until
 * there's more than one year to pick.
 */
export function ProgramYearSwitch({
  years,
  value,
  current,
  closed,
  onChange,
}: {
  years: number[];
  /** The year on screen. */
  value: number;
  /** The tracker's current year (the default): the oldest one not closed out. */
  current: number;
  /** Years closed out. */
  closed: number[];
  onChange: (year: number) => void;
}) {
  const state = useProgramYears();
  if (years.length < 2) return null;
  const now = state?.calendarYear ?? current;
  const note = closed.includes(value)
    ? `${value} is closed out; its results are final.`
    : value < now
      ? `${value} has ended. It stays open, and its late work still counts, until CPCQC closes it out.`
      : value > now
        ? `${value} starts Jan 1, ${value}.`
        : value > current
          ? `${value} runs alongside ${current} until ${current} is closed out.`
          : null;
  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <div
        role="group"
        aria-label="Program year"
        className="inline-flex items-center gap-1 rounded-full bg-cpcqc-cream/60 p-1 ring-1 ring-cpcqc-purple-dark/10"
      >
        {years.map((y) => (
          <button
            key={y}
            type="button"
            aria-pressed={value === y}
            onClick={() => onChange(y)}
            className={`rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide transition ${
              value === y ? 'bg-cpcqc-purple text-white' : 'text-cpcqc-purple-dark hover:bg-cpcqc-purple/10'
            }`}
          >
            {y}
          </button>
        ))}
      </div>
      {note && <p className="max-w-xs text-xs text-cpcqc-purple-dark/60 sm:text-right">{note}</p>}
    </div>
  );
}
