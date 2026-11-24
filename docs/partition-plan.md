# REDCap partition — plan

**Status:** phases 1–5 have passed their checkpoints and phase 6 is built —
see "Build phases". CHA runs the script nightly in Microsoft Fabric and
delivers to the Engagement Tracker Workspace; cutover (phase 7) is next.
**Date:** 22 October 2026; status updated 24 November 2026
**Supersedes:** the on-demand assessment service described in contract v1

---

## Summary

A single Python script at CHA runs nightly, reads REDCap for all four programs,
and produces one assessment file. CHA decides where that file is written and
whether it is delivered onward. The tracker's Engagement Tracker Workspace
receives the file and builds its sync previews from it. That workspace holds no
REDCap credentials and never contacts REDCap.

Program managers keep the workflow they have today — preview, override, apply,
finalize. What changes is where the preview's data comes from: last night's
file rather than a live REDCap query.

---

## What changed from v1, and why

| | v1: on-demand service | v2: nightly file |
|---|---|---|
| Trigger | PM presses sync | Scheduled, once a night |
| At CHA | An internet-reachable service, always running | A script that runs and exits; no listening port |
| Freshness | Live | Up to ~24 hours old — **accepted** |
| If CHA is unavailable | Nobody can sync | PMs sync from the most recent file |
| What leaves CHA | Transient responses | One inspectable file per night |
| Validation by CHA IT | A network service holding REDCap tokens | A batch job with outbound-only traffic |

The change was proposed because a batch job is considerably easier for CHA IT
to validate. The rules, the output shape, and the division of responsibility
between CHA and the tracker are unchanged from v1.

---

## Where each part runs

| Component | Runs on | Holds REDCap credentials | Contacts REDCap |
|---|---|---|---|
| Assessment script | CHA | yes | yes, nightly |
| Output file | CHA-chosen location | — | — |
| Tracker — My Workspace | Render (current production) | yes, until cutover | yes, until cutover |
| Tracker — Engagement Tracker Workspace | Render | **no** | **never** |

My Workspace keeps querying REDCap directly (`SYNC_SOURCE=redcap`) until the
new path has been shown to agree with it. The Engagement Tracker Workspace runs
`SYNC_SOURCE=cha` from the start.

---

## Decisions taken

1. **The output location is set by CHA**, through a variable in the script's
   configuration, so it is fully in CHA's control.
2. **Next-morning visibility is acceptable.** A PM will not see a submission
   until after the following night's run.
3. **Approved packages only:** Python 3.13.5, pandas 2.2.3, requests 2.32.3,
   python-dotenv 1.1.0. Tests use the standard library's `unittest` so that
   running them needs nothing further.
4. **TtT spans three REDCap projects** — hospital, patient, and CHoSEN Dyadic.
5. **Delivery is an outbound HTTPS POST** to the tracker (`DELIVERY_URL`) —
   CHA's preference, pending CHA IT approval.
6. **Alerting uses B and C** (see "Failure handling and alerting"). Alerts go
   to Luis Montes and Jamie Arroway (jarroway@cpcqc.org), so they do not
   depend on one person being available.
7. **The previous program year is assessed in January and February.**
8. **An attestation's year comes from its code.** `month_year_nontsv` codes
   1–12 are January–December 2026 in the SOAR data dictionary. 2027 continues
   at 13 — codes 13–24 are to be added, not 1–12 relabelled — the same pattern
   as TtT's monthly form. Both the script and the tracker read each code's
   month and year from the data dictionary, refuse a dictionary whose labels
   break that pattern, and flag an attestation whose code the dictionary does
   not define rather than guess. Each attestation counts in exactly one year.
   **The 2027 codes must be in the form before hospitals enter December 2026
   attestations in January.**
9. **SOAR's crosswalk is complete.** The 16 active hospitals are tracked; the
   other 21 in the project are listed as known but not tracked
   (`"tracked": false`) and skipped without a warning, so a warning fires only
   for a data access group nobody has listed. When a hospital joins the active
   cohort, its entry changes to tracked.
10. **UCHealth Memorial:** CHA ID `632` remains the combined record through
    December 2026. From January 2027, `632C` (Central) and `632N` (North), both
    with parent CHA ID 632 so CHA and CDPHE linkage still rolls up. IDs are
    strings.
