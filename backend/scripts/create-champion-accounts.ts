/**
 * Create tracker accounts for hospital contacts who don't have one yet (for
 * example the champions added for a new program year), and email each their
 * sign-in details with the same welcome email as Access → New champion
 * account.
 *
 * Who gets an account: one per contact email (lowercased) in
 * hospital_staff_members that has no account and, with --since, whose contact
 * entry was added or updated on or after that date (the 2027 contact load ran
 * on 2026-12-14, so --since=2026-12-14 means the 2027 champions). --apply
 * requires --since, so older contacts aren't emailed by accident. Left out,
 * and listed in the preview:
 *   - C-suite contacts (role mentions C-suite, Chief, CEO, CNO, …), unless
 *     the same person is also listed in another role at the hospital;
 *   - emails that belonged to an account that was deactivated (access was
 *     removed on purpose);
 *   - emails listed at more than one hospital (an account sees one hospital;
 *     set those up by hand).
 * Accounts are hospital_admin, tied to the contact's hospital, like every
 * existing champion account.
 *
 * Previews by default and changes nothing. --apply creates the accounts and
 * sends the emails, at most --limit (default 90) a run for the email
 * provider's daily quota. It refuses to run without email configured, so no
 * account is made that its owner can't sign in to. Safe to re-run: people
 * with an account are skipped, and an account this script made whose welcome
 * email didn't go out is emailed again.
 *
 * Usage (from backend/; --apply needs the production email settings, so run
 * it in the Render Shell of the backend service):
 *   npx tsx scripts/create-champion-accounts.ts --since=2026-12-14          # preview
 *   npx tsx scripts/create-champion-accounts.ts --since=2026-12-14 --json   # as JSON
 *   npx tsx scripts/create-champion-accounts.ts --since=2026-12-14 --apply  # create + email
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import { v4 as uuid } from 'uuid';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { db, schema, pool } from '../src/db/index.js';
import { env } from '../src/config/env.js';
import { hashPassword } from '../src/modules/auth/auth.service.js';
import { loginUrl, resetPasswordAndEmail } from '../src/modules/staff/champion-accounts.service.js';

const apply = process.argv.includes('--apply');
const asJson = process.argv.includes('--json');
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Math.max(1, parseInt(limitArg.slice('--limit='.length), 10) || 90) : 90;
const sinceArg = process.argv.find((a) => a.startsWith('--since='))?.slice('--since='.length);
if (sinceArg !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(sinceArg)) {
  throw new Error('--since must be a date like 2026-12-14');
}
/** Start of that day in Colorado. */
const since = sinceArg ? new Date(`${sinceArg}T00:00:00-07:00`) : null;

const AUDIT_ACTION = 'user.champion_account_create';
const EMAIL_RE = /^\S+@\S+\.\S+$/;
/** C-suite contacts don't need tracker access. */
const C_SUITE = /c[\s-]*suite|\bchief\b|\b(ceo|cno|cmo|coo|cfo|cqo|cmio)\b/i;

const isCSuite = (role: string | null) => !!role && C_SUITE.test(role);

