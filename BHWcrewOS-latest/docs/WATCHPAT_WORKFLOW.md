# WatchPAT ordering and follow-up · BHW0000 pilot

## Scope and release gate

CrewHQ → Patients & Follow-up → WatchPAT Sleep Testing. This is an authenticated synthetic workflow backed by the existing Google Operations API `patientRequests`, task projections and metadata audit records. These rehearsal records are omitted from the ordinary live patient-request list and available via the dedicated WatchPAT source filter. It is intentionally **BHW0000 only**. No device, order, result, patient message, claim, chart write or portal request is transmitted. A milestone labeled as a submission or approval is a simulated checkpoint, not an actual clinical signature or vendor confirmation. The dedicated API contract fails closed if the cloud workflow is not deployed. Do not enter real names, identifiers, or reports into this preview.

## End-to-end staff coordination

1. Identify potential adult HSAT candidate; clinician evaluates indications and suitability, documents signed order or redirects to lab/specialist. Screening instruments alone are not diagnostic.
2. Once BHW approves live access in a separate release, authorized staff manually submit the signed order in CloudPAT and verify portal confirmation. Never share logins or mark as sent solely because a case was entered.
3. Track ZOLL Laboratory Services' prior authorization/coverage status and shipment/education. No promise of insurance payment or patient cost.
4. Track study completion and receipt of the **interpreted** report; file it in the approved chart manually.
5. Treating provider reviews and documents plan. Negative, inconclusive, or technically inadequate HSAT requires an in-lab PSG plan (AASM guidance). Significant cardiorespiratory disease, chronic opioid use, suspected hypoventilation, neuromuscular weakness, prior stroke or severe insomnia may warrant PSG initially; other complex cases require clinician review.
6. Staff document results communication and follow-up after provider review, then close only after the loop is complete. A provider may redirect/defer with a documented alternative plan and follow-up.

The pilot records stage, responsible user, timestamps, structured evidence type, blocker and due date, report category and plan type, and uses optimistic version checking plus action idempotency. Default recheck intervals are suggested calendar-day operational targets, not clinical urgency thresholds or vendor guarantees. Direct urgent clinical concerns through the BHW escalation policy immediately; the pilot never sends messages or alerts. Staff can claim/track jobs, but only the authenticated provider role can attest provider approval, result review, or redirection. Admin access alone is not clinician authorization.

## Acceptance and live activation work

- Review PR and deploy only in a protected synthetic test environment. Verify the `/v1/watchpat/contract` endpoint and the linked CrewHQ page. Run the BHW0000 lifecycle using separate staff and provider identities; verify persistence on refresh and audit trail.
- Confirm all individual CloudPAT invitations, registration corrections, vendor kit model, portal workflow and access permissions; confirm the eligibility/authorization and report-delivery process and privacy/BAA requirements.
- Confirm staff credentialing/permissions and signed-order workflow in the actual chart; verify patient registry identity linkage, chart/report storage and approved patient-contact process. Review clinical exclusions, escalation policy, follow-up ownership, and intervals with the medical director.
- Explicit BHW clinical/security sign-off and separate reviewed release required to remove hardcoded synthetic boundary. No production or PHI processing is enabled by this PR; no vendor API has been verified. Prevent auto-submission or duplicate billing in any future integration.

References: [WatchPAT 400 brochure](https://www.itamar-medical.com/professionals/watchpat-400/), [ZOLL WatchPAT Solutions](https://www.itamar-medical.com/watchpat-solutions/), [AASM diagnostic testing guideline](https://pmc.ncbi.nlm.nih.gov/articles/PMC5337595/). The workflow is based on BHW's confirmed IDTF enrollment approach; device model and portal authorization remain pending.