11. **Service tokens** for the nightly job are issued by the REDCap project
    administrator. The TtT hospital-project token needs the Export and Logging
    rights.
12. **Files are kept for one year.** The tracker deletes received files older
    than a year whenever a new one arrives; the audit log's record of each
    delivery stays. CHA keeps its nightly files for a year as its own
    housekeeping — the script never deletes anything in `OUTPUT_DIR`.
13. **The annual readiness assessment (HRA) stays outside this work** for now.

---

## The output location

The script writes its file to a location CHA sets. Two kinds of location are
possible using only the approved packages:

| Location | How | Library |
|---|---|---|
| A filesystem path — local disk or a mounted network share | write the file | standard library |
| An HTTPS endpoint | POST the file | `requests` |

Locations reached through a vendor SDK — S3, Azure Blob, SharePoint or OneDrive
through Microsoft Graph — would need a library outside the approved list, which
would itself need CHA IT approval.

**The tracker runs on Render and cannot read a path on CHA's network.** So
whatever CHA chooses for its own copy, the tracker only receives the file if it
is delivered to somewhere the tracker can reach.

**Proposed:** two independent settings, both CHA's.

- `OUTPUT_DIR` — where the script writes each night's file. CHA's retained,
  inspectable copy. Required.
- `DELIVERY_URL` — if set, the script also POSTs the same file to the tracker.
  If unset, nothing leaves CHA and delivery is CHA's to arrange by other means.

This keeps CHA in full control of both where the file lives and whether it is
sent, and it needs nothing beyond `requests`.

**Built as proposed.** The tracker receives the file at
`/integrations/cha/assessment-files`, authenticated with a token shared with
CHA.

**Decided:** the outbound POST is CHA's preference, pending CHA IT approval. A different location is
possible but changes both sides — another library at CHA, and a matching reader
in the tracker.

---

## Per-program sources

| Program | REDCap project(s) | Token(s) | Read | Notes |
|---|---|---|---|---|
| **SPARK** | SPARK | `REDCAP_SPARK_TOKEN` | `quarterly_measures`: submission date, IPV gate, events | Aggregate counts, not patient-level. Longitudinal — only `*_data*` events are quarterly submissions. The script requests the 74 data fields and the date by name; the tracker's direct path still exports the whole form. |
| **NEST** | NEST | `REDCAP_NEST_TOKEN` | `safe_sleep_audit`, `chart_reviews` | Repeating instruments. Race, ethnicity, language and payor are required fields, so they are retrieved to test for presence; their values are never used or sent. |
| **SOAR** | SOAR | `REDCAP_SOAR_TOKEN` | `ntsv_cesarean_section`, `no_ntsv_csections` | Age, delivery date and gestational age are required fields, retrieved for presence only. Reference implementation already written. |
| **TtT** | Hospital, Patient, CHoSEN Dyadic | three tokens — see below | monthly hospital form, its data dictionary and its log; patient form; Dyadic maternal form | The most involved program. Ported last. |

---

## TtT in detail

| | Hospital project | Patient project | CHoSEN Dyadic project |
|---|---|---|---|
| Token | `REDCAP_TTT_HOSPITAL_TOKEN` | `REDCAP_TTT_PATIENT_TOKEN` | `REDCAP_TTT_DYADIC_TOKEN` |
| Form | `co_aim_sud_learning_collaborative_monthly_hospital` | `co_aim_sud_quantitative_patientlevel_data` | `chosen_sud_maternal` |
| Hospitals | all TtT | all except Denver Health | **Denver Health only** |
| Used for | submission, completeness, positive screens | eligible patient forms | Denver Health's eligible patient forms |
| Eligibility field | — | `sample_check_patient` | `sample_check_mat` |
| Qualifying substance codes | — | 1, 2, 4, 5, 6, 8, 9 | 1–6 |
| REDCap instance | shared CPCQC instance | shared CPCQC instance | **may differ** — `REDCAP_TTT_DYADIC_API_URL` |

Points that are easy to get wrong:

- **The two substance-code lists must not be unified.** The checkbox field has
  the same name in both projects, `substances_used_2___N`, but the codes mean
  different things. In Dyadic, 7 is alcohol, 8 nicotine and 9 cannabis, all
  excluded; in the patient project 8 and 9 qualify.
