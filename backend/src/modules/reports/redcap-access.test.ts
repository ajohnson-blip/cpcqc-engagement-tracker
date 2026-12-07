import { describe, expect, it } from 'vitest';
import type { Champion } from '../enrollment-forms/enrollment-forms.service.js';
import { buildAccessReport, enrollmentKey, type AccessForm } from './redcap-access.js';

const LABELS: Record<string, string> = {
  nurse: 'Nurse champion',
  provider: 'Provider champion',
  data: 'Data champion',
  csuite: 'C-suite sponsor',
  other: 'Other champion',
};
const roleLabel = (r: string) => LABELS[r] ?? r;

function champ(over: Partial<Champion>): Champion {
  return {
    role: 'nurse',
    name: 'Pat Example',
    email: 'pat@ex-001.example.test',
    title: 'RN',
    isPrimary: false,
    redcapAccess: false,
    dashboardAccess: false,
    ...over,
  };
}

function form(over: Partial<AccessForm>): AccessForm {
  return {
    hospitalId: 'h1',
    hospitalName: 'Example Hospital A',
    initiativeCode: 'SOAR',
    champions: [],
    tttContinuationAttested: false,
    updatedAt: '2026-11-20T18:00:00.000Z',
    ...over,
  };
}

const DAGS: Record<string, string> = { 'h1:SOAR': 'example_hospital_a', 'h2:TTT': 'example_hospital_b' };
const base = {
  programYear: 2027,
  dagFor: (code: string, id: string) => DAGS[`${id}:${code}`] ?? null,
  enrolledLastYear: new Set([enrollmentKey('h1', 'SOAR')]),
  roleLabel,
};

describe('buildAccessReport', () => {
  it('still flags a continuing Turning the Tide hospital with no DAG', () => {
    const report = buildAccessReport({
      ...base,
      forms: [form({ hospitalId: 'h9', initiativeCode: 'TTT', tttContinuationAttested: true })],
    });
    expect(report.hospitals[0]).toMatchObject({ tttContinuation: true, needsAttention: true });
  });

  it('lists only people with a request, with the hospital’s DAG and whether it is new', () => {
    const report = buildAccessReport({
      ...base,
      forms: [
        form({
          champions: [
            champ({ role: 'data', name: 'Dana Data', email: 'dana@ex-001.example.test', redcapAccess: true }),
            champ({ role: 'csuite', name: 'Chris Exec', email: 'chris@ex-001.example.test' }),
            champ({ role: 'nurse', name: 'Nia Nurse', email: 'nia@ex-001.example.test', dashboardAccess: true }),
          ],
        }),
      ],
    });
    expect(report.people.map((p) => [p.name, p.redcap, p.dashboard])).toEqual([
      ['Dana Data', true, false],
      ['Nia Nurse', false, true],
    ]);
    expect(report.people[0]).toMatchObject({
      initiativeCode: 'SOAR',
      hospitalName: 'Example Hospital A',
      dag: 'example_hospital_a',
      newToInitiative: false,
      roles: ['Data champion'],
    });
    expect(report.hospitals).toEqual([
      expect.objectContaining({ redcapRequests: 1, dashboardRequests: 1, needsAttention: false, notes: [] }),
    ]);
  });

  it('merges one person listed in two roles, by email regardless of case', () => {
    const report = buildAccessReport({
      ...base,
      forms: [
        form({
          champions: [
            champ({ role: 'nurse', email: 'Pat@ex-001.example.test', isPrimary: true }),
            champ({ role: 'data', email: 'pat@ex-001.example.test ', title: '', redcapAccess: true }),
          ],
        }),
      ],
    });
    expect(report.people).toHaveLength(1);
    expect(report.people[0]).toMatchObject({
      roles: ['Nurse champion', 'Data champion'],
      primary: true,
      redcap: true,
      title: 'RN',
    });
  });

  it('keeps someone on two initiatives once per initiative, in the tracker’s initiative order', () => {
    const dana = champ({ name: 'Dana Data', redcapAccess: true });
    const report = buildAccessReport({
      ...base,
      forms: [
        form({ initiativeCode: 'SOAR', champions: [dana] }),
        form({ initiativeCode: 'SPARK', champions: [dana] }),
      ],
    });
    expect(report.people.map((p) => p.initiativeCode)).toEqual(['SPARK', 'SOAR']);
  });

  it('flags a hospital new to the initiative with no DAG in that project', () => {
    const report = buildAccessReport({
      ...base,
      forms: [form({ hospitalId: 'h3', hospitalName: 'Example Hospital C', champions: [champ({ redcapAccess: true })] })],
    });
    expect(report.people[0]).toMatchObject({ dag: null, newToInitiative: true });
    expect(report.hospitals[0]!.needsAttention).toBe(true);
    expect(report.hospitals[0]!.notes).toEqual([
      'No data access group in the SOAR REDCap project yet: may need a new one.',
    ]);
  });

  it('notes a form with nobody asking for REDCap', () => {
    const report = buildAccessReport({
      ...base,
      forms: [form({ champions: [champ({ dashboardAccess: true })] })],
    });
    expect(report.hospitals[0]).toMatchObject({
      needsAttention: true,
      notes: ['No one asked for REDCap data entry access.'],
    });
  });

  it('explains a Turning the Tide continuation, which has no team and needs nothing', () => {
    const report = buildAccessReport({
      ...base,
      enrolledLastYear: new Set([enrollmentKey('h2', 'TTT')]),
      forms: [form({ hospitalId: 'h2', initiativeCode: 'TTT', tttContinuationAttested: true })],
    });
    expect(report.people).toEqual([]);
    expect(report.hospitals[0]).toMatchObject({
      dag: 'example_hospital_b',
      newToInitiative: false,
      redcapRequests: 0,
      tttContinuation: true,
      needsAttention: false,
    });
    expect(report.hospitals[0]!.notes[0]).toMatch(/^Continuing Turning the Tide: /);
  });

  it('skips blank roster rows', () => {
    const report = buildAccessReport({
      ...base,
      forms: [form({ champions: [champ({ name: ' ', email: '', redcapAccess: true })] })],
    });
    expect(report.people).toEqual([]);
    expect(report.hospitals[0]).toMatchObject({ needsAttention: true, notes: ['No team listed on the form.'] });
  });
});
