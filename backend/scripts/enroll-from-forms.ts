/**
 * Put a program year's enrollment forms into the tracker: cohorts, enrollments
 * and contacts. Run once the enrollment window has closed (2027: forms locked
 * Dec 1, 2026; onboarding starts Jan 7, 2027).
 *
 *   1. SPARK, SOAR and NEST: for every form (minus hospitals taken off the
 *      list), enroll the hospital in that year's cohort, creating the cohort
 *      the first time. Tasks come from the task templates, with data due on
 *      the 3rd Friday rule. The year's enrollment-form task is marked complete,
 *      since the form is the record. Turning the Tide is one cohort across
 *      2026-2027 and is handled by scripts/ttt-2027-transition.sql.
 *   2. All four initiatives: each form's team goes into the contact list
 *      (hospital_staff_members): new people added, people already listed
 *      updated (matched by email, then name). Nobody is removed; people listed
 *      but not on the form are counted for program managers to review.
 *
 * SOAR's form doesn't ask for a track; CPCQC assigns it. Every SOAR hospital
 * goes in the active cohort unless named in --soar-sustainability (CHA IDs).
 *
 * Previews by default. Idempotent: a hospital already in the year's cohort is
 * skipped, and contacts already matching the form are left alone.
 *
 * The contact list isn't split by year, so applying overwrites last year's
 * roles and emails. Each contact added or updated gets an audit-log entry
 * (updates keep the old values), and --report=FILE writes every contact's
 * last-year vs this-year status as JSON for program managers. Write the report
 * from a preview, before applying: once applied, the old values are gone from
 * the list. The report holds names and emails: CPCQC use only, keep it out of
 * the repo, delete it once used.
 *
 * Usage:
 *   tsx scripts/enroll-from-forms.ts                       # preview, 2027
 *   tsx scripts/enroll-from-forms.ts --soar-sustainability=123,456
 *   tsx scripts/enroll-from-forms.ts --report=/path/outside/repo/contacts.json
 *   tsx scripts/enroll-from-forms.ts --apply
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { and, eq, inArray } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db, schema, pool } from '../src/db/index.js';
import { createEnrollment } from '../src/modules/enrollments/enrollments.service.js';
import { computeCurrentStageForEnrollment } from '../src/modules/stages/stage-resolver.js';
import { CHAMPION_ROLES, type Champion } from '../src/modules/enrollment-forms/enrollment-forms.service.js';
import { planRosterFromForm } from '../src/modules/enrollment-forms/roster-from-form.js';
import { normalizeChaId } from '../src/utils/identifiers.js';

const ENROLL_INITIATIVES = ['SPARK', 'SOAR', 'NEST'] as const;

function arg(name: string): string | undefined {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}
const apply = process.argv.includes('--apply');
const year = Number(arg('year') ?? 2027);
const reportPath = arg('report');
const soarSustainability = new Set(
  (arg('soar-sustainability') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => normalizeChaId(s) ?? s),
);
const coloradoDate = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
const roleLabel = (key: string) => CHAMPION_ROLES.find((r) => r.key === key)?.label ?? 'Other champion';

async function main() {
  console.log(`Enrollment forms → tracker for ${year}${apply ? '' : ' (preview: nothing is written)'}\n`);

  const initiatives = await db.select().from(schema.initiatives);
  const initiativeByCode = new Map(initiatives.map((i) => [i.code as string, i]));
  const forms = await db
    .select()
    .from(schema.enrollmentForms)
    .where(eq(schema.enrollmentForms.programYear, year));
  const withdrawn = await db
    .select()
    .from(schema.enrollmentFormWithdrawals)
    .where(eq(schema.enrollmentFormWithdrawals.programYear, year));
  const withdrawnKeys = new Set(withdrawn.map((w) => `${w.hospitalId}::${w.initiativeCode}`));
  const active = forms.filter((f) => !withdrawnKeys.has(`${f.hospitalId}::${f.initiativeCode}`));
  const hospitals = await db
    .select()
    .from(schema.hospitals)
    .where(inArray(schema.hospitals.id, Array.from(new Set(active.map((f) => f.hospitalId)))));
  const hospitalById = new Map(hospitals.map((h) => [h.id, h]));
  console.log(`${forms.length} forms, ${forms.length - active.length} for hospitals taken off a list.\n`);

  // ---- 1. Cohorts and enrollments (SPARK, SOAR, NEST) ----
  const unknownSustainability = new Set(soarSustainability);
  for (const code of ENROLL_INITIATIVES) {
    const initiative = initiativeByCode.get(code);
    if (!initiative) throw new Error(`No ${code} initiative`);
    const codeForms = active.filter((f) => f.initiativeCode === code);
    let created = 0;
    let already = 0;
    const lines: string[] = [];

    for (const form of codeForms) {
      const hospital = hospitalById.get(form.hospitalId)!;
      const chaId = hospital.chaHospitalId ? normalizeChaId(hospital.chaHospitalId) ?? hospital.chaHospitalId : null;
      const track: 'active' | 'sustainability' =
        code === 'SOAR' && chaId && soarSustainability.has(chaId) ? 'sustainability' : 'active';
      if (chaId) unknownSustainability.delete(chaId);
      const startDate = `${year}-01-01`;
      const label = `${year} ${code} ${track === 'active' ? 'Active' : 'Sustainability'} Cohort`;

      let [cohort] = await db
        .select()
        .from(schema.cohorts)
        .where(
          and(
            eq(schema.cohorts.initiativeId, initiative.id),
            eq(schema.cohorts.track, track),
            eq(schema.cohorts.startDate, startDate),
          ),
        );
      if (!cohort && apply) {
        [cohort] = await db
          .insert(schema.cohorts)
          .values({ id: uuid(), initiativeId: initiative.id, track, label, startDate, endDate: `${year}-12-31` })
          .returning();
        console.log(`  Created cohort "${label}"`);
      }

      const existing = cohort
        ? await db.query.enrollments.findFirst({
            where: and(
              eq(schema.enrollments.hospitalId, form.hospitalId),
              eq(schema.enrollments.cohortId, cohort.id),
            ),
          })
        : undefined;
      if (existing) {
        already += 1;
        continue;
      }

      // Last year's track, to check SOAR assignments against.
      const prior =
        code === 'SOAR'
          ? await db
              .select({ track: schema.cohorts.track })
              .from(schema.enrollments)
              .innerJoin(schema.cohorts, eq(schema.cohorts.id, schema.enrollments.cohortId))
              .innerJoin(schema.programYears, eq(schema.programYears.enrollmentId, schema.enrollments.id))
              .where(
                and(
                  eq(schema.enrollments.hospitalId, form.hospitalId),
                  eq(schema.cohorts.initiativeId, initiative.id),
                  eq(schema.programYears.year, year - 1),
                ),
              )
          : [];
      const enrolledOn = coloradoDate(form.createdAt);
      lines.push(
        `    ${hospital.name}${chaId ? ` (${chaId})` : ''} → ${track}` +
          (code === 'SOAR' ? `; ${year - 1}: ${prior[0]?.track ?? 'not in SOAR'}` : ''),
      );
      created += 1;
      if (!apply) continue;

      const result = await createEnrollment({
        hospitalId: form.hospitalId,
        cohortId: cohort!.id,
        status: 'enrolled',
        enrolledOn,
      });
      // The form is the enrollment record: complete the year's enrollment-form task.
      const efTasks = await db
        .select({ id: schema.taskInstances.id })
        .from(schema.taskInstances)
        .innerJoin(schema.taskTemplates, eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId))
        .where(
          and(
            eq(schema.taskInstances.enrollmentId, result.enrollmentId),
            eq(schema.taskTemplates.taskType, 'enrollment_form'),
          ),
        );
      for (const t of efTasks) {
        await db
          .update(schema.taskInstances)
          .set({ status: 'complete', completedOn: enrolledOn, updatedAt: new Date() })
          .where(eq(schema.taskInstances.id, t.id));
        await db.insert(schema.auditLog).values({
          id: uuid(),
          actorUserId: null,
          actorRole: 'system',
          action: 'task.manage',
          entityType: 'task_instance',
          entityId: t.id,
          diff: { from: { status: 'not_started' }, to: { status: 'complete' } },
          note: `Enrolled from the ${year} ${code} enrollment form`,
        });
      }
      const stage = await computeCurrentStageForEnrollment(result.enrollmentId, new Date());
      if (stage) {
        await db
          .update(schema.enrollments)
          .set({ currentStageId: stage.stageId })
          .where(eq(schema.enrollments.id, result.enrollmentId));
      }
    }
    console.log(
      `${code}: ${codeForms.length} forms · ${created} to enroll · ${already} already enrolled`,
    );
    for (const l of lines) console.log(l);
  }
  if (unknownSustainability.size > 0) {
    console.log(
      `\nNot found among the SOAR forms (--soar-sustainability): ${Array.from(unknownSustainability).join(', ')}`,
    );
  }

  // ---- 2. Contacts (all four initiatives) ----
  console.log('\nContacts from the forms:');
  const totals = new Map<string, { add: number; update: number; same: number; review: number }>();
  const report: ReportRow[] = [];
  const covered = new Set<string>(); // staff member ids accounted for by a form with a team
  for (const form of active) {
    const initiative = initiativeByCode.get(form.initiativeCode);
    if (!initiative) continue;
    const roster = await db
      .select({
        id: schema.hospitalStaffMembers.id,
        name: schema.hospitalStaffMembers.name,
        role: schema.hospitalStaffMembers.role,
        email: schema.hospitalStaffMembers.email,
      })
      .from(schema.hospitalStaffMembers)
      .where(
        and(
          eq(schema.hospitalStaffMembers.hospitalId, form.hospitalId),
          eq(schema.hospitalStaffMembers.initiativeId, initiative.id),
        ),
      );
    const champions = (form.champions as Champion[] | null) ?? [];
    // A Turning the Tide continuation lists no team: nothing to compare.
    if (!champions.some((c) => c.name?.trim())) continue;
    const plan = planRosterFromForm(roster, champions, roleLabel);
    const hospital = hospitalById.get(form.hospitalId)!;
    const where = { hospital: hospital.name, chaId: hospital.chaHospitalId, initiative: form.initiativeCode };
    const updates = new Map(plan.update.map((u) => [u.id, u]));
    const notOnForm = new Set(plan.notOnForm.map((r) => r.id));
    for (const r of roster) {
      covered.add(r.id);
      const u = updates.get(r.id);
      report.push({
        ...where,
        status: notOnForm.has(r.id) ? 'not_on_form' : u ? 'changed' : 'same',
        name: r.name,
        rolePrior: r.role,
        emailPrior: r.email,
        role: notOnForm.has(r.id) ? null : u ? u.role : r.role,
        email: notOnForm.has(r.id) ? null : u ? u.email : r.email,
      });
    }
    for (const a of plan.add) {
      report.push({ ...where, status: 'new', name: a.name, rolePrior: null, emailPrior: null, role: a.role, email: a.email });
    }
    const t = totals.get(form.initiativeCode) ?? { add: 0, update: 0, same: 0, review: 0 };
    t.add += plan.add.length;
    t.update += plan.update.length;
    t.same += plan.unchanged;
    t.review += plan.notOnForm.length;
    totals.set(form.initiativeCode, t);
    if (!apply) continue;
    const note = `From the ${year} ${form.initiativeCode} enrollment form`;
    for (const p of plan.add) {
      const id = uuid();
      await db.insert(schema.hospitalStaffMembers).values({
        id,
        hospitalId: form.hospitalId,
        initiativeId: initiative.id,
        name: p.name,
        role: p.role,
        email: p.email,
      });
      await db.insert(schema.auditLog).values({
        id: uuid(),
        actorUserId: null,
        actorRole: 'system',
        action: 'staff_member.add',
        entityType: 'hospital_staff_member',
        entityId: id,
        diff: { to: { name: p.name, role: p.role, email: p.email } },
        note,
      });
    }
    for (const p of plan.update) {
      const before = roster.find((r) => r.id === p.id)!;
      await db
        .update(schema.hospitalStaffMembers)
        .set({ role: p.role, email: p.email, updatedAt: new Date() })
        .where(eq(schema.hospitalStaffMembers.id, p.id));
      await db.insert(schema.auditLog).values({
        id: uuid(),
        actorUserId: null,
        actorRole: 'system',
        action: 'staff_member.update',
        entityType: 'hospital_staff_member',
        entityId: p.id,
        diff: { from: { role: before.role, email: before.email }, to: { role: p.role, email: p.email } },
        note,
      });
    }
  }
  for (const [code, t] of totals) {
    console.log(
      `  ${code}: ${t.add} to add · ${t.update} to update · ${t.same} already current · ` +
        `${t.review} listed but not on a ${year} form (for PM review)`,
    );
  }
  if (reportPath) {
    // Everyone else on the contact list: pairs with no form for the year, or
    // whose form lists no team (a Turning the Tide continuation).
    const formPairs = new Set(active.map((f) => `${f.hospitalId}::${f.initiativeCode}`));
    const codeById = new Map(initiatives.map((i) => [i.id, i.code as string]));
    const rest = await db.select().from(schema.hospitalStaffMembers);
    const restHospitals = await db.select().from(schema.hospitals);
    const nameOf = new Map(restHospitals.map((h) => [h.id, h]));
    for (const r of rest) {
      if (covered.has(r.id)) continue;
      const code = r.initiativeId ? codeById.get(r.initiativeId) ?? null : null;
      const h = nameOf.get(r.hospitalId);
      report.push({
        hospital: h?.name ?? r.hospitalId,
        chaId: h?.chaHospitalId ?? null,
        initiative: code,
        status: !code ? 'no_initiative' : formPairs.has(`${r.hospitalId}::${code}`) ? 'no_team_on_form' : 'no_form',
        name: r.name,
        rolePrior: r.role,
        emailPrior: r.email,
        role: null,
        email: null,
      });
    }
    writeFileSync(reportPath, JSON.stringify({ year, generatedAt: new Date().toISOString(), rows: report }, null, 2));
    console.log(`\nContact report (${report.length} rows) written to ${reportPath}`);
  }
  console.log(apply ? '\nApplied.' : '\nPreview only. Run with --apply to write.');
}

interface ReportRow {
  hospital: string;
  chaId: string | null;
  initiative: string | null;
  /**
   * new: on the form, not on the list · same: on both, unchanged · changed: on
   * both, role or email updated · not_on_form: on the list, not on the form ·
   * no_team_on_form: the form lists no team (Turning the Tide continuation) ·
   * no_form: no form for this initiative this year · no_initiative: listed
   * without an initiative.
   */
  status: 'new' | 'same' | 'changed' | 'not_on_form' | 'no_team_on_form' | 'no_form' | 'no_initiative';
  name: string;
  rolePrior: string | null;
  emailPrior: string | null;
  role: string | null;
  email: string | null;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
