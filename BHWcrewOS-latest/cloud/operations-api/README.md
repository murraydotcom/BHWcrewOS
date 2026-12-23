# BHW Operations API

This Cloud Run service is the Google-native system of record for operational
patient requests, their work tasks, communication history, and approved public
website content. It uses the
same protected Firestore database as the migrated patient registry, but it does
not own patient demographics, medications, clinical documentation, claims, or
HR data.

## Boundaries

- `patients` remains the authoritative migrated Google registry. This service
  only verifies and references `BHW####` document IDs.
- Medication content and medication-status routing stay in the separate patient
  HTML/medication service already under development.
- RCM is a downstream specialist destination. `targetSystem: "rcm"` creates an
  operational handoff marker; this API does not write claims, remits, or RCM
  workflow state.
- WelcomeToBHW is HR-only and is not called by this service.
- Google Chat is a no-PHI mirror with role/service-line routing, actionable
  cards, and CrewOS deep links. CrewOS/Firestore remains authoritative.
- Team Notes are immutable, request-linked internal staff coordination records
  with @mentions, per-person read markers, and metadata-only audit events. They
  never dispatch to Google Chat, Dialpad, or the patient-facing app.
- Patient SMS uses Dialpad only. State-specific templates avoid equating PA
  submission with approval or referral transmission with scheduling.
- Automation fails closed when disabled or unconfigured, and applies consent,
  suppression, quiet-hours, safety-hold, cooldown, and idempotency controls.
- `websiteContent` is public-site material only. Signed-in staff may draft it;
  only operations managers and executives may publish or archive it. Public
  reads expose only published, currently effective records and never patient data.

## Authentication

- CrewOS routes use a five-minute HMAC token with audience
  `bhw-operations-cloud`, minted only after a valid CrewOS staff session.
- `POST /v1/intake/patient-requests` is server-to-server. Care Connect sends
  `Authorization: Bearer <CARE_CONNECT_INTAKE_SECRET>`,
  `X-BHW-Client-Id: care-connect`, and a stable `Idempotency-Key`.
- `POST /v1/intake/health-core-follow-up` is a separate server-to-server intake.
  It accepts only deterministic work items tied to an exact provider-signed
  Health Core note version and never sends a patient notification directly.
- Direct browser/mobile Firestore access remains denied. Cloud Run uses its
  service account and Google Cloud IAM.

## Environment