- **The Dyadic project is shared with other collaboratives.** Only rows in
  Denver Health's data access group are used — `denver_health_medi` there,
  confirmed by CHA, and recorded in the script's TtT crosswalk.
- **Dyadic's record-ID field may not be called `record_id`**, so it is not
  requested by name.
- **Submission dates come from REDCap's logging API**, as the earliest
  "Create Record" entry per record — not from a field. The hospital-project
  token therefore needs the *Logging* user right as well as Export, granted by
  the REDCap project administrator. If the log is unavailable, timeliness for
  that run is reported as unknown rather than failing the program.
- **Any other read failing fails TtT for that run** — the hospital project,
  its dictionary, the patient project or Dyadic. Linkage without the Dyadic
  forms would read as Denver Health missing its patient forms. The tracker
  keeps using the newest successful file and says that a newer run failed.
- **Required fields come from the live data dictionary**: fields marked
  required on the monthly hospital form, excluding `@HIDDEN` fields and
  `tot_anx_scrnd`.
- **The linkage check** compares positive SUD screens on the hospital report
  against eligible patient forms. Falling below the floor makes the month
  incomplete; falling below the one-form-per-positive ideal is reported but
  does not block. The counts come from patient-level records, which is why the
  calculation has to happen at CHA.

---

## Failure handling and alerting

**One program failing does not block the others.** Each program's result in
the file carries its own status. If the TtT pull fails, SOAR, SPARK and NEST
still land, and the tracker shows the TtT failure on TtT's sync page only.

**A schema violation rejects the whole file.** That is a different kind of
failure: it means the script produced something the contract does not allow,
which is a defect rather than a REDCap outage, and output from a script in that
state should not be accepted at all.

**A script cannot report that it did not run.** It can report its own errors,
but if the machine was off or the schedule was deleted, nothing is produced and
nothing is sent. Absence can only be noticed by whoever expects the file. So
detection has to happen on the receiving side as well as at CHA.

Three layers, not mutually exclusive:

| | What catches it | Covers | Needs |
|---|---|---|---|
| **A** | The script exits non-zero; CHA's scheduler is configured to email on failure | REDCap errors, failed delivery, bad configuration | CHA's scheduler, nothing new in the script |
| **B** | Every tracker preview shows the file's age, and warns when it is older than a threshold | Everything, but only when a PM looks | Tracker change only |
| **C** | A small daily job on the tracker side checks the newest file's age and emails a configured address when it is stale | Everything, including the script never running, without anyone having to look | A Render cron job; uses the tracker's existing email |

**Decided:** B and C; A at CHA's discretion. C is the only layer that catches
the script never running. Alerts go to Luis Montes and Jamie Arroway
(jarroway@cpcqc.org).

**B is built:** every SOAR preview shows when CHA's file was produced and how
old it is, warns when it is more than 30 hours old, and warns when a newer run
for that program failed. **C is built** (phase 6): a Render cron job on the
Engagement Tracker Workspace runs `backend/scripts/cha-freshness-ping.sh` each
morning, which asks the backend (`POST /integrations/cha/freshness-check`) to
check the newest file. The backend emails `CHA_ALERT_TO` when the file is more
than 30 hours old, a program's run in it failed, or a program is missing from
it, and every morning while that lasts. A check that can't warn anyone — the
backend unreachable, no recipients, the email refused — fails the cron run,
so it shows in Render.

---

## Safeguards

Carried over from v1:

- **Minimum necessary.** Each program requests exactly the fields its rules
  read, by name, with no form parameter — REDCap returns the union of named
  fields and every field on a named form, so sending both restricts nothing.
- **No record identifiers in the output**, and no dates of birth or delivery,
  ages, race, ethnicity, language, payor, or free text from any record.
- **Error messages describe a response, never quote it.**

New with a batch design:

- **No intermediate files containing record-level data.** REDCap exports stay
  in memory. The only file the script writes is the assessment output. A batch
  script's natural shape is export-to-CSV-then-process, so this is stated
  explicitly.
- **The tracker validates strictly.** Any field the contract does not define
  causes the file to be refused rather than stored. This is a second line of
  defence: a stray field — `delivery_date` copied into an assessment by
  mistake, say — cannot reach the tracker's database.
