import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REDCAP_DAG_BY_CHA_ID, redcapDagFor } from './redcap-dags.js';

const CHA_APP = new URL('../../../../cha-service/app/', import.meta.url);
const read = (file: string) => JSON.parse(readFileSync(new URL(file, CHA_APP), 'utf8'));

describe.skipIf(!existsSync(new URL('crosswalk.soar.json', CHA_APP)))('REDCAP_DAG_BY_CHA_ID', () => {
  it.each(['SOAR', 'SPARK', 'NEST'] as const)('matches CHA’s %s crosswalk', (code) => {
    const crosswalk = read(`crosswalk.${code.toLowerCase()}.json`) as Record<string, { cha_id: string }>;
    const expected = Object.fromEntries(Object.entries(crosswalk).map(([dag, v]) => [String(v.cha_id), dag]));
    expect(REDCAP_DAG_BY_CHA_ID[code]).toEqual(expected);
  });

  it('matches CHA’s Turning the Tide crosswalk (hospital project DAGs)', () => {
    const { hospitals } = read('crosswalk.ttt.json') as {
      hospitals: Array<{ cha_id: string | number; hospital_dag: string | null }>;
    };
    const expected = Object.fromEntries(
      hospitals.filter((h) => h.hospital_dag).map((h) => [String(h.cha_id), h.hospital_dag]),
    );
    expect(REDCAP_DAG_BY_CHA_ID.TTT).toEqual(expected);
  });
});

describe('redcapDagFor', () => {
  it('looks a hospital up by CHA ID in that initiative’s project', () => {
    const [chaId, dag] = Object.entries(REDCAP_DAG_BY_CHA_ID.NEST)[0]!;
    expect(redcapDagFor('NEST', chaId)).toBe(dag);
    expect(redcapDagFor('NEST', ` ${chaId} `)).toBe(dag);
  });

  it('is null without a CHA ID, a DAG, or a known initiative', () => {
    expect(redcapDagFor('SOAR', null)).toBeNull();
    expect(redcapDagFor('SOAR', 'EX-001')).toBeNull();
    expect(redcapDagFor('OTHER', '300')).toBeNull();
  });
});