| Variable | Purpose |
| --- | --- |
| `GOOGLE_CLOUD_PROJECT` | BHW Google Cloud project |
| `FIRESTORE_DATABASE` | Named Firestore DB; currently `bhw-rcm-prod` |
| `CREWOS_OPERATIONS_TOKEN_SECRET` | Shared only with the CrewOS token exchange |
| `CARE_CONNECT_INTAKE_SECRET` | Shared only with the Care Connect server/bridge |
| `CARE_CONNECT_PATIENT_IDENTITY_SECRET` | Separate Care Connect credential for verified-contact patient matching |
| `PATIENT_PORTAL_PILOT_ENABLED` | Organization kill switch for real-patient identity resolution; defaults to disabled |
| `HEALTH_CORE_RELAY_URL` | Optional Health Core address (https). When set, mybhw.com's nutrition questionnaire is relayed to Health Core with this service's Google identity; this service account needs `roles/run.invoker` on Health Core. Off when unset |
| `CARE_CONNECT_CLIENT_ID` | Optional; defaults to `care-connect` |
| `FRONT_DESK_INTAKE_SECRET` | Server-only secret used by the Front Desk referral bridge |
| `FRONT_DESK_CLIENT_ID` | Optional; defaults to `front-desk-os` |
| `HEALTH_CORE_FOLLOW_UP_INTAKE_ENABLED` | Master gate for signed-note follow-up intake; defaults off |
| `HEALTH_CORE_FOLLOW_UP_INTAKE_SECRET` | Dedicated server-only secret shared only with Health Core |
| `HEALTH_CORE_FOLLOW_UP_CLIENT_ID` | Optional; defaults to `health-core` |
| `ALLOWED_ORIGINS` | Comma-separated exact CrewOS origins for staff browser calls |
| `PATIENT_WORKFLOW_AUTOMATION_ENABLED` | Automatic workflow SMS gate; anything except `true` suppresses automatic sends |
| `PATIENT_MANUAL_SMS_ENABLED` | Staff-composed, no-PHI SMS gate; defaults to the automatic workflow setting when omitted |
| `PATIENT_MEDICATION_SMS_ENABLED` | Narrow automatic SMS gate for protected medication-form requests only; defaults off and does not enable other workflow messages |
| `PATIENT_CONTENT_FRESH_MINUTES` | Freshness window for new-submission Chat/SMS handling; older catch-up records are linked without generating new alerts (default 15 minutes) |
| `PATIENT_PORTAL_URL` | HTTPS secure patient-page link used by no-PHI templates |
| `PATIENT_NOTIFICATION_RULES_JSON` | Optional rule enable/template/cooldown overrides |
| `SMS_TIME_ZONE` | Quiet-hours timezone; defaults to `America/New_York` |
| `SMS_QUIET_HOURS_START` / `SMS_QUIET_HOURS_END` | Quiet-hours window; defaults to `20:00` / `08:00` |
| `PATIENT_CHECKIN_OUTREACH_ENABLED` | Weekly check-in reminder gate for active care-program patients; anything except `true` sends nothing |
| `PATIENT_CHECKIN_OUTREACH_SYNTHETIC_ONLY` | Defaults to `true`: only BHW0000 is considered and it is recorded as a preview without calling Dialpad. Set `false` only after consent records and Dialpad are confirmed |
| `PATIENT_CHECKIN_OUTREACH_PROGRAMS` | Comma-separated care programs that get the weekly reminder; defaults to `RPM,CCM` |
| `PATIENT_CHECKIN_OUTREACH_DAY` | Local weekday to send (0 Sunday to 6 Saturday); defaults to `1` (Monday). Later runs in the same week catch anyone not yet texted |
| `PATIENT_CHECKIN_URL` | HTTPS myBHW check-in link in the reminder; falls back to `PATIENT_PORTAL_URL` |
| `PATIENT_CHECKIN_OUTREACH_TEMPLATE` | Optional no-PHI override of the reminder text; must keep `{{patientPortalUrl}}` |
| `WORKFLOW_DISPATCH_AUDIENCE` | HTTPS audience for the Cloud Scheduler OIDC token |
| `WORKFLOW_DISPATCH_SERVICE_ACCOUNT` | Exact scheduler service-account email allowed to dispatch queued messages |
| `WORKFLOW_DISPATCH_SECRET` | Optional legacy shared-secret dispatcher authentication; prefer OIDC |
| `DIALPAD_TOKEN` / `DIALPAD_FROM` | Approved Dialpad SMS credentials/from number |
| `DIALPAD_WEBHOOK_SECRET` | Verifies signed Dialpad inbound/status callbacks |
| `DIALPAD_API_BASE` | Optional Dialpad API base; HTTPS only |
| `GOOGLE_CHAT_ENABLED` | Master Google Chat dispatch gate |
| `GOOGLE_CHAT_AUTH_AUDIENCE` | Audience used to verify Google Chat interaction tokens |
| `GOOGLE_CHAT_SPACES_JSON` | Team/service-line to `spaces/...` routing map |
| `GOOGLE_CHAT_DEFAULT_SPACE` | Optional safe fallback Chat space |
| `GOOGLE_CHAT_STAFF_ROLES_JSON` | Staff email to CrewOS role mapping for card actions |
| `GOOGLE_CHAT_CARD_UPDATES_ENABLED` | Gates API-based card edits after initial send |
| `CREWOS_REQUESTS_URL` | HTTPS deep-link base for Patient Requests |

Use Secret Manager references when setting both secrets on Cloud Run. The
service account needs only the Firestore permissions required for the listed
collections. Do not put either secret or a service-account key in the repo.

## Routes

