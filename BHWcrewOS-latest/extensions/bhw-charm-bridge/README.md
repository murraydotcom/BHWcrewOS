# BHW Charm Draft Bridge 0.4 — Guided Pilot

This Manifest V3 browser extension carries one provider-approved BHW encounter through an exact-match, two-click Charm workflow. The first click starts in CrewHQ Encounter Operations (`crewhq.bhwmedical.org/provider/workflow.html`) or the RCM platform's workflow page. The bridge reuses or opens Charm, locates the exact patient and encounter, fills only the approved draft fields, and shows one final unsigned-save confirmation inside Charm.

## Safety boundary

- Runs only on the BHW workflow pages (`crewhq.bhwmedical.org`, `bhwcrewos.netlify.app`, `rcm.bhwmedical.org`), `*.charmhealth.com`, and `*.charmtracker.com`.
- Makes no direct network requests. A single active packet is kept in Chrome's session-only extension storage for no more than 30 minutes and is removed after verified completion.
- Requires a provider-approved BHW packet plus the exact Charm Patient Record ID, date of service, and provider.
- Opens only a unique exact patient/encounter match. Missing or ambiguous evidence stops the workflow.
- Enters text only into clearly labeled note, CPT/HCPCS, and ICD-10-CM fields and verifies that every approved value remains present before enabling save.
- Saves only through one unambiguous `Save`, `Save Draft`, or `Save as Draft` control. A generic `Save` is eligible only when it shares the encounter action area with separate `Preview`/`Print` and `Sign` controls.
- Requires one explicit final confirmation inside Charm immediately before saving.
- Advances BHW only after Charm shows new save confirmation and the chart remains unsigned.
- Never clicks Sign, Submit, Approve, Prescribe, Transmit, Release, File for Review, Close, Finish, or a claim action.
- If it cannot identify every required field or exact code value, it stops without saving.

## Install for the pilot

1. Download and unzip the 0.4 pilot package from CrewHQ → Encounter Operations → Bridge setup.
2. In Google Chrome, open `chrome://extensions`.
3. Turn on **Developer mode**.
4. If an older pilot copy (0.2 or 0.3) is installed, remove it. Select **Load unpacked** and choose the new unzipped `bhw-charm-bridge` folder. Chrome extensions are loaded from folders; there is no separate upload step.
5. Pin **BHW Charm Draft Bridge (Pilot)** to the toolbar.
6. Test first with a synthetic training encounter.

## Use

1. In CrewHQ Encounter Operations, audit and approve the encounter. The bridge searches Charm by the Patient Registry MRN when one is stored, and otherwise by the BHW patient ID (BHW####), which is the Charm Patient Record ID at BHW.
2. Choose **Send to Charm & prepare draft**. The bridge opens or reuses Charm, searches that ID, opens only one exact date/provider encounter, and prepares the approved note and codes.
3. Review the highlighted note, CPT/HCPCS, and ICD-10-CM values in Charm. Choose **Confirm exact match & save unsigned draft** in the BHW review panel.
4. Charm must show new saved/unsigned evidence before the bridge marks the BHW handoff complete. The encounter can then move to its next workflow owner.

The extension popup contains the former copy/paste workflow under **Manual fallback**. Use it only if the guided handoff cannot start; manual fallback still requires a personal patient/encounter match and a separate BHW confirmation.

CharmHealth interfaces can change. If the bridge stops because a structured diagnosis or procedure picker cannot be confirmed, do not save the chart. Report the field or button labels shown in Charm so the exact mapping can be added and retested with synthetic data.
