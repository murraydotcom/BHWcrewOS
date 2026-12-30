import crypto from "node:crypto";
import { WATCHPAT_STAGES, WATCHPAT_REDIRECT, WATCHPAT_BLOCKERS, WATCHPAT_REPORT_OUTCOMES, WATCHPAT_FOLLOWUP_DAYS, WATCHPAT_ROLES } from "./watchpat-workflow.mjs";
import { normalizeStaffRole } from "./workflow-automation.mjs";

import {
  PATIENT_REQUEST_STATUSES,
  PATIENT_REQUEST_TYPES,
  TASK_STATUSES,
  TASK_TYPES,
  COMMUNICATION_CHANNELS,
  COMMUNICATION_DIRECTIONS,
  COMMUNICATION_STATUSES,
  SCHEMA_VERSION,
  assertBhwPatientId,
  apiError,
  requireIdempotencyKey,
} from "./schema.mjs";
import { buildPatientRequestBundle } from "./domain.mjs";
import { createBlueprintTaskHandler } from './blueprint-task-app.mjs';
import { verifyCrewToken, verifyIntakeClient, verifyPatientIdentityClient } from "./auth.mjs";
import { buildBillingToolkitAuditEvent } from "./billing-toolkit-audit.mjs";
import {
  patientIdentityReference,
  patientPortalAccessForStaff,
  patientPortalInvitationPreview,
  requirePatientPortalApprover,
  sanitizePatientIdentity,
} from "./patient-identity.mjs";
import { assertGuardianLinkId, guardianLinkForStaff } from "./guardian-links.mjs";
import { createHealthCoreRelay } from "./health-core-relay.mjs";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_BULK_BODY_BYTES = 2 * 1024 * 1024;
const MAX_BULK_RECORDS = 300;

async function mapLimit(items, limit, worker) {
  const output = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor++;
      output[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return output;
}

function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function allowedOrigins(environment) {
  return String(environment.ALLOWED_ORIGINS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function corsHeaders(request, environment) {
  const origin = request.headers.get("origin") || "";
  if (!origin || !allowedOrigins(environment).includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key, X-BHW-Client-Id",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
    Vary: "Origin",
  };
}

async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > maxBytes) throw apiError(413, "payload_too_large", "request body is too large");
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("object required");
    return value;
  } catch {
    throw apiError(400, "bad_json", "request body must be a JSON object");
  }
}

function queryFilters(url) {
  return Object.fromEntries([...url.searchParams.entries()].filter(([, value]) => value !== ""));
}

function staffActor(request, environment, now) {
  return verifyCrewToken(request.headers.get("authorization"), environment.CREWOS_OPERATIONS_TOKEN_SECRET, { now: now().getTime() });
}

function intakeActor(request, environment) {
  return verifyIntakeClient(
    request.headers.get("authorization"),
    environment.CARE_CONNECT_INTAKE_SECRET,
    request.headers.get("x-bhw-client-id"),
    environment.CARE_CONNECT_CLIENT_ID || "care-connect",
  );
}

function frontDeskReferralActor(request, environment) {
  return verifyIntakeClient(
    request.headers.get("authorization"),
    environment.FRONT_DESK_INTAKE_SECRET,
    request.headers.get("x-bhw-client-id"),
    environment.FRONT_DESK_CLIENT_ID || "front-desk-os",
  );
}

function healthCoreFollowUpActor(request, environment) {
  return verifyIntakeClient(
    request.headers.get("authorization"),
    environment.HEALTH_CORE_FOLLOW_UP_INTAKE_SECRET,
    request.headers.get("x-bhw-client-id"),
    environment.HEALTH_CORE_FOLLOW_UP_CLIENT_ID || "health-core",
  );
}