- **Every preview shows when its data was produced**, so nobody mistakes last
  night's file for live data.
- **Finalization checks the file's age.** See below.

---

## Timing

**Run after midnight Mountain time.** This matters because of finalization.

Finalizing a month locks its tasks against future syncs. Suppose the script
ran at 11pm, and a hospital submitted on time at 11:30pm on deadline day. The
next morning a PM applies and finalizes from that file: the hospital shows as
not submitted, and the lock stops the following night's file from correcting
it. Running after midnight means a file produced the day after a deadline
includes everything submitted on the deadline day.

As a backstop, the tracker **asks for confirmation before finalizing a month
whose tasks were last synced from data produced before the end of that
month's deadline day**, Mountain time — the same confirm-to-lock step it
already uses for a month with unresolved tasks. Every Apply records, for each
month it covered, when its data was produced and the deadline it was judged
against; finalizing checks the most recent. Per month rather than per task,
because an Apply leaves unchanged tasks untouched although the newer data
confirmed them.

**Year rollover.** December's data arrives in January, and submissions can be
late, so the script assesses the previous program year as well as the current
one in January and February, overridable with `PROGRAM_YEARS`. This counts
nothing twice: a case's month comes from its delivery date, and an
attestation's month and year from its code.

---

## What carries over from work already done

| | Carries over | Replaced |
|---|---|---|
| **CHA script** | SOAR rules (`soar.py`), the REDCap client's logic, the crosswalk, the output shape, the test cases | The web service (`main.py`, `auth.py`). FastAPI, pydantic and httpx, none of which is on the approved list — replaced with `requests`, standard-library dataclasses and `python-dotenv`. pytest replaced with `unittest`. |
| **Tracker** | The adapter that turns assessments into the grid, `SYNC_SOURCE`, the per-environment design | The HTTP client that called CHA. Replaced by an endpoint that receives the file and a table that stores it. |

Tracker settings: `CHA_ASSESSMENT_URL` and `CHA_ASSESSMENT_TIMEOUT_MS` retire,
since the tracker no longer calls out. `CHA_ASSESSMENT_TOKEN` stays, but changes
role: it becomes the token the tracker checks when CHA delivers a file, rather
than one it presents when calling CHA.

---

## Build phases

Each phase ends at a checkpoint before the next starts.

1. **CHA script, SOAR only.** Rework the existing SOAR code into a command-line
   script using only the approved packages. Writes the file to `OUTPUT_DIR`;
   POSTs to `DELIVERY_URL` when set.
   *Built.* *Checkpoint passed:* run at CHA against live REDCap, the results
   matched CHA's own pipeline for every hospital-month of the 16 tracked
   hospitals — submitted, complete, record counts, attestations and earliest
   submission date. Missing-field groups were not compared, since CHA's
   pipeline records only counts; phase 3 compares them against the tracker.

2. **Tracker receives and uses the file.** Ingest endpoint, storage table,
   strict validation, the SOAR sync reading the newest file on the Engagement
   Tracker Workspace, file age on every preview, the finalization warning.
   *Built and deployed.* *Checkpoint passed (24 Nov 2026):* CHA IT approved
   the script, which now runs nightly in CHA's Microsoft Fabric instance
   (reported as script `0.6.0-fabric`: the same script, renamed for where it
   runs). Its first delivery (18 Nov) carried all four programs, and previews
   render on the Engagement Tracker Workspace from the nightly file once its
   backend has `SYNC_SOURCE=cha`.

3. **SOAR parity.** Compare SOAR previews from My Workspace (direct REDCap)
   and the Engagement Tracker Workspace (CHA file) for the same program year,
   hospital by hospital and month by month. Resolve every disagreement.
   *Checkpoint passed (24 Nov 2026):* each card's "Download preview (.csv)"
   was saved on both workspaces the same morning and compared row by row: all
   192 SOAR hospital-months (16 hospitals, Jan–Dec) agree on every assessment
   column — decision, cases, attestations, completeness, missing fields, first
   entry date, deadline, timeliness. The last entry date is display-only and
   not in contract v2, so it is blank from CHA's file. Task-status differences
   all came from the Engagement Tracker Workspace's older copy of the data,
   not from the file.

