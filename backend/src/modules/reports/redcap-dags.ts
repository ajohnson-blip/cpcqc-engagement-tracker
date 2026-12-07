/**
 * Each REDCap project's data access group (DAG) for a hospital, by CHA ID.
 *
 * A copy of the crosswalks the CHA nightly script uses
 * (cha-service/app/crosswalk.*.json), keyed the way the tracker can look a
 * hospital up: `hospitals.cha_hospital_id`. The syncs' own maps list only the
 * hospitals each sync scores (SOAR's has its 16 monthly hospitals), so a
 * hospital returning to an initiative would have no DAG there. This lists every
 * DAG in each project. TtT's is the monthly hospital project's DAG.
 *
 * redcap-dags.test.ts fails when this drifts from CHA's crosswalks: change
 * those first, then this.
 */
export const REDCAP_DAG_BY_CHA_ID: Record<'TTT' | 'SPARK' | 'SOAR' | 'NEST', Record<string, string>> = {
  TTT: {
    '300': 'advent_health_avis',
    '302': 'hca_skyridge',
    '308': 'good_samaritan',
    '345': 'banner_fort_collin',
    '346': 'uc_health_highland',
    '412': 'childrens_hospital',
    '428': 'denver_health',
    '432': 'medical_center_of',
    '440': 'lutheran_medical_c',
    '472': 'presbyterianst_luk',
    '488': 'rose_medical_cente',
    '500': 'saint_joseph_hospi',
    '502': 'uchealth_longs_pea',
    '508': 'swedish_medical_ce',
    '512': 'university_hospita',
    '524': 'boulder_community',
    '548': 'north_colorado_med',
    '552': 'platte_valley_medi',
    '588': 'sterling_regional',
    '632': 'uchealth_memorial',
    '644': 'parkview_medical_c',
    '656': 'prowers_medical_ce',
    '684': 'san_luis_valley_he',
    '752': 'montrose_memorial',
    '768': 'st_marys_hospital',
    '772': 'st_vincent_hospita',
    '776': 'southwest_health',
    '780': 'vail_health',
    '860': 'advent_health_litt',
    '868': 'valley_view_hospit',
  },
  SPARK: {
    '300': 'adventhealth_avist',
    '312': 'st_anthony_summit',
    '327': 'st_francis_hospita',
    '428': 'denver_health',
    '540': 'longmont_united_ho',
    '568': 'east_morgan_county',
    '572': 'st_elizabeth_hospi',
    '604': 'wray_community_dis',
    '644': 'parkview_medical_c',
    '676': 'st_thomas_more_hos',
    '684': 'san_luis_valley_he',
    '748': 'mercy_hospital',
    '752': 'montrose_regional',
    '868': 'valley_view_hospit',
  },
  SOAR: {
    '300': 'advent_health_avis',
    '306': 'advent_health_park',
    '308': 'good_samaritan_med',
    '318': 'medical_center_ofb',
    '342': 'advent_health_cast',
    '345': 'banner_fort_collin',
    '346': 'uc_health_highland',
    '374': 'uchealth_greeley',
    '428': 'denver_health',
    '432': 'medical_center_of',
    '436': 'mountain_ridge',
    '440': 'lutheran_medical_c',
    '496': 'st_anthony_north_h',
    '500': 'saint_joseph_hospi',
    '502': 'uchealth_longs_pea',
    '508': 'swedish_medical_ce',
    '540': 'longmont_united',
    '548': 'north_colorado_med',
    '552': 'platte_valley_medi',
    '556': 'poudre_valley_hosp',
    '572': 'st_elizabeth_hospi',
    '588': 'sterling_regional',
    '604': 'wray_community_dis',
    '632': 'uchealth_memorial',
    '656': 'prowers_medical_ce',
    '680': 'heart_of_the_rocki',
    '684': 'san_luis_valley_he',
    '708': 'aspen_valley_hospi',
    '712': 'delta_hospital',
    '716': 'community_hospital',
    '724': 'gunnison_valley_he',
    '752': 'montrose_memorial',
    '764': 'uchealth_yampa_val',
    '768': 'saint_marys_hospit',
    '776': 'southwest_health',
    '780': 'vail_health_hospit',
    '868': 'valley_view_hospit',
  },
  NEST: {
    '308': 'good_samaritan_med',
    '327': 'st_francis_hospita',
    '428': 'denver_health',
    '552': 'platte_valley_medi',
    '604': 'wray_community_dis',
    '716': 'community_hospital',
    '752': 'montrose_regional',
    '768': 'saint_marys_hospit',
    '868': 'valley_view_hospit',
  },
};

/** The hospital's DAG in that initiative's REDCap project, or null if it has none yet. */
export function redcapDagFor(initiativeCode: string, chaId: string | null): string | null {
  if (!chaId) return null;
  const project = REDCAP_DAG_BY_CHA_ID[initiativeCode as keyof typeof REDCAP_DAG_BY_CHA_ID];
  return project?.[chaId.trim()] ?? null;
}
