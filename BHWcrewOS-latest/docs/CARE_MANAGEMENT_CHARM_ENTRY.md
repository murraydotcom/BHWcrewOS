# Care management: monthly Charm entry sheet

The Care Management Log already saves each patient's monthly program row to BHW Cloud (program, minutes, ICD-10 codes, activities and the billing evidence, including the billing code path). The Charm entry sheet turns those rows into what a biller keys into Charm on the 1st of the month.

## How to use it

1. Open **Care Management Log**, then **Prepare APCM/BHI batch** for last month.
2. Fill in the billing provider, NPI and, if needed, the claim service date. Left blank, the date of service is the last day of the service month.
3. Check the review box, then press **Charm entry sheet (all programs)**.

The download has one line per claim line for each ready patient, and one line per held patient with the reasons. Nothing is sent to Charm or a payer.

## What makes a patient ready

- Every row for that month is **Complete**, with no open evidence gaps or blockers.
- Each billing code meets its minutes, device-data days and interactive-contact rules.
- Enough ICD-10 codes are on the row: two chronic conditions for CCM, G0557 and G0558; one for PCM, BHI, CoCM, CHI/PIN, RPM and RTM.
- Insurance and member ID are on the Patient Registry record.
- No same-month conflicts: APCM with CCM, PCM or navigation; CCM with PCM; BHI 99484 with CoCM; an APCM add-on without an APCM base; two APCM levels.

Add-on codes (99439, 99437, 99489, 99425, 99427, 99494, 99458, 98981) are only counted when the row's billing path names them. If the minutes would support one that isn't named, the sheet says so instead of adding it.

Review notes flag what the sheet can't check: that each ICD-10 code is a current chronic condition, QMB status for G0558, a behavioral diagnosis for BHI or CoCM, and APCM on a non-Medicare plan.

TCM is left out because it is billed from its face-to-face visit, not at month close.

Each packet also carries a `bhw-charm-draft/v1` draft (`approved: false`) for a later Charm Draft Bridge step.

Code: `engine/care-charm-packet.mjs`. Tests: `test/care-charm-packet.test.mjs` (synthetic patient BHW0000 only).

## The billing template fills itself from the log

Coordinators log each encounter in the Care Management Log, so the log stays the source. In the Care Management Toolkit's **Monthly Documentation Template**, pick the patient and the month, then press **Fill from care log**. It fills blank fields only and adds rows:

- programs checked and codes selected (APCM level, BHI/CoCM add-on, RPM, CCM, PCM, CoCM)
- service month, consent date, initiating visit
- CCM, PCM and CoCM minutes; RPM transmission days
- ICD-10 codes into the conditions tables
- one communication-log row per logged program (date, program and minutes, assigned person, activities)

What the log doesn't hold stays for the coordinator: condition names, the 12-month and risk answers, goals and transitions, RPM device details and behavioral care team roles. Nothing is saved or sent.

Code: `engine/care-template-fill.mjs`, `billing-toolkit-care-log.mjs`. Tests: `test/care-template-fill.test.mjs` (BHW0000 only).
