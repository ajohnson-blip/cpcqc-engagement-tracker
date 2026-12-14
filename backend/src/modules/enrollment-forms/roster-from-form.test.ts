import { describe, expect, it } from 'vitest';
import { planRosterFromForm, type FormPerson, type RosterPerson } from './roster-from-form.js';

const label = (k: string) =>
  ({ nurse: 'Nurse champion', provider: 'Provider champion', data: 'Data champion' })[k] ?? 'Other champion';

const person = (p: Partial<FormPerson>): FormPerson => ({
  role: 'nurse',
  name: '',
  email: '',
  title: '',
  ...p,
});

const roster: RosterPerson[] = [
  { id: 'r1', name: 'Alex Example', role: 'L&D Champion', email: 'alex@example.test' },
  { id: 'r2', name: 'Blair Sample', role: 'Data Champion', email: 'blair@example.test' },
  { id: 'r3', name: 'Casey Former', role: 'Provider Champion', email: 'casey@example.test' },
];

describe('planRosterFromForm', () => {
  it('adds new people, updates changed ones and leaves the rest for review', () => {
    const plan = planRosterFromForm(
      roster,
      [
        person({ role: 'nurse', name: 'Alex Example', email: 'ALEX@example.test' }),
        person({ role: 'data', name: 'Blair Sample', email: 'blair@example.test' }),
        person({ role: 'provider', name: 'Drew New', email: 'drew@example.test' }),
      ],
      label,
    );
    expect(plan.add).toEqual([{ name: 'Drew New', role: 'Provider champion', email: 'drew@example.test' }]);
    expect(plan.update).toEqual([
      { id: 'r1', name: 'Alex Example', role: 'Nurse champion', email: 'ALEX@example.test' },
    ]);
    expect(plan.unchanged).toBe(1);
    expect(plan.notOnForm.map((r) => r.id)).toEqual(['r3']);
  });

  it('matches by name when the email changed, and keeps an old email when the form has none', () => {
    const plan = planRosterFromForm(
      roster,
      [
        person({ role: 'provider', name: 'casey former', email: 'casey.new@example.test' }),
        person({ role: 'data', name: 'Blair Sample', email: '' }),
      ],
      label,
    );
    expect(plan.update).toEqual([
      { id: 'r3', name: 'Casey Former', role: 'Provider champion', email: 'casey.new@example.test' },
    ]);
    expect(plan.unchanged).toBe(1);
    expect(plan.add).toEqual([]);
  });

  it('lists a person once when they hold two roles, and uses the title for "other"', () => {
    const plan = planRosterFromForm(
      [],
      [
        person({ role: 'nurse', name: 'Eli Two', email: 'eli@example.test' }),
        person({ role: 'data', name: 'Eli Two', email: 'eli@example.test' }),
        person({ role: 'other', name: 'Fran Title', email: 'fran@example.test', title: 'Social work' }),
        person({ role: 'other', name: '   ', email: '' }),
      ],
      label,
    );
    expect(plan.add).toEqual([
      { name: 'Eli Two', role: 'Nurse champion', email: 'eli@example.test' },
      { name: 'Fran Title', role: 'Social work', email: 'fran@example.test' },
    ]);
  });
});
