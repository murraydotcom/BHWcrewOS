# CrewHQ to Cloud Run: first isolated ANA slice

Status: source preparation, **not deployed or clinically activated**. This is a
review-only candidate, not the complete CrewHQ migration and not proof of cloud
save/read-back. It reuses the existing ANA worksheet and unchanged ICAP and
evidence-first engines from main after #278.

## Boundaries

- Verify the signed Google IAP JWT (issuer, exact audience, signature, expiry)
  and an explicit individual reviewer-email allowlist. Unsigned email headers,
  CrewOS session tokens and domain membership are not sufficient.
- The app exposes only the worksheet, its two clinical JavaScript assets,
  a minimal health response and a no-authority preview-session response.
- Do not publish the repository root: Netlify functions, server code, credentials,
  Registry, Patient 360, chat, alerts and unrelated files are not served.
- All APIs and legacy `/.netlify/functions/*` calls fail closed. No production
  upstreams, storage clients, secret values or clinical tokens are present.
- Original PIN gate and unrelated launchers are omitted **only from the
  authenticated preview response**, not modified in the production worksheet.
- A visible fictional-data/no-save banner and same-origin API restriction label
  the boundary. Use fictional findings only; this is not a clinical record.

## Why cloud persistence is a separate next slice

The existing `positive-ana-record.js` rejects BHW0000 and lists clinical
questionnaire responses before filtering by patient. Do not reuse its production
Cloud path for synthetic migration acceptance, relax its real-patient boundary,
or create a fake success receipt. Before adding persistence, use a reviewed,
named isolated database, BHW0000-only request checks, exact patient-scoped reads,
server-derived clinical output, immutable/versioned records, role/attestation
checks and audit evidence. The test identity must not reach the live Registry or
the live questionnaire-response collection.

## Local source checks

From `BHWcrewOS-latest`:

```sh
node --test cloud/crewhq-preview/test/*.test.mjs test/positive-ana-evidence-first.test.mjs test/positive-ana-completeness.test.mjs
node scripts/inventory-crewhq-hosting.mjs
```

The auth tests inject fixture claims; they do not prove that deployed IAP or
Google certificate verification is configured correctly. The HTTP tests use
localhost, synthetic requests and no upstream services. They cannot authorize
clinical activation.

## Build and candidate deployment gate

Build context is `BHWcrewOS-latest`; Dockerfile is
`cloud/crewhq-preview/Dockerfile`. It copies only the runtime source, locked
dependencies, worksheet and two required assets, and runs as the non-root Node
user. Cloud Run must use PORT and listen on 0.0.0.0, as server.mjs does.

Required settings (names only): `SYNTHETIC_ONLY=true`, exact 40-character
`SOURCE_SHA`, `PREVIEW_IAP_AUDIENCE`, `PREVIEW_REVIEWER_EMAILS`.

An authorized cloud operator must first record the approved project, region,
service identity, private ingress/IAP design, reviewer accounts, build identity,
budget guardrail and current revision/traffic baseline. This candidate needs no
Firestore, Storage, Secret Manager or clinical API grants. Do not reuse an
overprivileged clinical identity. Do not create public unauthenticated access.
Deploy as a separate tagged candidate with no **existing production** traffic;
verify actual effective IAP and direct-origin denial rather than relying on a
deployment command alone. No DNS/domain, existing traffic or patient-access
change is part of this source package.

Before review, record source SHA, image digest, service/revision, tag URL, IAP
audience/allowlist evidence, traffic, test timestamp, executor and expected/actual
results. Reject missing/forged/expired/wrong-audience assertions and unapproved
reviewers. Verify the original worksheet produces the intended synthetic
differential, retains Labcorp pattern/titer options, and every save/message
attempt remains unavailable. Capture no credentials or patient data.

## Migration register

| Dependency | Existing responsibility | Migration gate |
| --- | --- | --- |
| Staff PIN/session | CrewOS signed session | Explicit Google identity-to-staff/role mapping; preview access must not mint clinical authority |
| Patient Registry | Canonical selection | Exact-patient authorized adapter; no name-only matching; BHW0000 fixture first |
| ANA record API | Normalize, derive, save, read-back | Isolated test repository and immutable receipt; preserve historical records |
| Care API/Step 5 | Patient link and response | Separate consent, revocation/expiry and approved delivery test; not enabled here |
| Patient 360 | Saved clinical review | Exact-patient read-back and display acceptance after persistence |
| Netlify Blobs | Nutrition invitation records | Migrate token hashes, expiry/status/revocation; do not copy email or tokens into logs |
| Netlify database | Possible operational-storage dependency; package presence is not proof of live use | Verify actual use; inventory schemas, row ownership, migration counts and compatible recovery before cutover |
| Scheduled functions | Monthly care rows | Reviewed Cloud Scheduler equivalents; prevent duplicate execution during dual hosting |
| Webhooks/email | Dialpad, fax, invitations and other integrations | Preserve signature verification, consent, retries and idempotency; keep real outbound off during UAT |
| Domains/redirects | CrewHQ, patient site and routes | Reproduce routing/security headers; switch only after accepted paired journeys |

The inventory script reports direct source references only. No complete
dependency-migration claim is made from that scan.

## Source checkpoint — December 13, 2026

Baseline: main `85fb4fea739086e6db949ba78a09ab9007634da1` (merged #278).
The source inventory identifies 61 function entry points, one configured monthly
schedule and direct Netlify storage imports in dpc, morning-huddle and
nutrition-invite. This is not a live configuration or data audit.

29 focused local checks pass: 22 original ANA checks plus seven preview-boundary
checks, including an offline signed/tampered JWT fixture through the real Google
authentication library. No Google credentials, real IAP session, clinical
records or external services were used. The full CrewHQ suite was not rerun for
this scaffold. GitHub CI additionally builds the container; a passing container
build still does not establish deployed authentication or clinical readiness.

## Official references

- https://docs.cloud.google.com/iap/docs/signed-headers-howto
- https://docs.cloud.google.com/run/docs/container-contract
- https://docs.cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration

Next sequence: authenticated review-only candidate -> isolated BHW0000 ANA
save/read-back -> Patient 360 read-back -> wider CrewHQ/Registry and operational
migration -> Care Connect -> RCM frontend. Reconcile existing Google services;
do not build duplicate canonical clinical stores. Real-patient activation and
domain cutover remain separate approvals.