4. **NEST, then SPARK**, each through the same parity check.
   *NEST built:* the script assesses NEST (both forms, the event-based month,
   the methodology's required fields), and the tracker's NEST sync reads it
   from the file as SOAR's does. NEST assessments carry per-form counts
   (`forms`), since the tracker reports which form is missing when only one
   arrived. *Checkpoint:* Luis runs NEST against live REDCap and compares it
   with his pipeline; then NEST parity.
   *SPARK built:* the script assesses SPARK (the event-based quarter, CHA's
   row-selection rule, 56 required fields plus 18 when IPV screening is
   implemented), and the tracker's SPARK sync reads it from the file. SPARK
   assessments carry `fields_required` for percent-complete, and competing
   records as a count. *Checkpoint:* as for NEST.
   *Checkpoints passed (24 Nov 2026):* Luis's live runs matched his pipeline,
   and the parity comparison agreed on every assessment column for all 99 NEST
   hospital-months (9 hospitals, Jan–Nov) and all 44 SPARK hospital-quarters
   (11 hospitals, Q1–Q4).

5. **TtT**, last — three projects, the logging API, the Dyadic differences.
   *Built:* the script reads the hospital project (its dictionary for the
   required fields, its log for submission dates), the patient project and,
   for Denver Health, the Dyadic project; it joins them on CHA ID through a
   crosswalk keyed by hospital, with each project's groups. Patient-level rows
   are reduced to group, delivery month and eligibility as they are read.
   TtT assessments carry `linkage`, and the tracker checks its flags against
   the counts on receipt. The tracker's TtT sync reads it from the file as the
   others do; no patient-level record reaches the tracker on this path.
   *Checkpoint:* Luis runs TtT against live REDCap and compares it with his
   pipeline — including Denver Health's Dyadic forms — then TtT parity.
   *Checkpoints passed (24 Nov 2026):* Luis's live run matched, and all 264
   TtT hospital-months (24 hospitals, Jan–Nov) agreed on every assessment
   column, including positive screens, patient forms and both linkage checks.

6. **Alerting** — the staleness job and its recipients. *Built* (see
   "Failure handling and alerting"). Setup on the Engagement Tracker
   Workspace: the backend needs `CHA_CHECK_TOKEN`, `CHA_ALERT_TO` and a
   working `SENDGRID_API_KEY`; a cron job (branch `partition-redcap`, root
   `backend`, command `sh scripts/cha-freshness-ping.sh`, daily at 15:00 UTC,
   8 am Mountain standard time) needs `CHA_CHECK_URL` and the same
   `CHA_CHECK_TOKEN`. Append `?test=true` to `CHA_CHECK_URL` for one run to
   get a test email.

7. **Cutover.** The Engagement Tracker Workspace becomes production; My
   Workspace's REDCap tokens are removed. Production's data is copied into
   the Engagement Tracker Workspace's database first — a rehearsal copy now,
   and a final one after a short pause on edits — so PMs' work and everyone's
   logins carry over.

---

## Open questions

1. **Delivery approval** — CHA IT's approval of the outbound HTTPS POST.
2. **CHoSEN Dyadic instance** — whether the Dyadic project is on the same
   REDCap instance as CPCQC's projects. If not, `REDCAP_TTT_DYADIC_API_URL`
   names it.
3. **Run time** — a specific time after midnight Mountain that suits CHA's
   systems.
4. **The 2027 attestation codes** — the REDCap project administrator adds
   `month_year_nontsv` codes 13–24, labelled January–December 2027, before
   January. Until then a 2027 attestation cannot be entered; once they are
   added, nothing else changes.
5. **Memorial from 2027** — in SOAR, whether Central and North get separate
   data access groups, and if so their names. In TtT, North's group in the
   hospital project, and which of the two patient-project groups,
   `uchealth_memorial` and `uchealth_memorialb`, is whose. Until then CHA ID
   632 covers both.
6. **NEST's 2027 events** — NEST's reporting month comes from the REDCap
   event. When the project's 2027 monthly events are created, their names are
   added to the script and the tracker together; until then, data entered
   against them is reported, not counted.
7. **TtT's `tot_dep_scrnd`** — whether total depression screened stays a
   required field, as the data dictionary marks it, or is excluded as
   `tot_anx_scrnd` is. Both the script and the tracker currently require it.