function requireHealthCoreFollowUpIntent(body = {}) {
  const link = body.healthCoreFollowUp && typeof body.healthCoreFollowUp === "object" ? body.healthCoreFollowUp : {};
  const requestType = String(body.requestType || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const kind = String(body.workflowContext?.kind || "").trim().toLowerCase().replace(/[\s_]+/g, "-");
  const priority = String(body.priority || "routine").trim().toLowerCase();
  const noteId = String(link.noteId || "").trim();
  const signedVersion = Number(link.signedVersion);
  const signedContentHash = String(link.signedContentHash || "");
  const itemId = String(link.itemId || "").trim();
  const itemKind = String(link.itemKind || "");
  const expectedId = `hc-followup-${crypto.createHash("sha256")
    .update(`${noteId}:${signedVersion}:${signedContentHash}:${itemKind}:${itemId}`)
    .digest("hex").slice(0, 40)}`;
  if (String(body.id || "") !== expectedId
    || body.bhwPatientId !== "BHW0000"
    || !["clinical_review", "general", "referral"].includes(requestType)
    || !["patient-request", "handoff", "referral"].includes(kind)
    || !["routine", "time-sensitive", "urgent"].includes(priority)
    || link.schemaVersion !== 1
    || !noteId
    || !Number.isInteger(signedVersion) || signedVersion < 1
    || !/^[a-f0-9]{64}$/.test(signedContentHash)
    || !itemId
    || !["staff-reminder", "patient-reminder", "routing-request"].includes(itemKind)) {
    throw apiError(400, "health_core_follow_up_intent_required", "a complete signed Health Core follow-up reference is required");
  }
  const exactSource = `Health Core signed note ${String(link.noteId).trim()} v${Number(link.signedVersion)}`;
  const expectedWorkflow = link.itemKind === "staff-reminder"
    ? requestType === "clinical_review" && kind === "patient-request"
    : link.itemKind === "patient-reminder"
      ? requestType === "general" && kind === "handoff" && body.workflowContext?.toDivision === "Care Connect"
      : true;
  if (!String(body.summary || "").trim()
    || body.sourceReference !== exactSource
    || !expectedWorkflow
    || (["handoff", "referral"].includes(kind) && !String(body.workflowContext?.toDivision || "").trim())) {
    throw apiError(400, "health_core_follow_up_intent_required", "signed-note source and follow-up summary are required");
  }
  return { link, requestType, kind, priority };
}

function requireFrontDeskReferralIntent(body = {}) {
  const metadata = body.sourceMetadata && typeof body.sourceMetadata === "object" ? body.sourceMetadata : {};
  const suppliedType = String(body.requestType || "referral").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const sourcePage = String(metadata.sourcePage || "").trim().toLowerCase();
  const documentState = String(metadata.referralDocumentState || "").trim().toLowerCase();
  const destination = String(metadata.referralDestination || "").trim();
  if (suppliedType !== "referral" || sourcePage !== "bhw-front-desk" || documentState !== "generated" || !destination) {
    throw apiError(400, "referral_intent_required", "the referral intake route only accepts generated Front Desk referrals");
  }
}

function workflowActor(actor = {}) {
  return {
    ...actor,
    sub: actor.sub || actor.id || (actor.staffId ? `crew:${actor.staffId}` : "system"),
    name: actor.name || actor.id || "CrewOS",
    role: actor.role || "staff",
  };
}

function proxyAccessEnabled(environment) {
  return String(environment.PATIENT_PORTAL_PROXY_ENABLED || "false").trim().toLowerCase() === "true";
}

function patientIdentityActor(request, environment) {
  return verifyPatientIdentityClient(
    request.headers.get("authorization"),
    environment.CARE_CONNECT_PATIENT_IDENTITY_SECRET,
    request.headers.get("x-bhw-client-id"),
    environment.CARE_CONNECT_CLIENT_ID || "care-connect",
  );
}

export function createOperationsApp({
  repository,
  workflow = null,
  environment = process.env,
  now = () => new Date(),
  idFactory,
  blueprintTasks = null,
  checkinOutreach = null,
  healthCoreRelay = null,
} = {}) {
  if (!repository) throw new Error("repository is required");
  const relayHealthCore = healthCoreRelay || createHealthCoreRelay({ environment });
  const blueprintTaskHandler = createBlueprintTaskHandler({ ...blueprintTasks, environment, now });

  return async function operationsApp(request) {
    const cors = corsHeaders(request, environment);
    try {
      const url = new URL(request.url);
      const blueprintResponse = await blueprintTaskHandler(request);
      if (blueprintResponse) return blueprintResponse;
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (url.pathname === "/health" && request.method === "GET") {
        return json(200, {
          ok: true,
          service: "bhw-operations-api",
          schemaVersion: SCHEMA_VERSION,
          workflowAutomationEnabled: workflow?.automationEnabled === true,
          manualSmsEnabled: workflow?.manualSmsEnabled === true,
          medicationSmsEnabled: workflow?.medicationSmsEnabled === true,
          patientContentFreshMinutes: workflow?.patientContentFreshMinutes || 15,
          weeklyCheckinOutreachEnabled: checkinOutreach?.config?.enabled === true,
          weeklyCheckinOutreachSyntheticOnly: checkinOutreach ? checkinOutreach.config?.syntheticOnly !== false : true,
        }, cors);
      }

      if (url.pathname === "/v1/public/site-content" && request.method === "GET") {
        if (typeof repository.publicWebsiteContent !== "function") {
          throw apiError(503, "site_content_not_configured", "public website content is not configured");
        }
        const content = await repository.publicWebsiteContent(url.searchParams.get("siteId") || "care-connect", { now: now() });
        return json(200, { ok: true, ...content }, {
          ...cors,
          "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300",
        });
      }

      if (url.pathname === "/v1/chat/events" && request.method === "POST") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "Google Chat workflow is not configured");
        return json(200, await workflow.handleChatEvent(request), cors);
      }
      if (url.pathname === "/v1/webhooks/dialpad" && request.method === "POST") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "Dialpad workflow is not configured");
        return json(200, await workflow.handleDialpadWebhook(await request.text()), cors);
      }
      if (url.pathname === "/v1/workflow/dispatch" && request.method === "POST") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "workflow dispatcher is not configured");
        return json(200, await workflow.dispatchDue(request.headers.get("authorization")), cors);
      }
      if (url.pathname === "/v1/workflow/weekly-checkins/run" && request.method === "POST") {
        if (!checkinOutreach) throw apiError(503, "checkin_outreach_not_configured", "weekly check-in outreach is not configured");
        return json(200, { ok: true, ...await checkinOutreach.run(request.headers.get("authorization")) }, cors);
      }
      if (url.pathname === "/v1/weekly-checkins/status" && request.method === "GET") {
        staffActor(request, environment, now);
        if (!checkinOutreach) throw apiError(503, "checkin_outreach_not_configured", "weekly check-in outreach is not configured");
        return json(200, { ok: true, ...await checkinOutreach.status() }, cors);
      }
      if (url.pathname === "/v1/contracts/communication-foundation" && request.method === "GET") {
        staffActor(request, environment, now);
        return json(200, {
          ok: true,
          schemaVersion: SCHEMA_VERSION,
          patientRequestStatuses: PATIENT_REQUEST_STATUSES,
          patientRequestTypes: PATIENT_REQUEST_TYPES,
          taskStatuses: TASK_STATUSES,
          taskTypes: TASK_TYPES,
          communicationDirections: COMMUNICATION_DIRECTIONS,
          communicationChannels: COMMUNICATION_CHANNELS,
          communicationStatuses: COMMUNICATION_STATUSES,
          patientRequestActions: workflow?.requestActions || [],
          notificationAutomationEnabled: workflow?.automationEnabled === true,
          manualSmsEnabled: workflow?.manualSmsEnabled === true,
          medicationSmsEnabled: workflow?.medicationSmsEnabled === true,
          patientContentFreshMinutes: workflow?.patientContentFreshMinutes || 15,
        }, cors);
      }

      if (url.pathname === "/v1/intake/patient-requests" && request.method === "POST") {
        const actor = intakeActor(request, environment);
        const idempotencyKey = requireIdempotencyKey(request.headers.get("idempotency-key"));
        const body = await readJson(request);
        const timestamp = now().toISOString();
        const bundle = buildPatientRequestBundle({ ...body, source: "care-connect" }, actor, { now: timestamp, idFactory, intake: true });
        const result = await repository.createPatientRequest(bundle, {
          scope: `intake:${actor.id}`,
          key: idempotencyKey,
          payloadHash: bundle.payloadHash,
        });
        let automation = null;
        if (workflow && !result.replayed) {
          automation = await workflow.syncCreatedRequest(result.request.patientRequestId, {
            sub: `integration:${actor.id}`,
            name: actor.id,
            role: "system",
            source: "care-connect",
          });
        }
        return json(result.replayed ? 200 : 201, {
          ok: true,
          replayed: result.replayed,
          patientRequest: automation?.request || result.request,
          notification: automation?.notification || null,
          chat: automation?.chat || null,
        }, cors);
      }

      if (url.pathname === "/v1/intake/front-desk-referrals" && request.method === "POST") {
        const actor = frontDeskReferralActor(request, environment);
        const idempotencyKey = requireIdempotencyKey(request.headers.get("idempotency-key"));
        const body = await readJson(request);
        requireFrontDeskReferralIntent(body);
        const timestamp = now().toISOString();
        const bundle = buildPatientRequestBundle({
          ...body,
          requestType: "referral",
          patientMatchStatus: "matched",
          source: "front-desk-os",
          routing: { targetSystem: "crewos", assignedTeam: "referrals" },
        }, actor, { now: timestamp, idFactory, intake: true });
        const result = await repository.createPatientRequest(bundle, {
          scope: `intake:${actor.id}`,
          key: idempotencyKey,
          payloadHash: bundle.payloadHash,
        });
        let automation = null;
        if (workflow && !result.replayed) {
          automation = await workflow.syncCreatedRequest(result.request.patientRequestId, {
            sub: `integration:${actor.id}`,
            name: "Front Desk OS",
            role: "front-desk",
            source: "front-desk-os",
          });
        }
        return json(result.replayed ? 200 : 201, {
          ok: true,
          replayed: result.replayed,
          patientRequest: automation?.request || result.request,
          notification: automation?.notification || null,
          chat: automation?.chat || null,
        }, cors);
      }

      if (url.pathname === "/v1/intake/health-core-follow-up" && request.method === "POST") {
        if (String(environment.HEALTH_CORE_FOLLOW_UP_INTAKE_ENABLED || "false").trim().toLowerCase() !== "true") {
          throw apiError(503, "health_core_follow_up_not_configured", "Health Core follow-up intake is not enabled");
        }
        if (!workflow) throw apiError(503, "workflow_not_configured", "Health Core follow-up routing requires the CrewOS workflow service");
        const actor = healthCoreFollowUpActor(request, environment);
        const idempotencyKey = requireIdempotencyKey(request.headers.get("idempotency-key"));
        const body = await readJson(request);
        const intent = requireHealthCoreFollowUpIntent(body);
        if (idempotencyKey !== body.id) {
          throw apiError(409, "idempotency_key_conflict", "idempotency key must match the deterministic follow-up request ID");
        }
        const systemActor = {
          sub: `integration:${actor.id}`,
          name: "Health Core",
          role: "system",
          source: "health-core",
        };
        let existing = null;
        try { existing = await workflow.getRequest(body.id, systemActor); } catch (error) {
          if (Number(error?.status) !== 404) throw error;
        }
        if (existing) {
          const existingLink = existing.healthCoreFollowUp || {};
          const sameSignedItem = existingLink.noteId === intent.link.noteId
            && Number(existingLink.signedVersion) === Number(intent.link.signedVersion)
            && existingLink.signedContentHash === intent.link.signedContentHash
            && existingLink.itemId === intent.link.itemId
            && existingLink.itemKind === intent.link.itemKind;
          const existingRequestType = String(existing.requestType || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
          const existingKind = String(existing.workflowContext?.kind || "").trim().toLowerCase().replace(/[\s_]+/g, "-");
          if (existing.source !== "health-core"
            || existing.sourceReference !== body.sourceReference
            || existing.summary !== body.summary
            || existingRequestType !== intent.requestType
            || existingKind !== intent.kind
            || String(existing.priority || "routine").trim().toLowerCase() !== intent.priority
            || String(existing.workflowContext?.toDivision || "") !== String(body.workflowContext?.toDivision || "")
            || !sameSignedItem) {
            throw apiError(409, "follow_up_id_conflict", "the Health Core follow-up request ID is already in use");
          }
          return json(200, { ok: true, replayed: true, request: existing, patientRequest: existing }, cors);
        }
        const result = await workflow.createRequest({
          ...body,
          source: "health-core",
          notificationMode: "manual",
          manualNotifyOnly: true,
        }, systemActor);
        return json(201, { ok: true, replayed: false, ...result, patientRequest: result.request }, cors);
      }

      if (url.pathname === "/v1/intake/front-desk-patient-requests" && request.method === "POST") {
        const actor = frontDeskReferralActor(request, environment);
        const idempotencyKey = requireIdempotencyKey(request.headers.get("idempotency-key"));
        const body = await readJson(request);
        const historicalTimestamp = body.notificationMode === "none" ? new Date(body.historicalReceivedAt || "") : null;
        const timestamp = historicalTimestamp && Number.isFinite(historicalTimestamp.getTime())
          ? historicalTimestamp.toISOString() : now().toISOString();
        const bundle = buildPatientRequestBundle({
          ...body,
          source: body.source || "front-desk-os",
          routing: { targetSystem: "crewos", assignedTeam: "front-desk", ...(body.routing || {}) },
          workflowContext: {
            kind: "patient-request",
            ...(body.workflowContext || {}),
            historicalReceivedAt: body.historicalReceivedAt || body.workflowContext?.historicalReceivedAt || "",
          },
        }, actor, { now: timestamp, idFactory, intake: true });
        const result = await repository.createPatientRequest(bundle, {
          scope: `intake:${actor.id}`,
          key: idempotencyKey,
          payloadHash: bundle.payloadHash,
        });
        let automation = null;
        if (workflow && !result.replayed && body.notificationMode !== "none") {
          automation = await workflow.syncCreatedRequest(result.request.patientRequestId, {
            sub: `integration:${actor.id}`,
            name: "Front Desk OS",
            role: "front-desk",
            source: "front-desk-os",
          });
        }
        return json(result.replayed ? 200 : 201, {
          ok: true,
          replayed: result.replayed,
          patientRequest: automation?.request || result.request,
          notification: automation?.notification || null,
          chat: automation?.chat || null,
        }, cors);
      }

      if (url.pathname === "/v1/intake/front-desk-patient-requests/bulk" && request.method === "POST") {
        const actor = frontDeskReferralActor(request, environment);
        const input = await readJson(request, MAX_BULK_BODY_BYTES);
        const records = Array.isArray(input.records) ? input.records : [];
        if (!records.length || records.length > MAX_BULK_RECORDS) {
          throw apiError(400, "validation_error", `bulk migration requires 1-${MAX_BULK_RECORDS} records`);
        }
        // Validate and normalize the entire batch before the first Firestore write.
        // A malformed record must not create a partially applied migration batch.
        const prepared = records.map((entry) => {
          const body = entry?.body && typeof entry.body === "object" ? entry.body : {};
          if (body.notificationMode !== "none") {
            throw apiError(400, "validation_error", "bulk migration records must suppress notifications");
          }
          const idempotencyKey = requireIdempotencyKey(entry?.submissionId);
          const historicalReceivedAt = body.historicalReceivedAt || body.workflowContext?.historicalReceivedAt || "";
          const historicalTimestamp = new Date(historicalReceivedAt);
          const timestamp = Number.isFinite(historicalTimestamp.getTime())
            ? historicalTimestamp.toISOString() : now().toISOString();
          const bundle = buildPatientRequestBundle({
            ...body,
            source: body.source || "front-desk-os",
            routing: { targetSystem: "crewos", assignedTeam: "front-desk", ...(body.routing || {}) },
            workflowContext: {
              kind: "patient-request",
              ...(body.workflowContext || {}),
              historicalReceivedAt,
            },
          }, actor, { now: timestamp, idFactory, intake: true });
          return { bundle, idempotencyKey };
        });
        const results = await mapLimit(prepared, 24, async ({ bundle, idempotencyKey }) => {
          const result = await repository.createPatientRequest(bundle, {
            scope: `intake:${actor.id}`,
            key: idempotencyKey,
            payloadHash: bundle.payloadHash,
          });
          const requestId = result.request.patientRequestId;
          const readBack = await repository.getPatientRequest(requestId);
          if (!readBack || readBack.patientRequestId !== requestId) {
            throw apiError(502, "readback_failed", "a migrated patient request was not read back from BHW Cloud");
          }
          return { submissionId: idempotencyKey, patientRequestId: requestId, replayed: result.replayed, verified: true };
        });
        return json(200, {
          ok: true,
          storage: "BHW Cloud",
          savedAt: now().toISOString(),
          writtenCount: results.length,
          verifiedCount: results.filter((result) => result.verified).length,
          replayedCount: results.filter((result) => result.replayed).length,
          results,
          notification: null,
          chat: null,
        }, cors);
      }

      const frontDeskReferralActionMatch = url.pathname.match(/^\/v1\/intake\/front-desk-referrals\/([^/]+)\/actions$/);
      if (frontDeskReferralActionMatch && request.method === "POST") {
        const actor = frontDeskReferralActor(request, environment);
        if (!workflow) throw apiError(503, "workflow_not_configured", "referral workflow is not configured");
        const body = await readJson(request);
        const idempotencyKey = requireIdempotencyKey(request.headers.get("idempotency-key"));
        return json(200, { ok: true, ...(await workflow.action(
          decodeURIComponent(frontDeskReferralActionMatch[1]),
          { ...body, idempotencyKey },
          { sub: `integration:${actor.id}`, name: "Front Desk OS", role: "front-desk", source: "front-desk-os" },
        )) }, cors);
      }

      const relayed = await relayHealthCore(request, url);
      if (relayed) return new Response(relayed.body, { status: relayed.status, headers: { ...cors, ...Object.fromEntries(relayed.headers) } });

      if (url.pathname === "/v1/patient-identity/resolve" && request.method === "POST") {
        patientIdentityActor(request, environment);
        if (String(environment.PATIENT_PORTAL_PILOT_ENABLED || "false").trim().toLowerCase() !== "true") {
          throw apiError(503, "patient_portal_pilot_disabled", "patient portal access is not available right now");
        }
        const identity = sanitizePatientIdentity(await readJson(request));
        const match = await repository.resolvePatientIdentity(identity, {
          identityReference: patientIdentityReference(identity, environment.CARE_CONNECT_PATIENT_IDENTITY_SECRET),
          now: now().toISOString(),
          proxyEnabled: proxyAccessEnabled(environment),
        });
        if (!match) {
          throw apiError(403, "identity_not_matched", "we could not securely match this sign-in to one patient record; please contact BHW");
        }
        return json(200, { ok: true, patient: match }, cors);
      }

      const actor = staffActor(request, environment, now);
      if (url.pathname === "/v1/watchpat/contract" && request.method === "GET") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "WatchPAT workflow is not configured");
        const role = normalizeStaffRole(actor.role);
        if (!WATCHPAT_ROLES.includes(role)) throw apiError(403, "watchpat_role_required", "Authorized sleep workflow staff only");
        return json(200, { ok: true, mode: "synthetic", patientId: "BHW0000", portalAccessVerified: false, externalSubmissionEnabled: false,
          canApprove: role === "provider", role, stages: WATCHPAT_STAGES, redirect: WATCHPAT_REDIRECT, blockers: WATCHPAT_BLOCKERS,
          reportOutcomes: WATCHPAT_REPORT_OUTCOMES, followUpDays: WATCHPAT_FOLLOWUP_DAYS }, cors);
      }
      if (url.pathname === "/v1/staff-activity/billing-toolkit" && request.method === "POST") {
        if (typeof repository.recordStaffActivity !== "function") {
          throw apiError(503, "staff_activity_not_configured", "staff activity audit is not configured");
        }
        const event = buildBillingToolkitAuditEvent(await readJson(request), actor, { now: now() });
        const result = await repository.recordStaffActivity(event);
        return json(result.replayed ? 200 : 201, {
          ok: true,
          replayed: result.replayed,
          auditEventId: result.event.auditEventId,
          occurredAt: result.event.occurredAt,
        }, cors);
      }
      if (url.pathname === "/v1/site-content" && request.method === "GET") {
        if (typeof repository.listWebsiteContent !== "function") throw apiError(503, "site_content_not_configured", "website content is not configured");
        return json(200, { ok: true, websiteContent: await repository.listWebsiteContent(queryFilters(url)) }, cors);
      }
      if (url.pathname === "/v1/site-content" && request.method === "POST") {
        if (typeof repository.createWebsiteContent !== "function") throw apiError(503, "site_content_not_configured", "website content is not configured");
        const websiteContent = await repository.createWebsiteContent(await readJson(request), actor, { now: now(), idFactory });
        return json(201, { ok: true, websiteContent }, cors);
      }
      const siteContentActionMatch = url.pathname.match(/^\/v1\/site-content\/([^/]+)\/actions$/);
      if (siteContentActionMatch && request.method === "POST") {
        if (typeof repository.transitionWebsiteContent !== "function") throw apiError(503, "site_content_not_configured", "website content is not configured");
        const websiteContent = await repository.transitionWebsiteContent(
          decodeURIComponent(siteContentActionMatch[1]), await readJson(request), actor, { now: now() },
        );
        return json(200, { ok: true, websiteContent }, cors);
      }
      const siteContentMatch = url.pathname.match(/^\/v1\/site-content\/([^/]+)$/);
      if (siteContentMatch && request.method === "GET") {
        if (typeof repository.getWebsiteContent !== "function") throw apiError(503, "site_content_not_configured", "website content is not configured");
        return json(200, { ok: true, websiteContent: await repository.getWebsiteContent(decodeURIComponent(siteContentMatch[1])) }, cors);
      }
      if (siteContentMatch && request.method === "PATCH") {
        if (typeof repository.updateWebsiteContent !== "function") throw apiError(503, "site_content_not_configured", "website content is not configured");
        const websiteContent = await repository.updateWebsiteContent(
          decodeURIComponent(siteContentMatch[1]), await readJson(request), actor, { now: now() },
        );
        return json(200, { ok: true, websiteContent }, cors);
      }
      const guardianLinkMatch = url.pathname.match(/^\/v1\/patient-guardian-links\/([^/]+)(?:\/([^/]+))?$/);
      if (guardianLinkMatch && (request.method === "GET" ? !guardianLinkMatch[2] : ["POST", "PUT"].includes(request.method))) {
        const childId = assertBhwPatientId(decodeURIComponent(guardianLinkMatch[1]));
        if (typeof repository.listGuardianLinks !== "function") throw apiError(503, "guardian_links_not_configured", "parent access is not configured");
        if (request.method === "GET") {
          const record = await repository.listGuardianLinks(childId);
          if (!record?.patient) throw apiError(404, "patient_not_found", "patient was not found in the protected registry");
          return json(200, {
            ok: true,
            bhwPatientId: childId,
            links: record.links.map(guardianLinkForStaff),
            organizationProxyEnabled: proxyAccessEnabled(environment),
          }, cors);
        }
        requirePatientPortalApprover(actor);
        if (request.method === "PUT" && !guardianLinkMatch[2]) throw apiError(400, "validation_error", "choose the parent access link to update");
        if (request.method === "POST" && guardianLinkMatch[2]) throw apiError(400, "validation_error", "new parent access links are created without an id");
        const linkId = guardianLinkMatch[2] ? assertGuardianLinkId(decodeURIComponent(guardianLinkMatch[2])) : "";
        const link = await repository.saveGuardianLink(childId, linkId, await readJson(request), actor, { now: now() });
        return json(request.method === "POST" ? 201 : 200, { ok: true, bhwPatientId: childId, link: guardianLinkForStaff(link) }, cors);
      }
      const portalAccessMatch = url.pathname.match(/^\/v1\/patient-portal-access\/([^/]+)$/);
      if (portalAccessMatch && ["GET", "PUT"].includes(request.method)) {
        const bhwPatientId = assertBhwPatientId(decodeURIComponent(portalAccessMatch[1]));
        if (request.method === "GET") {
          const record = await repository.getPatientPortalAccess(bhwPatientId);
          if (!record?.patient) throw apiError(404, "patient_not_found", "patient was not found in the protected registry");
          return json(200, {
            ok: true,
            bhwPatientId,
            access: patientPortalAccessForStaff(record.access),
            invitationPreview: patientPortalInvitationPreview(),
            organizationPilotEnabled: String(environment.PATIENT_PORTAL_PILOT_ENABLED || "false").trim().toLowerCase() === "true",
          }, cors);
        }
        requirePatientPortalApprover(actor);
        const access = await repository.savePatientPortalAccess(
          bhwPatientId,
          await readJson(request),
          actor,
          { now: now() },
        );
        return json(200, { ok: true, bhwPatientId, access: patientPortalAccessForStaff(access), invitationPreview: patientPortalInvitationPreview() }, cors);
      }
      if (url.pathname === "/v1/patient-requests" && request.method === "GET") {
        const rows = workflow
          ? await workflow.listRequests(queryFilters(url), workflowActor(actor))
          : await repository.listPatientRequests(queryFilters(url));
        return json(200, { ok: true, requests: rows, patientRequests: rows }, cors);
      }
      if (url.pathname === "/v1/patient-requests" && request.method === "POST") {
        if (workflow) {
          const body = await readJson(request);
          const result = await workflow.createRequest(body, workflowActor(actor));
          return json(201, { ok: true, ...result }, cors);
        }
        const idempotencyKey = requireIdempotencyKey(request.headers.get("idempotency-key"));
        const body = await readJson(request);
        const timestamp = now().toISOString();
        const bundle = buildPatientRequestBundle({ ...body, source: body.source || "crewos" }, actor, { now: timestamp, idFactory });
        const result = await repository.createPatientRequest(bundle, {
          scope: `staff:${actor.staffId}`,
          key: idempotencyKey,
          payloadHash: bundle.payloadHash,
        });
        return json(result.replayed ? 200 : 201, { ok: true, replayed: result.replayed, patientRequest: result.request }, cors);
      }
      if (url.pathname === "/v1/patient-content-projections" && request.method === "POST") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "patient content projection is not configured");
        const result = await workflow.projectPatientContent(await readJson(request), workflowActor(actor));
        return json(result.replayed ? 200 : 201, { ok: true, ...result, patientRequest: result.request }, cors);
      }

      const requestMatch = url.pathname.match(/^\/v1\/patient-requests\/([^/]+)$/);
      if (requestMatch && request.method === "GET") {
        const patientRequest = workflow
          ? await workflow.getRequest(decodeURIComponent(requestMatch[1]), workflowActor(actor))
          : await repository.getPatientRequest(decodeURIComponent(requestMatch[1]));
        return json(200, { ok: true, request: patientRequest, patientRequest }, cors);
      }
      const requestActionMatch = url.pathname.match(/^\/v1\/patient-requests\/([^/]+)\/actions$/);
      if (requestActionMatch && request.method === "POST") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "patient request actions are not configured");
        return json(200, { ok: true, ...(await workflow.action(
          decodeURIComponent(requestActionMatch[1]), await readJson(request), workflowActor(actor),
        )) }, cors);
      }
      const requestNotifyMatch = url.pathname.match(/^\/v1\/patient-requests\/([^/]+)\/notify$/);
      if (requestNotifyMatch && request.method === "POST") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "patient notifications are not configured");
        const result = await workflow.manualNotify(decodeURIComponent(requestNotifyMatch[1]), await readJson(request), workflowActor(actor));
        return json(result.status === "sent" ? 200 : 202, { ok: true, ...result, communicationId: result.communication?.id || "" }, cors);
      }
      const requestMessagesMatch = url.pathname.match(/^\/v1\/patient-requests\/([^/]+)\/messages$/);
      if (requestMessagesMatch && request.method === "POST") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "patient messaging is not configured");
        const result = await workflow.sendManualSms(decodeURIComponent(requestMessagesMatch[1]), await readJson(request), workflowActor(actor));
        return json(result.status === "sent" ? 200 : 202, { ok: true, ...result, communicationId: result.communication?.id || "" }, cors);
      }
      const requestCommunicationsMatch = url.pathname.match(/^\/v1\/patient-requests\/([^/]+)\/communications$/);
      if (requestCommunicationsMatch && request.method === "GET") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "patient communications are not configured");
        return json(200, { ok: true, communications: await workflow.listCommunications(
          decodeURIComponent(requestCommunicationsMatch[1]), workflowActor(actor),
        ) }, cors);
      }
      const requestTeamNotesMatch = url.pathname.match(/^\/v1\/patient-requests\/([^/]+)\/team-notes$/);
      if (requestTeamNotesMatch && ["GET", "POST"].includes(request.method)) {
        if (!workflow) throw apiError(503, "workflow_not_configured", "team notes are not configured");
        const requestId = decodeURIComponent(requestTeamNotesMatch[1]);
        if (request.method === "GET") {
          return json(200, { ok: true, ...(await workflow.listTeamNotes(requestId, workflowActor(actor), url.searchParams.get("before") || "")) }, cors);
        }
        const result = await workflow.createTeamNote(requestId, await readJson(request), workflowActor(actor));
        return json(result.replayed ? 200 : 201, { ok: true, ...result }, cors);
      }
      const requestTeamNotesReadMatch = url.pathname.match(/^\/v1\/patient-requests\/([^/]+)\/team-notes\/read$/);
      if (requestTeamNotesReadMatch && request.method === "POST") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "team notes are not configured");
        return json(200, { ok: true, readState: await workflow.markTeamNotesRead(
          decodeURIComponent(requestTeamNotesReadMatch[1]), await readJson(request), workflowActor(actor),
        ) }, cors);
      }
      const requestStatusMatch = url.pathname.match(/^\/v1\/patient-requests\/([^/]+)\/status$/);
      if (requestStatusMatch && request.method === "PATCH") {
        const patientRequest = await repository.updatePatientRequestStatus(
          decodeURIComponent(requestStatusMatch[1]),
          await readJson(request),
          actor,
          { now: now().toISOString(), idFactory },
        );
        return json(200, { ok: true, patientRequest }, cors);
      }
      const requestTasksMatch = url.pathname.match(/^\/v1\/patient-requests\/([^/]+)\/tasks$/);
      if (requestTasksMatch && request.method === "POST") {
        const task = await repository.createTask(
          decodeURIComponent(requestTasksMatch[1]),
          await readJson(request),
          actor,
          { now: now().toISOString(), idFactory },
        );
        return json(201, { ok: true, task }, cors);
      }

      if (url.pathname === "/v1/tasks" && request.method === "GET") {
        return json(200, { ok: true, tasks: await repository.listTasks(queryFilters(url)) }, cors);
      }
      const taskStatusMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/status$/);
      if (taskStatusMatch && request.method === "PATCH") {
        const task = await repository.updateTaskStatus(
          decodeURIComponent(taskStatusMatch[1]),
          await readJson(request),
          actor,
          { now: now().toISOString(), idFactory },
        );
        return json(200, { ok: true, task }, cors);
      }

      if (url.pathname === "/v1/communications" && request.method === "GET") {
        return json(200, { ok: true, communications: await repository.listCommunications(queryFilters(url)) }, cors);
      }
      if (url.pathname === "/v1/communications" && request.method === "POST") {
        const communication = await repository.createCommunication(
          await readJson(request),
          actor,
          { now: now().toISOString(), idFactory },
        );
        return json(201, { ok: true, communication }, cors);
      }

      if (url.pathname === "/v1/notification-rules" && request.method === "GET") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "notification rules are not configured");
        return json(200, { ok: true, rules: await workflow.listNotificationRules() }, cors);
      }
      const notificationRuleMatch = url.pathname.match(/^\/v1\/notification-rules\/([^/]+)$/);
      if (notificationRuleMatch && request.method === "PATCH") {
        if (!workflow) throw apiError(503, "workflow_not_configured", "notification rules are not configured");
        const rule = await workflow.saveNotificationRule(
          decodeURIComponent(notificationRuleMatch[1]), await readJson(request), workflowActor(actor),
        );
        return json(200, { ok: true, rule }, cors);
      }

      return json(404, { ok: false, code: "not_found", error: "route was not found" }, cors);
    } catch (error) {
      const status = Number(error?.status) || 500;
      if (status >= 500) console.error("operations-api", error?.code || "internal_error", error?.message || error);
      return json(status, {
        ok: false,
        code: error?.code || "internal_error",
        error: status >= 500 && !error?.status ? "internal server error" : String(error?.message || "request failed"),
      }, cors);
    }
  };
}
