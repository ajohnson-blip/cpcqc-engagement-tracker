/**
 * Times for a scheduled reminder send. CPCQC thinks in Colorado time, so a
 * staff member picks "2026-11-30T08:00" meaning 8 AM Mountain, whatever the
 * server's or browser's own time zone.
 *
 * SendGrid holds a scheduled email for up to 72 hours and can cancel one only
 * until 10 minutes before it goes, which sets the limits below.
 *
 * Pure, so it is testable without a database.
 */

const ZONE = 'America/Denver';

/** The furthest ahead SendGrid will hold an email. */
export const MAX_AHEAD_HOURS = 72;
/** The soonest a send may be scheduled, leaving time to cancel it. */
export const MIN_AHEAD_MINUTES = 15;

const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** "YYYY-MM-DDTHH:mm" as the wall clock reads in Colorado at instant `t`. */
export function mountainWallClock(t: Date): string {
  const p = Object.fromEntries(parts.formatToParts(t).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/**
 * The instant a Colorado wall-clock time names, or null when it isn't one:
 * malformed, or a time skipped when clocks spring forward.
 */
export function mountainToUtc(local: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const asUtc = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  // Colorado's offset at an instant: what its clock reads, minus UTC.
  const offset = (t: number) => {
    const w = mountainWallClock(new Date(t));
    const n = w.match(/\d+/g)!.map(Number);
    return Date.UTC(n[0]!, n[1]! - 1, n[2]!, n[3]!, n[4]!) - t;
  };
  // Twice, so a time near a daylight-saving change uses that day's offset.
  let t = asUtc - offset(asUtc);
  t = asUtc - offset(t);
  return mountainWallClock(new Date(t)) === local ? new Date(t) : null;
}

/** "Monday, November 30 at 8:00 AM Mountain time". */
export function mountainLabel(t: Date): string {
  const day = t.toLocaleDateString('en-US', { timeZone: ZONE, weekday: 'long', month: 'long', day: 'numeric' });
  const time = t.toLocaleTimeString('en-US', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' });
  return `${day} at ${time} Mountain time`;
}

/**
 * Why a reminder can't be scheduled for `sendAt`, as a sentence for the
 * person scheduling it, or null when it can.
 *
 * @param closesAt The enrollment window's last day (YYYY-MM-DD), if set.
 */
export function scheduleProblem(sendAt: Date, now: Date, closesAt: string | null): string | null {
  const ahead = sendAt.getTime() - now.getTime();
  if (ahead < MIN_AHEAD_MINUTES * 60_000) {
    return `Pick a time at least ${MIN_AHEAD_MINUTES} minutes from now, so there is still time to cancel it.`;
  }
  if (ahead > MAX_AHEAD_HOURS * 3_600_000) {
    return (
      `The email service holds a scheduled email for at most ${MAX_AHEAD_HOURS} hours. ` +
      `Pick a time before ${mountainLabel(new Date(now.getTime() + MAX_AHEAD_HOURS * 3_600_000))}.`
    );
  }
  if (closesAt && mountainWallClock(sendAt).slice(0, 10) > closesAt) {
    return 'That is after the enrollment forms close, so the links would no longer work.';
  }
  return null;
}
