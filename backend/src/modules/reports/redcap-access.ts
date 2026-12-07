/**
 * REDCap and QI dashboard access requests, from a program year's enrollment
 * forms: who each hospital asked CPCQC to give access, per initiative, for the
 * data team to grant. Pure, so it's tested without a database;
 * redcap-access.service.ts loads the forms and renders the workbook.
 *
 * The champion roster (Reports → Champion contacts) can't answer this: it holds
 * no access requests and no year.
 */
import type { Champion } from '../enrollment-forms/enrollment-forms.service.js';

/** The order the rest of the tracker lists initiatives in. */
export const ACCESS_INITIATIVES = ['TTT', 'SPARK', 'SOAR', 'NEST'] as const;

export interface AccessForm {
  hospitalId: string;
  hospitalName: string;
  initiativeCode: string;
  champions: Champion[];
  tttContinuationAttested: boolean;
  /** ISO time the form was last submitted or edited. */
  updatedAt: string;
}

/** One person at one hospital for one initiative, with at least one request. */
export interface AccessPerson {
  initiativeCode: string;
  hospitalId: string;
  hospitalName: string;
  /** The hospital's data access group in that initiative's REDCap project. */
  dag: string | null;
  /** No enrollment in this initiative the year before. */
  newToInitiative: boolean;
  name: string;
  title: string;
  email: string;
  /** Champion roles, as the form labels them; one person can hold several. */
  roles: string[];
  primary: boolean;
  /** Ticked "Needs REDCap access for data entry". */
  redcap: boolean;
  /** Ticked "Needs access to your hospital's QI data dashboard". */
  dashboard: boolean;
  formUpdatedAt: string;
}

/** One enrollment form: its counts, and anything the data team should know. */
export interface AccessHospital {
  initiativeCode: string;
  hospitalId: string;
  hospitalName: string;
  dag: string | null;
  newToInitiative: boolean;
  redcapRequests: number;
  dashboardRequests: number;
  /** A continuing Turning the Tide hospital's attestation: no team, nothing to grant. */
  tttContinuation: boolean;
  /** Something for the data team to look into: no DAG, no team, or no REDCap request. */
  needsAttention: boolean;
  notes: string[];
  formUpdatedAt: string;
}

export interface AccessReport {
  programYear: number;
  people: AccessPerson[];
  hospitals: AccessHospital[];
}

/** The key `enrolledLastYear` holds for a hospital in an initiative. */
export const enrollmentKey = (hospitalId: string, initiativeCode: string) => `${hospitalId}:${initiativeCode}`;

const rank = (code: string) => {
  const i = (ACCESS_INITIATIVES as readonly string[]).indexOf(code);
  return i < 0 ? ACCESS_INITIATIVES.length : i;
};

/**
 * Someone listed in two roles on one form (a data champion who is also the
 * nurse champion) is one person to give access to, so they're merged by email,
 * or by name when the form has no email. Someone on two initiatives' forms
 * appears once for each, since access is per REDCap project.
 */
function peopleOnForm(champions: Champion[], roleLabel: (role: string) => string) {
  const merged = new Map<
    string,
    { name: string; title: string; email: string; roles: string[]; primary: boolean; redcap: boolean; dashboard: boolean }
  >();
  for (const c of champions) {
    const name = (c.name ?? '').trim();
    const email = (c.email ?? '').trim();
    if (!name && !email) continue;
    const key = email ? `email:${email.toLowerCase()}` : `name:${name.toLowerCase()}`;
    const m = merged.get(key) ?? {
      name: '',
      title: '',
      email,
      roles: [],
      primary: false,
      redcap: false,
      dashboard: false,
    };
    m.name ||= name;
    m.title ||= (c.title ?? '').trim();
    const role = c.role ? roleLabel(c.role) : '';
    if (role && !m.roles.includes(role)) m.roles.push(role);
    m.primary ||= !!c.isPrimary;
    m.redcap ||= !!c.redcapAccess;
    m.dashboard ||= !!c.dashboardAccess;
    merged.set(key, m);
  }
  return [...merged.values()];
}

export function buildAccessReport(input: {
  programYear: number;
  forms: AccessForm[];
  /** The hospital's DAG in this initiative's project, or null. */
  dagFor: (initiativeCode: string, hospitalId: string) => string | null;
  /** enrollmentKey()s of the hospitals enrolled in each initiative the year before. */
  enrolledLastYear: ReadonlySet<string>;
  roleLabel: (role: string) => string;
}): AccessReport {
  const forms = [...input.forms].sort(
    (a, b) =>
      rank(a.initiativeCode) - rank(b.initiativeCode) ||
      a.hospitalName.localeCompare(b.hospitalName, 'en', { sensitivity: 'base' }),
  );

  const people: AccessPerson[] = [];
  const hospitals: AccessHospital[] = [];
  for (const f of forms) {
    const dag = input.dagFor(f.initiativeCode, f.hospitalId);
    const newToInitiative = !input.enrolledLastYear.has(enrollmentKey(f.hospitalId, f.initiativeCode));
    const team = peopleOnForm(f.champions ?? [], input.roleLabel);
    const requesting = team.filter((p) => p.redcap || p.dashboard);
    for (const p of requesting) {
      people.push({
        initiativeCode: f.initiativeCode,
        hospitalId: f.hospitalId,
        hospitalName: f.hospitalName,
        dag,
        newToInitiative,
        ...p,
        formUpdatedAt: f.updatedAt,
      });
    }

    const redcapRequests = requesting.filter((p) => p.redcap).length;
    const tttContinuation = f.tttContinuationAttested && team.length === 0;
    const notes: string[] = [];
    let needsAttention = !dag;
    if (tttContinuation) {
      notes.push(
        'Continuing Turning the Tide: the hospital attested instead of re-enrolling, so the form collected no team or access requests.',
      );
    } else if (team.length === 0) {
      notes.push('No team listed on the form.');
      needsAttention = true;
    } else if (redcapRequests === 0) {
      notes.push('No one asked for REDCap data entry access.');
      needsAttention = true;
    }
    if (!dag) {
      notes.push(`No data access group in the ${f.initiativeCode} REDCap project yet: may need a new one.`);
    }
    hospitals.push({
      initiativeCode: f.initiativeCode,
      hospitalId: f.hospitalId,
      hospitalName: f.hospitalName,
      dag,
      newToInitiative,
      redcapRequests,
      dashboardRequests: requesting.filter((p) => p.dashboard).length,
      tttContinuation,
      needsAttention,
      notes,
      formUpdatedAt: f.updatedAt,
    });
  }
  return { programYear: input.programYear, people, hospitals };
}
