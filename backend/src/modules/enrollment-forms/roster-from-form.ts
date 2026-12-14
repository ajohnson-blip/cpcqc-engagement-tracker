/**
 * Bringing an enrollment form's team into the tracker's contact list
 * (hospital_staff_members) for one hospital and initiative.
 *
 * The form is the newer record, so a person on it is added, or updated when
 * already listed (matched by email, then by name). Nobody is removed: people
 * on the list but not on the form come back as `notOnForm`, for a program
 * manager to review. Pure, so it can be tested without a database.
 */

export interface RosterPerson {
  id: string;
  name: string;
  role: string | null;
  email: string | null;
}

export interface FormPerson {
  /** Role key from the form (nurse, provider, data, csuite, other). */
  role: string;
  name: string;
  email: string;
  title: string;
}

export interface RosterPlan {
  add: Array<{ name: string; role: string; email: string | null }>;
  update: Array<{ id: string; name: string; role: string; email: string | null }>;
  unchanged: number;
  notOnForm: RosterPerson[];
}

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

export function planRosterFromForm(
  roster: readonly RosterPerson[],
  formPeople: readonly FormPerson[],
  roleLabel: (key: string) => string,
): RosterPlan {
  const plan: RosterPlan = { add: [], update: [], unchanged: 0, notOnForm: [] };
  const matched = new Set<string>();
  const seen = new Set<string>();

  for (const p of formPeople) {
    const name = p.name.trim();
    if (!name) continue;
    const email = p.email.trim() || null;
    // One person can hold two roles on a form; list them once, first role wins.
    const key = norm(email) || `name:${norm(name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const role = p.role === 'other' && p.title.trim() ? p.title.trim() : roleLabel(p.role);

    const existing =
      (email && roster.find((r) => !matched.has(r.id) && norm(r.email) === norm(email))) ||
      roster.find((r) => !matched.has(r.id) && norm(r.name) === norm(name));
    if (!existing) {
      plan.add.push({ name, role, email });
      continue;
    }
    matched.add(existing.id);
    const nextEmail = email ?? existing.email;
    if (norm(existing.role) === norm(role) && norm(existing.email) === norm(nextEmail)) {
      plan.unchanged += 1;
    } else {
      plan.update.push({ id: existing.id, name: existing.name, role, email: nextEmail });
    }
  }

  plan.notOnForm = roster.filter((r) => !matched.has(r.id));
  return plan;
}
