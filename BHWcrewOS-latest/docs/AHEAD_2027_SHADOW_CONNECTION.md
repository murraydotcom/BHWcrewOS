# PY2027 Maryland AHEAD quality readiness

Companion to Health Core's AHEAD quality readiness branch. Keep the existing Quality Command Center as the operational surface. It now displays all 8 Maryland Medicaid quality measures with clinical and claims tracks distinct. No Notion calls, new patient registry, manual duplication, external submission or official score are introduced. Existing MIPS display is unchanged.

The protected GET bridge uses the existing staff session verifier only, validates a fixed 2027 query, approved role and explicit SYNTHETIC_AHEAD_QUALITY_ENABLED=true, then sends a 60-second purpose-scoped request to the configured Health Core HTTPS origin. Health Core additionally requires SYNTHETIC_ONLY=true, checks purpose, role, patient boundary and returns an aggregate. The bridge allowlists status metadata and refuses official rates or submission-ready state. If the route is unavailable, the screen displays unavailable, not zero. Health Core authenticates the staff purpose token; infrastructure/DNS/outer IAM compatibility must be verified in the existing protected synthetic environment before enabling either flag. Never loosen IAM, IAP, or live-data restrictions.

- Automatic refresh on page open, visibility restoration, and every five visible minutes; on-demand refresh; clears when hidden.
- Aggregate synthetic-readiness-only JSON download, never QRDA and never official.
- No real patient data, actual claims, clinical edits, patient panel upload, or data submission.
- Unit test: `node --test test/ahead-quality-summary.test.js`.
- Deployment gates: paired Health Core changes reviewed, private connectivity validated, synthetic smoke test, schedule approval and official reporting spec validation. Both flags off by default; no deploy in this patch.