function splitName(raw: string): { first: string; last: string } {
  const cleaned = raw.replace(/^\s*Dr\.?\s+/i, '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { first: cleaned, last: '' };
  return { first: parts[0]!, last: parts.slice(1).join(' ') };
}

interface Person {
  email: string;
  name: string;
  hospitalId: string;
  hospitalName: string;
  roles: string[];
  initiatives: string[];
  addedOn: string;
}

interface Skipped extends Omit<Person, 'hospitalId'> {
  reason: string;
}

async function findPeople() {
  const rows = await db
    .select({
      email: sql<string>`lower(trim(${schema.hospitalStaffMembers.email}))`,
      name: schema.hospitalStaffMembers.name,
      role: schema.hospitalStaffMembers.role,
      hospitalId: schema.hospitalStaffMembers.hospitalId,
      hospitalName: schema.hospitals.name,
      initiative: schema.initiatives.code,
      createdAt: schema.hospitalStaffMembers.createdAt,
      updatedAt: schema.hospitalStaffMembers.updatedAt,
    })
    .from(schema.hospitalStaffMembers)
    .innerJoin(schema.hospitals, eq(schema.hospitals.id, schema.hospitalStaffMembers.hospitalId))
    .innerJoin(schema.initiatives, eq(schema.initiatives.id, schema.hospitalStaffMembers.initiativeId))
    .where(sql`coalesce(trim(${schema.hospitalStaffMembers.email}), '') <> ''`)
    .orderBy(schema.hospitals.name, schema.hospitalStaffMembers.name);

  const users = await db
    .select({ email: sql<string>`lower(${schema.users.email})`, deactivatedAt: schema.users.deactivatedAt })
    .from(schema.users);
  const active = new Set(users.filter((u) => !u.deactivatedAt).map((u) => u.email));
  const deactivated = new Set(users.filter((u) => u.deactivatedAt).map((u) => u.email));

  // Everyone with a contact email and no account, one entry per email.
  const byEmail = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!EMAIL_RE.test(r.email) || active.has(r.email)) continue;
    byEmail.set(r.email, [...(byEmail.get(r.email) ?? []), r]);
  }

  const toCreate: Person[] = [];
  const skipped: Skipped[] = [];
  let before = 0;
  for (const [email, list] of byEmail) {
    if (since && !list.some((r) => r.createdAt >= since || r.updatedAt >= since)) {
      before += 1;
      continue;
    }
    const first = list[0]!;
    const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x && x.trim() !== ''))];
    const person = {
      email,
      name: first.name.trim(),
      hospitalId: first.hospitalId,
      hospitalName: first.hospitalName,
      roles: uniq(list.map((r) => r.role)),
      initiatives: uniq(list.map((r) => r.initiative)),
      addedOn: list
        .map((r) => r.createdAt.toLocaleDateString('en-CA', { timeZone: 'America/Denver' }))
        .sort()[0]!,
    };
    const { hospitalId: _h, ...shown } = person;
    if (new Set(list.map((r) => r.hospitalId)).size > 1) {
      skipped.push({ ...shown, hospitalName: uniq(list.map((r) => r.hospitalName)).join('; '), reason: 'Listed at more than one hospital' });
    } else if (deactivated.has(email)) {
      skipped.push({ ...shown, reason: 'Account was deactivated' });
    } else if (list.every((r) => isCSuite(r.role))) {
      skipped.push({ ...shown, reason: 'C-suite' });
    } else {
      toCreate.push(person);
    }
  }
  return { toCreate, skipped, before };
}

/** Accounts this script made whose welcome email never went out. */
async function unsentWelcomes(): Promise<{ id: string; email: string }[]> {
  const made = await db
    .select({ id: schema.users.id, email: schema.users.email })
    .from(schema.users)
    .innerJoin(
      schema.auditLog,
      and(eq(schema.auditLog.entityId, schema.users.id), eq(schema.auditLog.action, AUDIT_ACTION)),
    )
    .where(and(isNull(schema.users.lastLoginAt), isNull(schema.users.deactivatedAt)));
  if (made.length === 0) return [];
  const sent = await db
    .select({ userId: schema.notifications.userId })
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.kind, 'champion.welcome'),
        isNotNull(schema.notifications.sentAt),
        inArray(
          schema.notifications.userId,
          made.map((m) => m.id),
        ),
      ),
    );
  const done = new Set(sent.map((s) => s.userId));
  return made.filter((m) => !done.has(m.id));
}

