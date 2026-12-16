'use client';

/**
 * The open aims a re-enrolled team's first 1:1 starts from: the latest from
 * its earlier enrollment in the same initiative (a 2026 team's work carrying
 * into its 2027 enrollment). Fetched once per enrollment and shared.
 */
import { useEffect, useState } from 'react';
import { api } from './api';
import type { QiAim } from './types';

type Carried = { aims: QiAim[]; period: string } | null;

const cache = new Map<string, Promise<Carried>>();
const listeners = new Set<() => void>();

/**
 * Call after a QI 1:1 is saved: its aims may be what another enrollment's
 * first 1:1 carries over (Q4 2026 edited, then the 2027 Q1 1:1 opened).
 */
export function carriedAimsChanged(): void {
  cache.clear();
  for (const l of listeners) l();
}

function load(enrollmentId: string): Promise<Carried> {
  let p = cache.get(enrollmentId);
  if (!p) {
    p = api
      .get<{ carried: Carried }>(`/tasks/enrollment/${enrollmentId}/carried-aims`)
      .then((r) => r.carried)
      .catch(() => {
        cache.delete(enrollmentId);
        return null;
      });
    cache.set(enrollmentId, p);
  }
  return p;
}

/** `loading` stays true until the answer is in, so a 1:1 opens with its aims. */
export function useCarriedAims(enrollmentId: string | null): { carried: Carried; loading: boolean } {
  const [state, setState] = useState<{ id: string | null; carried: Carried }>({ id: null, carried: null });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);
  useEffect(() => {
    if (!enrollmentId) return;
    let live = true;
    void load(enrollmentId).then((carried) => {
      if (live) setState({ id: enrollmentId, carried });
    });
    return () => {
      live = false;
    };
  }, [enrollmentId, version]);
  if (!enrollmentId) return { carried: null, loading: false };
  return state.id === enrollmentId ? { carried: state.carried, loading: false } : { carried: null, loading: true };
}
