# BHW MIPS operational readiness — 2026 close / 2027 start

**Status:** shadow preparation only. No formal election, submission, score, improvement-activity attestation, or production patient-data activation is authorized by this document.

## 2026 close
- Final PY2026 low-volume and special-status checks verified 2026-12-16: opt-in eligible (individual and group), small practice and HPSA; one of three thresholds exceeded. Initial PY2027 results are identical, but provisional. QP/APM determination may change.
- Before any submission, practice owner must establish HARP/QPP Security Official access, confirm actual Medicare billing TIN and clinician/NPI reassignment roster, and compare individual versus group reporting.
- 2026 MVP window closed November 30, 2026. Traditional MIPS data-submission window: January 4–March 31, 2027. Payment year 2028 if formally opted in. Do not elect until validated data and a conservative score projection are reviewed by practice owner.
- Quality: generally six qualifying measures (at least one outcome/high priority), full year denominator, 75% completeness per measure. Four mapped MVP-oriented shadow measures are **not** a six-measure Traditional MIPS submission plan.
- Improvement activity: assess actual dated evidence of a qualifying activity already performed for its required period; standard 90-day window had to begin by Oct 3. Group attestation additionally requires the applicable clinician participation. No retroactive fabrication or assumption from billing volume.
- PI automatically reweighted for confirmed small practice unless qualifying PI data submitted; cost from CMS when applicable.
- If 2026 data is insufficient, retain shadow readiness and evaluate voluntary reporting only after accuracy validation; do not elect opt-in solely to report incomplete data.

## Draft Traditional MIPS CQM review list
Check actual collection type and 2026 specifications, eligible population/encounter, exclusions, exceptions, data completeness, benchmarks, case minimum and chart evidence before selecting these six. Use all eligible payers when required by the chosen CQM specification, not the Medicare-labelled registry alone. No listed measure is approved for submission.

| ID | Candidate | Evidence to validate |
|---|---|---|
| 001 | Diabetes glycemic status >9% (inverse outcome) | Diagnoses, qualifying encounters, dated A1c/GMI, missing results, exclusions. |
| 236 | BP control (outcome) | Hypertension timing, qualifying encounters, most recent qualifying BP, exclusions. |
| 134 | Depression screening and follow-up | Tool, date, result, positive-screen follow-up plan, exclusions/exceptions. |
| 130 | Current medications documented | Visit-level review of medication list and required attributes; documented exceptions. |
| 226 | Tobacco screening and cessation | Date, tobacco status, qualifying cessation intervention and 3 submission strata; scoring vs completeness rate are distinct. |
| 317 | Elevated BP screening with indicated follow-up | Visit-level BP and follow-up, eligible in-person encounter and measure-specific exclusions. |

Q112 breast screening and Q113 colorectal screening remain important population-health targets. Their PY2026 **MIPS CQM and/or claims** specifications have MVP-only restrictions; do not use those specifications for Traditional MIPS. Determine if another eligible collection type exists and is supported before selecting. Q112 MIPS CQM denominator age is 41–74 at period start, not 50–74.

## 2027 workflow starting January 1
1. Owner/RCM: verify 2027 preliminary QPP roster and special status; choose reporting level and collection pathway. Decide on submission intermediary or verified CEHRT-supported eCQM route, if applicable. Do not assume an EHR is certified or that its report supports the current year.
2. Owner/clinical lead: approve a year-specific six-measure Traditional MIPS list or eligible alternative. CMS 2027 final rule introduces at least one specialty-specific core measure: verify actual 2027 requirements and measures before selecting. Do not automatically carry forward 2026 specs.
3. Health Core/CharmHealth: structured source mapping for patient identity, visits, provider, diagnosis, dated labs/vitals, screenings, treatment/follow-up, preventive evidence, medication reconciliation. Verify actual CharmHealth export/report support and reconcile outside evidence. Use synthetic fixtures before deployment; no production PHI without existing authorization.
4. RCM: validate encounter/claim attribution, billing TIN/clinician roster and collection-type denominators; distinguish denominator exclusions, exceptions, met/not-met, unreported and unresolved cases. Keep claims data as supporting evidence, not a substitute for clinical truth.
5. CrewOS: assign verified gaps to staff; monthly quality huddle, reconcile all eligible cases, record changes and audit samples, never mark clinical completion just because an outreach task closed. Prefer protected aggregate API for the Command Center over downloading the entire patient roster; absent feed means unavailable, not zero. Track actual qualifying improvement activity, start date, participating clinicians, evidence and completion.
6. Before reporting: freeze year/version and reporting level, validate minimums and completeness, load officially published benchmark/scoring resources, reconcile with submission intermediary and CMS feedback, and obtain practice owner approval for election/submission. No guessed CMS points.

## Evidence and sources
- [QPP eligibility determination](https://qpp.cms.gov/eligibility-participation/eligibility/determination)
- [QPP timeline](https://qpp.cms.gov/resources/timeline)
- [Small practices](https://qpp.cms.gov/resources/small-practice)
- [Quality requirements](https://qpp.cms.gov/reporting-requirements/ways-to-report/traditional-mips/quality)
- [Improvement activities](https://qpp.cms.gov/reporting-requirements/ways-to-report/traditional-mips/improvement-activities)
- [QPP measures inventory](https://qpp.cms.gov/reporting-requirements/measures-activities/explore)
- [2027 rule](https://www.cms.gov/medicare/payment/fee-schedules/physician/federal-regulation-notices/cms-1848-f)
- [System access](https://qpp.cms.gov/data-management/system-access)

**Acceptance gates:** no patient records accessed during this audit; no submission integration activated; no final score asserted. Projected score and real measure completeness cannot be reported until the protected, year-specific aggregate evidence feed is validated. Authenticated QPP access remains an owner action.