function printPreview(toCreate: Person[], skipped: Skipped[], before: number, resend: { email: string }[]) {
  const line = (p: Omit<Person, 'hospitalId'>) =>
    `  ${p.name} <${p.email}> · ${p.roles.join(', ') || '(no role)'} · ${p.initiatives.join(', ')} · added ${p.addedOn}`;
  let hospital = '';
  console.log(`Accounts to create: ${toCreate.length}, at ${new Set(toCreate.map((p) => p.hospitalId)).size} hospitals\n`);
  for (const p of toCreate) {
    if (p.hospitalName !== hospital) {
      hospital = p.hospitalName;
      console.log(hospital);
    }
    console.log(line(p));
  }
  if (since) console.log(`\nNot added or updated since ${sinceArg}, so not included: ${before}`);
  console.log(`\nLeft out: ${skipped.length}`);
  for (const s of skipped) console.log(`${line(s)} · ${s.reason} · ${s.hospitalName}`);
  if (resend.length) console.log(`\nWelcome emails to send again: ${resend.map((r) => r.email).join(', ')}`);
  console.log(`\nSign-in link in the emails: ${loginUrl()}`);
}

async function main() {
  // In production, never make accounts whose owners won't hear about them.
  // (A local test run has no email key: emails are only logged.)
  if (apply && env.NODE_ENV === 'production' && !env.SENDGRID_API_KEY) {
    throw new Error('Email is not configured here (no SENDGRID_API_KEY), so no one could sign in. Run it in the Render Shell.');
  }

  if (apply && !since) {
    throw new Error('Say whose accounts to create with --since=YYYY-MM-DD (2026-12-14 for the 2027 champions).');
  }

  const { toCreate, skipped, before } = await findPeople();
  const resend = await unsentWelcomes();

  if (!apply) {
    if (asJson) console.log(JSON.stringify({ since: sinceArg ?? null, toCreate, skipped, notIncluded: before, resend, loginUrl: loginUrl() }, null, 2));
    else {
      printPreview(toCreate, skipped, before, resend);
      console.log('\nPreview only: nothing was created or sent. Add --apply to create the accounts and email them.');
    }
    return;
  }

  const batch = [...resend.map((r) => ({ kind: 'resend' as const, ...r })), ...toCreate.map((p) => ({ kind: 'new' as const, ...p }))].slice(0, limit);
  let created = 0;
  let emailed = 0;
  const notDelivered: { email: string; tempPassword: string | null }[] = [];

  for (const item of batch) {
    try {
      let userId: string;
      if (item.kind === 'new') {
        const { first, last } = splitName(item.name);
        userId = uuid();
        await db.transaction(async (tx) => {
          await tx.insert(schema.users).values({
            id: userId,
            email: item.email,
            // Unusable until the welcome email sets a temporary password.
            passwordHash: await hashPassword(crypto.randomBytes(32).toString('hex')),
            firstName: first || null,
            lastName: last || null,
            role: 'hospital_admin',
            hospitalId: item.hospitalId,
          });
          await tx.insert(schema.auditLog).values({
            id: uuid(),
            actorUserId: null,
            actorRole: 'script',
            action: AUDIT_ACTION,
            entityType: 'user',
            entityId: userId,
            diff: { to: { email: item.email, hospitalId: item.hospitalId, initiatives: item.initiatives } },
            note: 'scripts/create-champion-accounts.ts',
          });
        });
        created += 1;
      } else {
        userId = item.id;
      }
      const r = await resetPasswordAndEmail(userId, 'welcome');
      if (r.emailed) emailed += 1;
      else notDelivered.push({ email: item.email, tempPassword: r.tempPassword });
    } catch (err) {
      notDelivered.push({ email: item.email, tempPassword: null });
      console.error(`  ! ${item.email}:`, err instanceof Error ? err.message : err);
    }
  }

  const remaining = resend.length + toCreate.length - batch.length;
  console.log(
    `Created ${created} accounts and emailed ${emailed} of ${batch.length}. ` +
      (remaining > 0 ? `${remaining} left: run again tomorrow.` : 'Everyone on the list is done.'),
  );
  if (notDelivered.length) {
    console.log('\nNot delivered. Run again to retry, or relay these by hand:');
    for (const f of notDelivered) console.log(`  ${f.email}  ${f.tempPassword ?? '(not set up; run again)'}`);
  }
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await pool.end();
    process.exit(1);
  });