| Route | Caller | Purpose |
| --- | --- | --- |
| `GET /health` | Health check | Service readiness, no patient data |
| `GET /v1/public/site-content?siteId=care-connect` | Public Care Connect server | Published, currently effective announcements, resources, and allowlisted practice details only |
| `GET/POST /v1/site-content` | CrewOS | List Google-backed website content or create a no-PHI draft |
| `GET/PATCH /v1/site-content/:id` | CrewOS | Read or version-save one draft with expected-version conflict protection |
| `POST /v1/site-content/:id/actions` | CrewOS | Submit for review, return to draft, publish, or archive; publishing is restricted to operations managers/executives |
| `GET /v1/contracts/communication-foundation` | CrewOS | Current enums/schema version |
| `POST /v1/intake/patient-requests` | Care Connect server | Atomic request + triage task + inbound communication + audit |
| `POST /v1/intake/front-desk-referrals` | Front Desk server bridge | Create one matched referral workflow record only after validated referral-document generation |
| `POST /v1/intake/health-core-follow-up` | Health Core server | Retry-safe CrewOS work item for a selected reminder, warm handoff, internal referral, whole-person-care/SDOH need, or education need from an exact signed note |
| `POST /v1/intake/front-desk-patient-requests` | Front Desk server bridge | Create one matched or unresolved inbound fax/email request in the authoritative queue |
| `POST /v1/intake/front-desk-referrals/:id/actions` | Front Desk server bridge | Record referral sent/ready/scheduled milestones without exposing the server secret |
| `POST /v1/patient-identity/resolve` | Care Connect server, after OTP verification | Unique active Google patient-registry match using direct contact + DOB |
| `GET/PUT /v1/patient-portal-access/:BHW####` | CrewHQ | Review or update the adult Primary Care pilot gate; invitation copy is preview-only and never sent by this API |
| `GET/POST /v1/patient-requests` | CrewOS | List or create operational requests; verified staff can view the shared queue while each response's `canAct` flag preserves provider action boundaries |
| `POST /v1/patient-content-projections` | CrewOS server | Retry-safe metadata-only projection of a protected patient HTML submission into one request plus one inbound communication reference; clinical answers remain in the source service |
| `GET /v1/patient-requests/:id` | CrewOS | Read one request with its current role-specific `canAct` flag |
| `POST /v1/patient-requests/:id/actions` | CrewOS / Chat | Assign, start, milestone, resolve, reopen, escalate, unassign, connect an unmatched request to one active existing Registry patient, or perform an operations-only audited type correction |
| `POST /v1/patient-requests/:id/notify` | CrewOS | Apply the current safe template through the approved channel |
| `POST /v1/patient-requests/:id/messages` | CrewOS | Send an attested no-PHI manual SMS through Dialpad |
| `GET /v1/patient-requests/:id/communications` | CrewOS | Read inbound/outbound delivery and suppression history |
| `GET/POST /v1/patient-requests/:id/team-notes` | CrewOS | Read or add protected, request-linked internal staff notes; never dispatches externally |
| `POST /v1/patient-requests/:id/team-notes/read` | CrewOS | Advance the signed-in staff member's per-request unread marker |
| `PATCH /v1/patient-requests/:id/status` | CrewOS | Validated state transition and timestamp/audit update |
| `POST /v1/patient-requests/:id/tasks` | CrewOS | Add a linked task |
| `GET /v1/tasks` | CrewOS | Filter by status, team, or request |
| `PATCH /v1/tasks/:id/status` | CrewOS | Validated task transition and audit update |
| `GET/POST /v1/communications` | CrewOS | Read or record compatibility communications |
| `GET /v1/notification-rules` | CrewOS | Read effective receipt/progress/waiting/completed rules |
| `PATCH /v1/notification-rules/:id` | Operations | Change one safe notification rule |
| `POST /v1/chat/events` | Google Chat | Verified app installation, messages, and card actions |
| `POST /v1/webhooks/dialpad` | Dialpad | Verified inbound SMS, STOP/START, and delivery updates |
| `POST /v1/workflow/dispatch` | Scheduler | Dispatch quiet-hours messages that are due |
| `POST /v1/workflow/weekly-checkins/run` | Scheduler (same identity as dispatch) | Send this week's no-PHI check-in reminder to active care-program patients; run daily mid-morning, sends once per patient per week |
| `GET /v1/weekly-checkins/status` | CrewOS | This week's enrolled patients and whether their reminder went out; no names, numbers or answers |

The intake request must use a stable idempotency key. Replaying the same key and
same normalized body returns the original request. Reusing the key with different
content returns `409`.

The referral-only intake route rejects generic submissions unless its protected
metadata confirms a Front Desk referral document and destination. Request-type
correction is restricted to operations roles, preserves nuanced waiting and
completed states by refusing unsafe conversion, resets ownership, reroutes the
Chat mirror, and never triggers a patient SMS.

Existing-patient connection never creates or edits a Patient Registry record.
It accepts only an active canonical `BHW####` record, refuses the reserved
synthetic identity and already-linked work, commits with request-version
protection, and performs no patient or Google Chat notification.

FrontDeskOS is the unworked intake view. Starting a request removes it from
that view while retaining it in Patient Requests with status history. After an
accepted manual SMS is recorded, FrontDeskOS supplies its communication ID to
the start action; the API verifies the outbound log entry and suppresses a
second automatic patient notification before moving the request to in-progress.
Manual replies have their own activation gate so staff can intentionally reply
without enabling broader automatic workflow notifications. Consent, opt-out,
verified-destination, quiet-hours, no-PHI, and idempotency controls still apply.

## Firestore documents

All operational records are flat, versioned documents. `websiteContent` stores
plain-text public content, schedules, lifecycle state, and staff ownership.
`auditEvents` are
metadata-only: they include actor, resource, BHW ID, transition, and timestamp,
but never message bodies, names, phone numbers, or email addresses.

The additive index manifest in `firestore.indexes.json` must be merged with the
canonical indexes already deployed for the shared named database. Do not replace
the existing database index manifest wholesale.
