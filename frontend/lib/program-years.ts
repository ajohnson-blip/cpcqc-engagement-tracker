'use client';

/**
 * Which program years are open or closed out, from the server (the rules are
 * in backend/src/utils/program-year.ts). Both years run side by side: an ended
 * year stays open, still taking its late work, until a CPCQC admin closes it
 * out, and the tracker opens on the oldest open year until then.
 */
import { useEffect, useState } from 'react';
import { api } from './api';

export interface ProgramYearState {
  /** Today's year in Colorado, by the server's clock. */
  calendarYear: number;
  /** The year screens open on: the oldest started year not yet closed out. */
  current: number;
  /** Every year a cohort covers. */
  years: number[];
  /** Years closed out: results final. */
  closed: number[];
  /** Years that have ended but aren't closed out yet. */
  closingOut: number[];
}

let pending: Promise<ProgramYearState> | null = null;
let loadedAt = 0;

export function loadProgramYears(): Promise<ProgramYearState> {
  if (!pending || Date.now() - loadedAt > 60_000) {
    loadedAt = Date.now();
    pending = api.get<ProgramYearState>('/program-years');
    pending.catch(() => {
      pending = null;
    });
  }
  return pending;
}

/** After closing or reopening a year. */
export function forgetProgramYears() {
  pending = null;
}

/** The program-year state, or null while it loads. */
export function useProgramYears(): ProgramYearState | null {
  const [state, setState] = useState<ProgramYearState | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadProgramYears()
      .then((s) => !cancelled && setState(s))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}
