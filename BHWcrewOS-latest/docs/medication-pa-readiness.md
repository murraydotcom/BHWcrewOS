# Prior authorizations in Clinical Intelligence

The 24-Hour Encounter Operations page suggests a prior authorization (PA) when a note has a new medication, a restart, a switch to a different medication, or a coverage problem. A suggestion is information only. A PA is counted, dated and tracked after a person starts it. It does **not** declare that prior authorization is required until staff record a patient-specific response from an authorized external source.

## Workflow

1. On the chart, **Tasks, AVS & drafts** lists what the note suggests, with the drug, the sentence it came from, the plan on file and what is missing about the insurance. After a switch, the suggestion is for the new drug. Coverage wording that names no medication, such as an MRI that needs approval, shows as one suggestion too. The strip beside sign-off mentions "1 possible PA to look at" and nothing alarms.
2. A person chooses **Start prior authorization** or **Not needed**. Starting records who and when, creates the **Medication PA readiness + staff handoff** task and draft, and sets the first follow-up 24 hours later. Not needed keeps that drug quiet on that visit; a different drug is suggested again, and **Show again** brings it back. A case started by mistake comes off the list with **Not needed, take off the list** until a provider signs it or it is submitted; what was entered is kept.
3. The case carries forward exact encounter evidence for common questions: request details, diagnosis/indication, symptoms and functional impact, prior therapies and response, allergies/contraindications, objective findings, quantity/duration, and clinical rationale.
4. High-frequency medication groups add review prompts for information commonly requested for GLP-1/incretin, ADHD, antipsychotic, migraine, and insomnia medications. These prompts are readiness aids, not payer coverage criteria.
5. Exact questions obtained from a payer portal, fax, call, or other authorized source can be pasted one per line. Clinical Intelligence turns them into answer fields and suggests an answer only when it can map that question to already documented encounter evidence. The provider must verify each suggestion.
6. Missing answers stay visibly marked for the prescribing clinician. The case cannot move to **Ready for MA / front desk** until every provider question is answered or marked not applicable and the provider attests to the packet.
7. The MA/front desk records the payer and line of business, pharmacy-benefit identifiers, the benefit-check source, restrictions, and whether PA is confirmed as required or not required.
8. If PA is required, staff submit through the currently authorized external path (CharmHealth, Surescripts portal, CoverMyMeds, payer/PBM portal, fax, or phone) and record the confirmation/reference, submission time, next action, follow-up, and decision.
9. Started cases appear in the **Prior authorizations** section (`workflow.html#prior-auth`), one list across patients with tiles for open, overdue, needs provider answers, with staff, waiting on the payer and approvals to renew. The banner above the visit queue reads from the same list and shows only while a started case is open or due for renewal. The medication task remains open while a case is ready, submitted, pending, denied, or under appeal. It completes only after approval, an externally confirmed no-PA-required result, or a documented closed outcome.
10. The follow-up date staff enter sets when a case counts as overdue. Until one is entered, a case is due 24 hours after someone started it. If a next action date is entered too, the earlier of the two counts.
11. An approved case with an expiration date shows a renewal reminder in the queue from 30 days before, marked urgent from 7 days before and after it expires. The visit stays in the Open view for that time even if it is closed. The reminder ends when staff enter the renewed date, when a later visit for the same patient has an approval for the same drug that runs longer, or when the case is closed because the drug was stopped. An approval saved without a date asks for one.
12. Documentation can close after the Charm draft is verified while the encounter remains **Orders/forms pending**. It closes fully when downstream tasks are complete.
13. **Start a prior authorization** in the section makes one by hand for a patient with a visit in CrewHQ, open or closed: a medicine, imaging or a test, a procedure, equipment, or therapy. A case already open for the same patient and drug or service is opened instead of making a second.
14. Something the note doesn't say goes to the provider with **Add question** on the case.

## Closed and signed visits

A case is saved beside its visit. Starting or updating one on a closed or signed visit changes only the case list and the activity history. The note, codes, status, documents and sign-off stay as they were.

## Cases opened before staff could start one

CrewHQ used to open a case for each new or switched drug. One with nothing entered by a person now shows as a suggestion. One with an answer, date, stage, coverage check, submission or decision stays started. If it is unclear, it stays started. No record is deleted.

## Not included yet

- A patient with no visit in CrewHQ. That needs a saved record apart from the visit in `bhw-rcm-platform`.
- Suggesting imaging or other services from the orders list. Staff start those by hand.

## Included payer catalog

The payer selector distinguishes the plans BHW identified as current priorities: Maryland Medicaid, Maryland Physicians Care, CareFirst Community/Medicare Advantage/commercial, Alterwood, UnitedHealthcare Medicaid/Medicare/commercial, Humana Medicare/commercial, Cigna, Aetna Medicare/commercial, Medicare plans not yet identified, and Carelon/CarelonRx as a benefit administrator. Plan name, member ID, BIN, PCN, Rx group, Medicare contract ID, and PBP ID remain encounter-specific fields.

## Guardrails

- The payer/PBM or pharmacy response for the patient's current benefit is authoritative. Static rules, medication names, and dated formularies never prove that PA is required.
- Continue/refill language by itself does not create a suggestion. Explicit coverage language still does.
- A new dose, time of day, or form of the same drug ("sertraline changed from 50 mg to 100 mg", "metformin to metformin ER") does not create one either. A sentence with two switches suggests the first one, so put each switch on its own line.
- Suggested answers use only documented encounter content and reviewed patient-registry context. Unanswered questions remain blank.
- The staff handoff cannot change the prescription or clinical rationale.
- A staff member cannot record **PA required — externally confirmed** or **No PA required — externally confirmed** based only on a dated formulary clue.
- Submitted, pending, approved, denied, or appeal stages require an external submission method, time, and confirmation/reference; a decision time is also required for approval or denial.
- The case history records stage changes, and edited provider answers survive subsequent encounter-intelligence refreshes.
- A saved case follows its drug, not its place in the medication list. If the note changes from one drug to another, the new drug is a fresh suggestion, and an approval stays in the list with the drug it was given for.
- Editing the note updates the medication, order, referral and follow-up lists, the case and the draft after-visit summary. Lines a person typed into those lists stay.
- BHW Cloud stores the cases with the encounter (`cloud/rcm-api/medication-pa-record.mjs` in `bhw-rcm-platform`). A new stage, source or submission method has to be added there too, or it is saved as the default.

## Standards path

The workbench stores payer identity, clinical answers, exact payer questions, evidence, submission metadata, status, and follow-up independently of any single vendor. A future approved connector can map this record to NCPDP Formulary & Benefit, Real-Time Prescription Benefit, and SCRIPT electronic prior-authorization transactions through Surescripts, CoverMyMeds, the EHR, or another approved trading partner. Until that certified connection is active, submission and status updates remain supervised manual steps, and the workbench never represents them as automated.
