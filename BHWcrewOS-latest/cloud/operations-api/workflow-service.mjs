import crypto from "node:crypto";
import { isWatchpat } from "./watchpat-workflow.mjs";
import { OAuth2Client } from "google-auth-library";
import {
  applyPatientRequestAction,
  buildGoogleChatCard,
  canActOnRequest,
  canCreateRequest,
  canViewRequest,
  defaultNotificationRules,
  deterministicId,
  isSmsOptIn,
  isSmsOptOut,
  normalizeStaffRole,
  quietHoursState,
  renderSmsTemplate,
  REQUEST_ACTIONS,
  requiresSafetyHold,
  resolveNotificationRule,
  sanitizeManualSms,
  sanitizePatientRequest,
} from "./workflow-automation.mjs";
import { normalizeDialpadEvent } from "./dialpad-service.mjs";
import { noteIsUnread, sanitizeTeamNote, teamNoteIndicator } from "./team-notes.mjs";

const cleanText = (value, max = 4000) => String(value ?? "").trim().slice(0, max);
const iso = (value = new Date()) => (value instanceof Date ? value : new Date(value)).toISOString();
const dispatcherOauthClient = new OAuth2Client();

function presentTeamNote(note = {}) {
  return {
    id: cleanText(note.id, 80),
    requestId: cleanText(note.requestId, 100),
    content: cleanText(note.content, 2000),
    mentions: (Array.isArray(note.mentions) ? note.mentions : []).slice(0, 10).map((mention) => ({
      name: cleanText(mention?.name, 120) || "Teammate",
    })),
    authorName: cleanText(note.authorName, 120) || "CrewOS staff",
    authorRole: cleanText(note.authorRole, 80) || "staff",
    createdAt: cleanText(note.createdAt, 40),
  };
}

async function verifyGoogleOidcToken(token, audience) {
  const ticket = await dispatcherOauthClient.verifyIdToken({ idToken: token, audience });
  return ticket.getPayload() || {};
}

function constantTimeEqual(left, right) {
  const leftBytes = Buffer.from(String(left || ""));
  const rightBytes = Buffer.from(String(right || ""));
  return leftBytes.length === rightBytes.length && crypto.timingSafeEqual(leftBytes, rightBytes);
}

function evaluatePortalConsent(consent, { bhwPatientId, channel } = {}) {
  if (!consent) return { eligible: false, reason: "not-found" };
  if (consent.bhwPatientId !== bhwPatientId || consent.channel !== channel) return { eligible: false, reason: "patient-or-channel-mismatch" };
  if (consent.status !== "current") return { eligible: false, reason: consent.status || "not-current" };
  if (!consent.verifiedAt || !consent.evidenceReference) return { eligible: false, reason: "verification-missing" };
  return { eligible: true, reason: "current" };
}

function parseJson(value, fallback = {}) {
  try {
    const parsed = JSON.parse(String(value || ""));
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch { return fallback; }
}

function safeHttpsUrl(value) {
  try { const url = new URL(String(value || "")); return url.protocol === "https:" ? url.toString() : ""; }
  catch { return ""; }
}

function deliveryStatus(value) {
  const status = cleanText(value, 80).toLowerCase();
  if (/fail|undeliver|reject|error/.test(status)) return "failed";
  if (/deliver/.test(status)) return "delivered";
  if (/sent|accept|queued|pending/.test(status)) return status.includes("pending") || status.includes("queued") ? "pending" : "sent";
  return "unknown";
}

function parameterObject(parameters) {
  if (!parameters) return {};
  const valueOf = (value) => {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) return valueOf(value.find((entry) => valueOf(entry)));
    if (value && typeof value === "object") return valueOf(value.value ?? value.stringValue ?? value.string_value);
    return "";
  };
  if (Array.isArray(parameters)) {
    return Object.fromEntries(parameters.map((entry) => [entry?.key, valueOf(entry?.value)]).filter(([key, value]) => key && value));
  }
  return typeof parameters === "object"
    ? Object.fromEntries(Object.entries(parameters).map(([key, value]) => [key, valueOf(value)]).filter(([, value]) => value))
    : {};
}

function chatActionParameters(event = {}) {
  return {
    ...parameterObject(event.common?.invokedFunctionParameters),
    ...parameterObject(event.common?.parameters),
    ...parameterObject(event.action?.parameters),
  };
}

function notificationOverrideFromEnvironment(environment, ruleId) {
  const values = parseJson(environment.PATIENT_NOTIFICATION_RULES_JSON, {});
  if (Array.isArray(values)) return values.find((rule) => rule?.id === ruleId) || null;
  return values[ruleId] || null;
}

function sanitizeRuleOverride(input = {}, base = null, now = new Date(), actor = "system") {
  if (!base) throw Object.assign(new Error("notification rule was not found"), { status: 404 });
  const allowedPlaceholders = /^(?:(?!\{\{).|\{\{patientPortalUrl\}\})*$/s;
  const template = cleanText(input.template ?? base.template, 480);
  if (!template || !allowedPlaceholders.test(template)) {
    throw Object.assign(new Error("notification template may use only the secure patient-page link placeholder"), { status: 400 });
  }
  return {
    ...base,
    enabled: input.enabled === undefined ? base.enabled : input.enabled === true,
    template,
    respectQuietHours: input.respectQuietHours === undefined ? base.respectQuietHours : input.respectQuietHours !== false,
    minimumMinutesBetweenMessages: Math.max(0, Math.min(1440, Number(input.minimumMinutesBetweenMessages ?? base.minimumMinutesBetweenMessages) || 0)),
    updatedAt: iso(now),
    updatedBy: cleanText(actor, 200),
  };
}

export function createWorkflowService(repository, {
  environment = process.env,
  dialpad,
  chat,
  clock = () => new Date(),
  logger = console,
  verifyOidcToken = verifyGoogleOidcToken,
} = {}) {
  const patientPortalUrl = safeHttpsUrl(environment.PATIENT_PORTAL_URL);
  const quietHours = {
    timeZone: cleanText(environment.SMS_TIME_ZONE || "America/New_York", 100),
    start: cleanText(environment.SMS_QUIET_HOURS_START || "20:00", 20),
    end: cleanText(environment.SMS_QUIET_HOURS_END || "08:00", 20),
  };
  const automationEnabled = cleanText(environment.PATIENT_WORKFLOW_AUTOMATION_ENABLED, 10).toLowerCase() === "true";
  const manualSmsEnabled = cleanText(
    environment.PATIENT_MANUAL_SMS_ENABLED ?? environment.PATIENT_WORKFLOW_AUTOMATION_ENABLED,
    10,
  ).toLowerCase() === "true";
  const medicationSmsEnabled = cleanText(environment.PATIENT_MEDICATION_SMS_ENABLED, 10).toLowerCase() === "true";
  const patientContentFreshMinutes = Math.max(5, Math.min(1440, Number(environment.PATIENT_CONTENT_FRESH_MINUTES) || 15));
  const dispatchSecret = cleanText(environment.WORKFLOW_DISPATCH_SECRET, 1000);
  const dispatchAudience = safeHttpsUrl(environment.WORKFLOW_DISPATCH_AUDIENCE);
  const dispatchServiceAccount = cleanText(environment.WORKFLOW_DISPATCH_SERVICE_ACCOUNT, 320).toLowerCase();

  async function verifyDispatcher(header) {
    const oidcConfigured = Boolean(dispatchAudience && dispatchServiceAccount);
    if (!dispatchSecret && !oidcConfigured) {
      throw Object.assign(new Error("workflow dispatcher is not configured"), { status: 503 });
    }
    const authorization = cleanText(header, 4000);
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    if (!token) throw Object.assign(new Error("dispatcher authentication required"), { status: 401 });
    if (dispatchSecret && constantTimeEqual(token, dispatchSecret)) return { method: "shared-secret" };
    if (oidcConfigured) {
      try {
        const payload = await verifyOidcToken(token, dispatchAudience);
        const email = cleanText(payload.email, 320).toLowerCase();
        if (payload.email_verified !== true || email !== dispatchServiceAccount) throw new Error("unexpected dispatcher identity");
        return { method: "google-oidc", email };
      } catch {
        throw Object.assign(new Error("dispatcher authentication required"), { status: 401 });
      }
    }
    throw Object.assign(new Error("dispatcher authentication required"), { status: 401 });
  }

  async function ruleFor(request) {
    const ruleId = `${request.requestType}:${request.status}:sms`;
    const [stored, configured] = await Promise.all([
      typeof repository.getNotificationRule === "function" ? repository.getNotificationRule(ruleId) : null,
      Promise.resolve(notificationOverrideFromEnvironment(environment, ruleId)),
    ]);
    return resolveNotificationRule(request, configured, stored);
  }

  async function recordAudit(eventType, request, user, metadata = {}) {
    if (typeof repository.recordWorkflowAudit !== "function") return;
    await repository.recordWorkflowAudit({
      eventType,
      requestId: request?.id || "",
      bhwPatientId: request?.bhwPatientId || "",
      actor: cleanText(user?.sub || "system", 200),
      actorRole: cleanText(user?.role || "system", 80),
      metadata,
      occurredAt: iso(clock()),
    });
  }

  async function reserveCommunication(communication) {
    if (typeof repository.reserveCommunication !== "function") {
      throw Object.assign(new Error("communications store is unavailable"), { status: 503 });
    }
    return repository.reserveCommunication(communication);
  }

  async function updateCommunication(id, patch) {
    if (typeof repository.updateCommunication !== "function") return null;
    return repository.updateCommunication(id, patch);
  }

  function baseCommunication(request, {
    id,
    direction = "outbound",
    channel = "sms",
    transport = "dialpad",
    content = "",
    templateId = "",
    actor = "system",
    status = "pending",
    statusReason = "",
    sendAfter = "",
    destinationHash = "",
    providerMessageId = "",
    providerStatus = "",
    idempotencyKeyHash = "",
    containsPhi = false,
  } = {}) {
    const now = iso(clock());
    return {
      id,
      requestId: request?.id || "",
      bhwPatientId: request?.bhwPatientId || "",
      patientReference: request?.bhwPatientId ? deterministicId("patient", request.bhwPatientId) : "",
      direction,
      channel,
      transport,
      content,
      containsPhi,
      templateId,
      status,
      statusReason,
      sendAfter,
      destinationHash,
      providerMessageId,
      providerStatus,
      idempotencyKeyHash,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      createdBy: cleanText(actor, 200),
    };
  }

  async function suppressedCommunication(request, rule, reason, user, idSuffix = "auto") {
    const id = deterministicId("sms", request.id, request.version, rule?.id || request.status, idSuffix);
    const result = await reserveCommunication(baseCommunication(request, {
      id,
      templateId: rule?.id || "",
      actor: user?.sub,
      status: "suppressed",
      statusReason: reason,
      idempotencyKeyHash: deterministicId(idSuffix),
    }));
    await recordAudit("patient-request.notification-suppressed", request, user, { reason, ruleId: rule?.id || "" });
    return { status: "suppressed", reason, duplicate: result.created === false, communication: result.communication };
  }

  async function deliverCommunication(communication, destination) {
    if (!dialpad?.configured) {
      const patch = { status: "suppressed", statusReason: "messaging-not-configured", updatedAt: iso(clock()) };
      await updateCommunication(communication.id, patch);
      return { ...communication, ...patch };
    }
    try {
      const delivery = await dialpad.sendSms({
        to: destination,
        text: communication.content,
        idempotencyKey: communication.id,
      });
      const patch = {
        status: "sent",
        statusReason: "",
        sentAt: iso(clock()),
        updatedAt: iso(clock()),
        attempts: Math.max(0, Number(communication.attempts) || 0) + 1,
        ...delivery,
      };
      await updateCommunication(communication.id, patch);
      return { ...communication, ...patch };
    } catch (error) {
      const patch = {
        status: "failed",
        statusReason: cleanText(error.code || "provider-error", 80),
        providerStatus: cleanText(error.providerStatus, 80),
        providerDetail: cleanText(error.providerDetail, 240),
        failedAt: iso(clock()),
        updatedAt: iso(clock()),
        attempts: Math.max(0, Number(communication.attempts) || 0) + 1,
      };
      await updateCommunication(communication.id, patch);
      return { ...communication, ...patch };
    }
  }

  async function messagingContext(request) {
    if (typeof repository.getPatientMessagingContext !== "function") {
      throw Object.assign(new Error("patient messaging context is unavailable"), { status: 503 });
    }
    return repository.getPatientMessagingContext(request.bhwPatientId);
  }

  async function dispatchRule(request, rule, user, {
    mode = "automatic",
    idempotencyKey = "",
    ignoreRuleDisabled = false,
  } = {}) {
    if (!rule) return { status: "not-applicable", reason: "no-rule" };
    const medicationAutomationAllowed = mode === "automatic"
      && medicationSmsEnabled
      && request.requestType === "refill"
      && request.source === "patient-medication-html";
    if (!automationEnabled && !medicationAutomationAllowed) {
      return suppressedCommunication(request, rule, "automation-not-enabled", user, mode);
    }
    if (mode === "automatic") {
      if (!rule.enabled && !ignoreRuleDisabled) return suppressedCommunication(request, rule, "rule-disabled", user, mode);
      if (request.notificationMode === "none") return suppressedCommunication(request, rule, "request-notifications-disabled", user, mode);
      if (request.manualNotifyOnly || request.notificationMode === "manual") return suppressedCommunication(request, rule, "manual-notify-required", user, mode);
    }
    if (requiresSafetyHold(request)) return suppressedCommunication(request, rule, "safety-manual-review", user, mode);

    let context;
    try { context = await messagingContext(request); }
    catch { return suppressedCommunication(request, rule, "messaging-context-unavailable", user, mode); }
    if (!context?.patient || context.patient.patientStatus !== "active") {
      return suppressedCommunication(request, rule, "patient-not-active", user, mode);
    }
    const consentState = evaluatePortalConsent(context.smsConsent, { bhwPatientId: request.bhwPatientId, channel: "sms" });
    if (!consentState.eligible) return suppressedCommunication(request, rule, `sms-consent-${consentState.reason}`, user, mode);
    if (context.smsSuppression?.active === true) return suppressedCommunication(request, rule, "sms-opted-out", user, mode);
    const destination = cleanText(context.contact?.phoneE164 || context.contact?.phone, 40);
    if (!destination || context.contact?.active === false) return suppressedCommunication(request, rule, "sms-destination-unavailable", user, mode);
    if (!dialpad?.configured) return suppressedCommunication(request, rule, "messaging-not-configured", user, mode);
    const minimumMinutes = Math.max(0, Number(rule.minimumMinutesBetweenMessages) || 0);
    if (minimumMinutes && typeof repository.getLatestOutboundCommunication === "function") {
      const latest = await repository.getLatestOutboundCommunication(request.id, "sms");
      const latestAt = new Date(latest?.sentAt || latest?.createdAt || 0).getTime();
      if (latestAt && clock().getTime() - latestAt < minimumMinutes * 60_000) {
        return suppressedCommunication(request, rule, "notification-cooldown", user, mode);
      }
    }

    const content = renderSmsTemplate(rule, { patientPortalUrl });
    const quiet = quietHoursState(clock(), quietHours);
    const idKey = idempotencyKey || `${request.id}:${request.version}:${rule.id}:${mode}`;
    const id = deterministicId("sms", request.id, rule.id, idKey);
    const queued = rule.respectQuietHours !== false && quiet.quiet;
    const reservation = await reserveCommunication(baseCommunication(request, {
      id,
      content,
      templateId: rule.id,
      actor: user?.sub,
      status: queued ? "queued" : "pending",
      statusReason: queued ? "quiet-hours" : "",
      sendAfter: queued ? quiet.sendAfter : iso(clock()),
      destinationHash: deterministicId("sms-destination", destination),
      idempotencyKeyHash: deterministicId(idKey),
      containsPhi: false,
    }));
    if (reservation.created === false) return { status: reservation.communication.status, duplicate: true, communication: reservation.communication };
    await recordAudit(queued ? "patient-request.notification-queued" : "patient-request.notification-requested", request, user, {
      ruleId: rule.id,
      communicationId: id,
      mode,
    });
    if (queued) return { status: "queued", duplicate: false, communication: reservation.communication };
    const delivered = await deliverCommunication(reservation.communication, destination);
    await recordAudit(`patient-request.notification-${delivered.status}`, request, user, { ruleId: rule.id, communicationId: id });
    return { status: delivered.status, duplicate: false, communication: delivered };
  }

  async function notifyForCurrentState(request, user, options = {}) {
    if (isWatchpat(request)) return { status: "suppressed", reason: "watchpat-synthetic-only" };
    return dispatchRule(request, await ruleFor(request), user, options);
  }

  async function recordChatAttempt(request, user, status, reason = "", delivery = {}) {
    const id = deterministicId("google-chat", request.id, request.version, reason || (status === "sent" ? "sync" : status));
    const result = await reserveCommunication(baseCommunication(request, {
      id,
      channel: "google_chat",
      transport: "google-chat",
      content: `${request.requestType}:${request.status}`,
      actor: user?.sub,
      status,
      statusReason: reason,
      providerMessageId: delivery.providerMessageId || delivery.messageName || "",
      providerStatus: delivery.providerStatus || "",
      containsPhi: false,
    }));
    return result.communication;
  }

  async function syncChat(request, user, { skipApi = false } = {}) {
    if (isWatchpat(request)) return { status: "suppressed", reason: "watchpat-synthetic-only" };
    if (skipApi) {
      await recordChatAttempt(request, user, "sent", "interaction-response", { providerMessageId: request.chatMessageName || "" });
      return { status: "sent", reason: "interaction-response" };
    }
    if (!chat?.enabled) {
      await recordChatAttempt(request, user, "suppressed", "chat-not-configured");
      return { status: "suppressed", reason: "chat-not-configured" };
    }
    try {
      const targetSpace = typeof chat.spaceFor === "function" ? chat.spaceFor(request) : "";
      const currentSpace = request.chatSpace || String(request.chatMessageName || "").split("/messages/")[0];
      const rerouted = Boolean(request.chatMessageName && targetSpace && currentSpace && targetSpace !== currentSpace);
      if (rerouted) {
        try {
          const previousDelivery = await chat.updateRequestCard(request, request.chatMessageName);
          await recordChatAttempt(
            request,
            user,
            previousDelivery.providerStatus === "update-gated" ? "suppressed" : "sent",
            previousDelivery.providerStatus === "update-gated" ? "rerouted-old-card-update-gated" : "rerouted-old-card",
            previousDelivery,
          );
        } catch (error) {
          await recordChatAttempt(request, user, "failed", "rerouted-old-card-update-failed", { providerStatus: error.providerStatus });
        }
      }
      const delivery = rerouted
        ? await chat.sendRequestCard(request)
        : request.chatMessageName
          ? await chat.updateRequestCard(request, request.chatMessageName)
          : await chat.sendRequestCard(request);
      if (delivery.messageName && delivery.messageName !== request.chatMessageName && typeof repository.attachChatDelivery === "function") {
        await repository.attachChatDelivery(request.id, delivery);
        request.chatMessageName = delivery.messageName;
        request.chatSpace = delivery.space || request.chatSpace || "";
      }
      await recordChatAttempt(request, user, delivery.providerStatus === "update-gated" ? "suppressed" : "sent",
        delivery.providerStatus === "update-gated" ? "card-updates-gated" : rerouted ? "rerouted-new-card" : "", delivery);
      return { status: delivery.providerStatus === "update-gated" ? "suppressed" : "sent", delivery };
    } catch (error) {
      await recordChatAttempt(request, user, "failed", cleanText(error.code || "provider-error", 80), {
        providerStatus: error.providerStatus,
      });
      return { status: "failed", reason: cleanText(error.message, 200) };
    }
  }

  async function createRequest(input, user = {}) {
    const request = sanitizePatientRequest(input, { user, now: clock(), patientId: input.bhwPatientId });
    if (request.bhwPatientId !== "BHW0000" && typeof repository.patientExists === "function"
        && !(await repository.patientExists(request.bhwPatientId))) {
      throw Object.assign(new Error("BHW Patient ID was not found in the Patient Registry"), { status: 404 });
    }
    const sourceIsPatient = request.source === "patient-portal" || request.source === "care-connect" || request.source.startsWith("dialpad");
    if (!sourceIsPatient && !canCreateRequest(request, user)) {
      throw Object.assign(new Error("role is not authorized to create this service-line request"), { status: 403 });
    }
    const saved = await repository.createPatientRequest(request, user);
    await recordAudit("patient-request.created", saved, user, {
      requestType: saved.requestType,
      serviceLine: saved.serviceLine,
      source: saved.source,
    });
    const silent = saved.notificationMode === "none";
    const [chatResult, notification] = await Promise.all([
      silent ? Promise.resolve({ status: "suppressed", reason: "notification-mode-none" }) : syncChat(saved, user),
      silent ? Promise.resolve({ status: "suppressed", reason: "notification-mode-none" }) : notifyForCurrentState(saved, user),
    ]);
    return { request: saved, chat: chatResult, notification };
  }

  async function projectPatientContent(input = {}, user = {}) {
    const sourceRecordId = cleanText(input.sourceRecordId || input.submissionId, 128);
    const contentPath = cleanText(input.contentPath, 240);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(sourceRecordId)) {
      throw Object.assign(new Error("valid protected source record ID is required"), { status: 400 });
    }
    if (!contentPath.startsWith("/")) {
      throw Object.assign(new Error("valid protected content path is required"), { status: 400 });
    }
    const medication = contentPath === "/bhw-medication-request.html";
    const source = medication ? "patient-medication-html" : "patient-content-html";
    const requestType = medication ? "refill" : "clinical_review";
    const requestId = `content-${deterministicId(source, sourceRecordId).slice(0, 48)}`;
    const submitted = new Date(cleanText(input.submittedAt, 40));
    const current = clock();
    const validSubmittedAt = Number.isFinite(submitted.getTime()) && submitted.getTime() <= current.getTime() + 300_000;
    const receivedAt = validSubmittedAt
      ? iso(submitted) : iso(current);
    const freshProjection = validSubmittedAt
      && current.getTime() - submitted.getTime() <= patientContentFreshMinutes * 60_000;
    const expected = {
      bhwPatientId: cleanText(input.bhwPatientId, 20).toUpperCase(),
      source,
      sourceReference: sourceRecordId,
      requestType,
    };
    let saved = await repository.getPatientRequest(requestId);
    let replayed = Boolean(saved);
    if (saved) {
      const conflict = Object.entries(expected).some(([key, value]) => cleanText(saved[key], 240) !== value);
      if (conflict) throw Object.assign(new Error("protected source record belongs to a different request"), { status: 409 });
    } else {
      if (expected.bhwPatientId !== "BHW0000" && typeof repository.patientExists === "function"
          && !(await repository.patientExists(expected.bhwPatientId))) {
        throw Object.assign(new Error("BHW Patient ID was not found in the Patient Registry"), { status: 404 });
      }
      saved = sanitizePatientRequest({
        id: requestId,
        bhwPatientId: expected.bhwPatientId,
        requestType,
        source,
        sourceReference: sourceRecordId,
        summary: medication
          ? "Medication request received from protected patient form"
          : "Patient response received from protected patient content",
        priority: input.priority === "time-sensitive" ? "time-sensitive" : "routine",
        notificationMode: medication ? "automatic" : "none",
      }, { user, now: new Date(receivedAt), patientId: expected.bhwPatientId });
      saved.receivedAt = receivedAt;
      saved.sourceMetadata = {
        sourceRecordId,
        contentPath,
        sourceStatus: cleanText(input.sourceStatus || "new", 40).toLowerCase(),
        submittedAt: receivedAt,
        clinicalValuesStoredIn: "protected-patient-content-service",
      };
      saved = await repository.createPatientRequest(saved, user);
      await recordAudit("patient-content.projected", saved, user, { source, sourceRecordId, contentPath });
    }

    const inboundId = deterministicId("patient-content-inbound", requestId, sourceRecordId);
    const inbound = await reserveCommunication(baseCommunication(saved, {
      id: inboundId,
      direction: "inbound",
      channel: "portal",
      transport: "protected-patient-form",
      content: medication
        ? "Medication request received from protected patient form; clinical details remain in the medication intake record."
        : "Patient response received from protected content; clinical details remain in the source record.",
      templateId: "protected-patient-content-reference",
      actor: user?.sub,
      status: "received",
      containsPhi: false,
    }));
    if (inbound.created) {
      await recordAudit("patient-content.communication-recorded", saved, user, { communicationId: inboundId, sourceRecordId });
    }

    let chatResult = { status: "replayed", reason: "existing-projection" };
    let notification = { status: "replayed", reason: "existing-projection" };
    if (!replayed && freshProjection) {
      [chatResult, notification] = await Promise.all([
        syncChat(saved, user),
        saved.notificationMode === "none"
          ? Promise.resolve({ status: "suppressed", reason: "notification-mode-none" })
          : notifyForCurrentState(saved, user),
      ]);
    } else if (!replayed) {
      chatResult = { status: "suppressed", reason: "historical-projection" };
      notification = { status: "suppressed", reason: "historical-projection" };
    }
    return { request: saved, communication: inbound.communication, replayed, chat: chatResult, notification };
  }

  async function syncCreatedRequest(requestId, user = {}) {
    const request = await repository.getPatientRequest(requestId);
    if (!request) throw Object.assign(new Error("request was not found"), { status: 404 });
    const [chatResult, notification] = await Promise.all([
      syncChat(request, user),
      notifyForCurrentState(request, user),
    ]);
    return { request, chat: chatResult, notification };
  }

  async function action(requestId, input, user = {}) {
    const current = await repository.getPatientRequest(requestId);
    if (!current) throw Object.assign(new Error("request was not found"), { status: 404 });
    const requestedAction = cleanText(input.action, 80).toLowerCase().replace(/[\s_]+/g, "-");
    const result = applyPatientRequestAction(current, input, { user, now: clock() });
    if (result.duplicate) return { request: result.request, duplicate: true, notification: { status: "duplicate" } };
    const responseCommunicationId = requestedAction === "start" ? cleanText(input.responseCommunicationId, 200) : "";
    let responseAlreadyLogged = false;
    if (responseCommunicationId) {
      if (typeof repository.getCommunication !== "function") {
        throw Object.assign(new Error("the communication log is unavailable"), { status: 503 });
      }
      const communication = await repository.getCommunication(responseCommunicationId);
      const acceptedStatuses = new Set(["sent", "queued", "delivered"]);
      responseAlreadyLogged = Boolean(communication
        && communication.requestId === current.id
        && cleanText(communication.direction, 40).toLowerCase() === "outbound"
        && cleanText(communication.channel, 40).toLowerCase() === "sms"
        && acceptedStatuses.has(cleanText(communication.status, 40).toLowerCase()));
      if (!responseAlreadyLogged) {
        throw Object.assign(new Error("an accepted outbound response must be recorded before moving this request to the communication log"), { status: 409 });
      }
    }
    if (requestedAction === "link-patient") {
      const bhwPatientId = cleanText(input.bhwPatientId, 16).toUpperCase();
      if (!/^BHW\d{4}$/.test(bhwPatientId) || bhwPatientId === "BHW0000") {
        throw Object.assign(new Error("choose an existing non-synthetic BHW Patient Registry record"), { status: 400 });
      }
      const eligibility = typeof repository.patientLinkEligibility === "function"
        ? await repository.patientLinkEligibility(bhwPatientId)
        : { exists: await repository.patientExists(bhwPatientId), eligible: true, patientStatus: "active" };
      if (!eligibility?.exists) throw Object.assign(new Error("BHW Patient ID was not found in the Patient Registry"), { status: 404 });
      if (!eligibility.eligible || eligibility.patientStatus !== "active") {
        throw Object.assign(new Error("only an active Patient Registry record can be connected to new Front Desk work"), { status: 409 });
      }
    }
    if (input.expectedVersion && Number(input.expectedVersion) !== Number(current.version)) {
      throw Object.assign(new Error("request changed; refresh before applying this action"), { status: 409 });
    }
    const savedResult = await repository.commitPatientRequestAction({
      previousVersion: current.version,
      request: result.request,
      action: result.action,
      actionHash: result.actionHash,
      user,
    });
    if (savedResult.duplicate) return { request: savedResult.request, duplicate: true, notification: { status: "duplicate" } };
    const saved = savedResult.request;
    if (requestedAction === "link-patient"
        && (saved.bhwPatientId !== cleanText(input.bhwPatientId, 16).toUpperCase() || saved.patientMatchStatus !== "matched")) {
      throw Object.assign(new Error("the Patient Registry connection could not be verified after save"), { status: 502 });
    }
    await recordAudit(`patient-request.${result.action}`, saved, user, {
      previousStatus: result.previousStatus,
      status: saved.status,
      previousRequestType: result.previousRequestType || saved.requestType,
      requestType: saved.requestType,
      version: saved.version,
      ...(responseAlreadyLogged ? { responseCommunicationId } : {}),
    });
    const chatSource = user.source === "google-chat";
    const identityOnly = result.action === "link-patient";
    const [chatResult, notification] = await Promise.all([
      identityOnly ? Promise.resolve({ status: "not-applicable", reason: "patient-identity-connection" }) : syncChat(saved, user, { skipApi: chatSource }),
      result.statusChanged && result.action !== "reclassify" && !identityOnly && !responseAlreadyLogged
        ? notifyForCurrentState(saved, user)
        : Promise.resolve({ status: "not-applicable", reason: responseAlreadyLogged ? "response-already-logged" : identityOnly ? "patient-identity-connection" : result.action === "reclassify" ? "request-type-correction" : "status-unchanged" }),
    ]);
    return { request: saved, duplicate: false, chat: chatResult, notification };
  }

  async function manualNotify(requestId, input, user = {}) {
    const request = await repository.getPatientRequest(requestId);
    if (!request) throw Object.assign(new Error("request was not found"), { status: 404 });
    if (!canActOnRequest(request, user)) throw Object.assign(new Error("role is not authorized for this service line"), { status: 403 });
    const idempotencyKey = cleanText(input.idempotencyKey, 160);
    if (!idempotencyKey) throw Object.assign(new Error("idempotency key is required"), { status: 400 });
    return notifyForCurrentState(request, user, { mode: "manual", idempotencyKey, ignoreRuleDisabled: true });
  }

  async function sendManualSms(requestId, input, user = {}) {
    const request = await repository.getPatientRequest(requestId);
    if (!request) throw Object.assign(new Error("request was not found"), { status: 404 });
    if (!canActOnRequest(request, user)) throw Object.assign(new Error("role is not authorized for this service line"), { status: 403 });
    if (isWatchpat(request)) throw Object.assign(new Error("Messaging is disabled for WatchPAT rehearsal"), { status: 403 });
    const message = sanitizeManualSms(input.message || input.text, { noPhiAttestation: input.noPhiAttestation });
    const idempotencyKey = cleanText(input.idempotencyKey, 160);
    if (!idempotencyKey) throw Object.assign(new Error("idempotency key is required"), { status: 400 });
    if (!manualSmsEnabled) return suppressedCommunication(request, null, "manual-messaging-not-enabled", user, `manual:${idempotencyKey}`);
    if (requiresSafetyHold(request)) return suppressedCommunication(request, null, "safety-manual-review", user, `manual:${idempotencyKey}`);
    const context = await messagingContext(request);
    const consentState = evaluatePortalConsent(context.smsConsent, { bhwPatientId: request.bhwPatientId, channel: "sms" });
    if (!consentState.eligible) return suppressedCommunication(request, null, `sms-consent-${consentState.reason}`, user, `manual:${idempotencyKey}`);
    if (context.smsSuppression?.active === true) return suppressedCommunication(request, null, "sms-opted-out", user, `manual:${idempotencyKey}`);
    const destination = cleanText(context.contact?.phoneE164 || context.contact?.phone, 40);
    if (!destination || context.contact?.active === false) return suppressedCommunication(request, null, "sms-destination-unavailable", user, `manual:${idempotencyKey}`);
    if (!dialpad?.configured) return suppressedCommunication(request, null, "messaging-not-configured", user, `manual:${idempotencyKey}`);
    const quiet = quietHoursState(clock(), quietHours);
    const id = deterministicId("sms-manual", request.id, idempotencyKey);
    const reservation = await reserveCommunication(baseCommunication(request, {
      id,
      content: message,
      templateId: "manual-no-phi",
      actor: user.sub,
      status: quiet.quiet ? "queued" : "pending",
      statusReason: quiet.quiet ? "quiet-hours" : "",
      sendAfter: quiet.quiet ? quiet.sendAfter : iso(clock()),
      destinationHash: deterministicId("sms-destination", destination),
      idempotencyKeyHash: deterministicId(idempotencyKey),
      containsPhi: false,
    }));
    if (reservation.created === false) return { status: reservation.communication.status, duplicate: true, communication: reservation.communication };
    if (quiet.quiet) return { status: "queued", duplicate: false, communication: reservation.communication };
    const communication = await deliverCommunication(reservation.communication, destination);
    await recordAudit(`patient-request.manual-sms-${communication.status}`, request, user, { communicationId: id });
    return { status: communication.status, duplicate: false, communication };
  }

  async function dispatchDue(header) {
    await verifyDispatcher(header);
    if (!automationEnabled && !manualSmsEnabled && !medicationSmsEnabled) return { processed: 0, results: [] };
    const due = await repository.listDueCommunications(iso(clock()), 50);
    const results = [];
    for (const queued of due) {
      const request = await repository.getPatientRequest(queued.requestId);
      const allowed = (queued.templateId === "manual-no-phi" && manualSmsEnabled)
        || automationEnabled
        || (medicationSmsEnabled && request?.requestType === "refill" && request?.source === "patient-medication-html");
      if (!allowed) continue;
      const claimed = await repository.claimCommunication(queued.id, iso(clock()));
      if (!claimed?.claimed) continue;
      if (!request) {
        await updateCommunication(queued.id, { status: "failed", statusReason: "request-not-found", updatedAt: iso(clock()) });
        continue;
      }
      const context = await messagingContext(request);
      const consent = evaluatePortalConsent(context.smsConsent, { bhwPatientId: request.bhwPatientId, channel: "sms" });
      if (!consent.eligible || context.smsSuppression?.active === true) {
        await updateCommunication(queued.id, { status: "suppressed", statusReason: context.smsSuppression?.active ? "sms-opted-out" : `sms-consent-${consent.reason}`, updatedAt: iso(clock()) });
        results.push({ id: queued.id, status: "suppressed" });
        continue;
      }
      const destination = cleanText(context.contact?.phoneE164 || context.contact?.phone, 40);
      const delivered = destination ? await deliverCommunication(claimed.communication, destination) : null;
      if (!delivered) await updateCommunication(queued.id, { status: "suppressed", statusReason: "sms-destination-unavailable", updatedAt: iso(clock()) });
      results.push({ id: queued.id, status: delivered?.status || "suppressed" });
    }
    return { processed: results.length, results };
  }

  async function handleDialpadWebhook(rawBody) {
    if (!dialpad?.webhookConfigured) throw Object.assign(new Error("Dialpad webhook is not configured"), { status: 503 });
    const payload = dialpad.verifyWebhook(rawBody);
    const event = normalizeDialpadEvent(payload, clock());
    if (!event) return { ok: true, ignored: true, reason: "non-actionable-event" };
    if (event.kind === "delivery-status" || event.direction === "outbound") {
      const updated = event.providerMessageId
        ? await repository.updateCommunicationDelivery(event.providerMessageId, {
          status: deliveryStatus(event.providerStatus),
          providerStatus: event.providerStatus,
          providerDetail: event.providerDetail,
          providerEventAt: event.occurredAt,
          updatedAt: iso(clock()),
        }) : 0;
      return { ok: true, deliveryUpdated: updated };
    }
    const phone = event.from;
    const optOut = event.kind === "sms" && isSmsOptOut(event.text);
    const optIn = event.kind === "sms" && isSmsOptIn(event.text);
    if ((optOut || optIn) && typeof repository.setPhoneSmsSuppression === "function") {
      await repository.setPhoneSmsSuppression(phone, {
        active: optOut,
        source: optOut ? "dialpad-stop" : "dialpad-start",
        occurredAt: event.occurredAt,
      });
    }
    const patients = phone && typeof repository.findPatientsByPhone === "function" ? await repository.findPatientsByPhone(phone) : [];
    const patient = patients.length === 1 ? patients[0] : null;
    const providerKey = event.providerMessageId || deterministicId(event.kind, phone, event.occurredAt, event.text);
    const communicationId = deterministicId("dialpad-inbound", providerKey);
    if (typeof repository.getCommunication === "function" && await repository.getCommunication(communicationId)) {
      return { ok: true, duplicate: true };
    }
    if (!patient) {
      await reserveCommunication(baseCommunication(null, {
        id: communicationId,
        direction: "inbound",
        content: event.text,
        actor: "dialpad",
        status: "unmatched",
        statusReason: optOut ? "opt-out-unmatched" : patients.length > 1 ? "shared-phone-number" : "patient-not-matched",
        destinationHash: phone ? deterministicId("sms-destination", phone) : "",
        providerMessageId: event.providerMessageId,
        providerStatus: event.providerStatus,
        containsPhi: true,
      }));
      return { ok: true, matched: false, optedOut: optOut, reason: optOut ? "opt-out-unmatched" : patients.length > 1 ? "shared-phone-number" : "patient-not-matched" };
    }

    const systemUser = { sub: "system:dialpad", role: "system", name: "Dialpad", source: "dialpad" };
    if (optOut) {
      await repository.setSmsSuppression(patient.bhwPatientId, { active: true, source: "dialpad-stop", occurredAt: event.occurredAt });
      await reserveCommunication(baseCommunication({ id: "", bhwPatientId: patient.bhwPatientId }, {
        id: communicationId,
        direction: "inbound",
        content: event.text,
        actor: "dialpad",
        status: "received",
        statusReason: "opt-out",
        destinationHash: deterministicId("sms-destination", phone),
        providerMessageId: event.providerMessageId,
        providerStatus: event.providerStatus,
        containsPhi: false,
      }));
      await recordAudit("patient.sms-opted-out", { id: "", bhwPatientId: patient.bhwPatientId }, systemUser, { source: "dialpad" });
      return { ok: true, matched: true, optedOut: true };
    }
    if (optIn) {
      await repository.setSmsSuppression(patient.bhwPatientId, { active: false, source: "dialpad-start", occurredAt: event.occurredAt });
      await reserveCommunication(baseCommunication({ id: "", bhwPatientId: patient.bhwPatientId }, {
        id: communicationId,
        direction: "inbound",
        content: event.text,
        actor: "dialpad",
        status: "received",
        statusReason: "opt-in",
        destinationHash: deterministicId("sms-destination", phone),
        providerMessageId: event.providerMessageId,
        providerStatus: event.providerStatus,
        containsPhi: false,
      }));
      await recordAudit("patient.sms-opted-in", { id: "", bhwPatientId: patient.bhwPatientId }, systemUser, { source: "dialpad" });
      return { ok: true, matched: true, optedIn: true };
    }

    let request = typeof repository.findLatestOpenPatientRequest === "function"
      ? await repository.findLatestOpenPatientRequest(patient.bhwPatientId) : null;
    if (!request) {
      const created = await createRequest({
        bhwPatientId: patient.bhwPatientId,
        requestType: "general",
        source: event.source,
        sourceReference: providerKey,
        summary: event.text,
        priority: "routine",
      }, systemUser);
      request = created.request;
    }
    const reservation = await reserveCommunication(baseCommunication(request, {
      id: communicationId,
      direction: "inbound",
      content: event.text,
      actor: "dialpad",
      status: "received",
      destinationHash: deterministicId("sms-destination", phone),
      providerMessageId: event.providerMessageId,
      providerStatus: event.providerStatus,
      containsPhi: true,
    }));
    await recordAudit("patient-request.communication-received", request, systemUser, {
      channel: event.kind === "sms" ? "sms" : "voice",
      communicationId,
      duplicate: reservation.created === false,
    });
    return { ok: true, matched: true, requestId: request.id, duplicate: reservation.created === false };
  }

  async function handleChatEvent(request) {
    await chat.verifyInteraction(request.headers.get("authorization"));
    const event = await request.json();
    const eventType = cleanText(event.type || event.eventType, 80).toUpperCase();
    if (eventType === "ADDED_TO_SPACE") {
      await recordAudit("google-chat.installed", null, { sub: "system:google-chat", role: "system" }, { space: cleanText(event.space?.name, 200) });
      return { text: "CrewOS is connected. New requests for this service line will appear here as actionable cards." };
    }
    if (eventType === "MESSAGE" || eventType === "APP_COMMAND") {
      return { text: "Use a CrewOS request card to assign, start, resolve, or escalate work. Detailed patient information stays in CrewOS." };
    }
    if (eventType !== "CARD_CLICKED") return { text: "CrewOS received the event." };
    const actor = chat.actor(event);
    const parameters = chatActionParameters(event);
    const requestId = cleanText(parameters.requestId, 100);
    const workflowAction = cleanText(parameters.workflowAction, 80);
    const providerEventId = cleanText(event.eventId, 200);
    const eventId = providerEventId || deterministicId(
      "chat-event",
      requestId,
      workflowAction,
      parameters.status,
      parameters.outcome,
      parameters.reason,
      parameters.requestVersion,
      event.eventTime,
      event.message?.name,
      actor.sub,
    );
    try {
      const result = await action(requestId, {
        action: workflowAction,
        status: parameters.status,
        outcome: parameters.outcome,
        reason: parameters.reason,
        idempotencyKey: eventId,
        expectedVersion: Number(parameters.requestVersion) || undefined,
      }, actor);
      return chat.responseCard(result.request, result.duplicate ? "This action was already applied." : "CrewOS status updated.");
    } catch (error) {
      const current = requestId ? await repository.getPatientRequest(requestId).catch(() => null) : null;
      if (current) {
        return {
          ...buildGoogleChatCard(current, { crewOsUrl: safeHttpsUrl(environment.CREWOS_REQUESTS_URL) }),
          text: cleanText(error.message, 240),
          actionResponse: { type: "UPDATE_MESSAGE" },
        };
      }
      return { text: cleanText(error.message || "CrewOS could not apply that action.", 240) };
    }
  }

  async function listNotificationRules() {
    const stored = typeof repository.listNotificationRules === "function" ? await repository.listNotificationRules() : [];
    const byId = new Map(stored.map((rule) => [rule.id, rule]));
    return defaultNotificationRules().map((base) => sanitizeRuleOverride(
      byId.get(base.id) || notificationOverrideFromEnvironment(environment, base.id) || {}, base, clock(), byId.get(base.id)?.updatedBy || "default",
    ));
  }

  async function saveNotificationRule(ruleId, input, user = {}) {
    if (!["executive", "operations-manager"].includes(normalizeStaffRole(user.role))) {
      throw Object.assign(new Error("operations role is required to change notification rules"), { status: 403 });
    }
    const base = defaultNotificationRules().find((rule) => rule.id === ruleId);
    const rule = sanitizeRuleOverride(input, base, clock(), user.sub);
    await repository.saveNotificationRule(rule, user);
    await recordAudit("notification-rule.updated", null, user, { ruleId });
    return rule;
  }

  async function requireReadableRequest(requestId, user = {}) {
    const patientRequest = await repository.getPatientRequest(requestId);
    if (!patientRequest) throw Object.assign(new Error("request was not found"), { status: 404 });
    if (!canViewRequest(patientRequest, user)) {
      throw Object.assign(new Error("role is not authorized to view this request"), { status: 403 });
    }
    return patientRequest;
  }

  async function decorateTeamNoteIndicators(rows, user = {}) {
    if (typeof repository.getTeamNoteReadStates !== "function") {
      return rows.map((request) => ({ ...request, teamNoteUnread: false, teamNoteMentioned: false }));
    }
    const states = await repository.getTeamNoteReadStates(user.sub, rows.map((request) => request.id));
    return rows.map((request) => {
      const indicator = teamNoteIndicator(request, states?.[request.id] || {}, user);
      const { teamNoteLastAuthorId: _authorId, teamNoteLastAuthorName: _authorName, ...visibleRequest } = request;
      return { ...visibleRequest, ...indicator };
    });
  }

  async function listTeamNotes(requestId, user = {}, before = "") {
    const patientRequest = await requireReadableRequest(requestId, user);
    if (typeof repository.listRequestTeamNotes !== "function") {
      throw Object.assign(new Error("team notes are not configured"), { status: 503 });
    }
    if (before && (!Number.isFinite(Date.parse(before)) || new Date(before).toISOString() !== before)) throw Object.assign(new Error("valid note history cursor required"), { status: 400 });
    const result = await repository.listRequestTeamNotes(patientRequest.id, user.sub, before);
    const notes = Array.isArray(result?.notes) ? result.notes : [];
    const lastReadAt = cleanText(result?.lastReadAt, 40);
    return {
      notes: notes.map(presentTeamNote),
      nextBefore: result.nextBefore || null,
      unreadCount: notes.filter((note) => noteIsUnread(note, lastReadAt, user)).length,
      lastReadAt,
      lastNoteAt: cleanText(notes.at(-1)?.createdAt, 40),
    };
  }

  async function createTeamNote(requestId, input, user = {}) {
    const patientRequest = await requireReadableRequest(requestId, user);
    if (isWatchpat(patientRequest)) throw Object.assign(new Error("Use structured WatchPAT rehearsal checkpoints instead of notes"), { status: 403 });
    if (typeof repository.createRequestTeamNote !== "function") {
      throw Object.assign(new Error("team notes are not configured"), { status: 503 });
    }
    const note = sanitizeTeamNote(input, { requestId: patientRequest.id, user, now: clock() });
    const result = await repository.createRequestTeamNote(note, user);
    return { ...result, note: presentTeamNote(result.note) };
  }

  async function markTeamNotesRead(requestId, input = {}, user = {}) {
    const patientRequest = await requireReadableRequest(requestId, user);
    if (typeof repository.markRequestTeamNotesRead !== "function") {
      throw Object.assign(new Error("team notes are not configured"), { status: 503 });
    }
    const latest = cleanText(patientRequest.teamNoteLastAt, 40);
    if (!latest) return { requestId: patientRequest.id, lastReadAt: "" };
    const supplied = cleanText(input.readThroughAt || latest, 40);
    const suppliedDate = new Date(supplied);
    const current = clock();
    if (!Number.isFinite(suppliedDate.getTime()) || suppliedDate.getTime() > current.getTime() + 60_000) {
      throw Object.assign(new Error("valid team-note read timestamp is required"), { status: 400 });
    }
    const readThroughAt = supplied > latest ? latest : supplied;
    return repository.markRequestTeamNotesRead(patientRequest.id, user.sub, readThroughAt, iso(current));
  }

  return {
    automationEnabled,
    manualSmsEnabled,
    medicationSmsEnabled,
    patientContentFreshMinutes,
    requestActions: [...REQUEST_ACTIONS],
    createRequest,
    projectPatientContent,
    syncCreatedRequest,
    action,
    manualNotify,
    sendManualSms,
    dispatchDue,
    verifyDispatcher,
    handleDialpadWebhook,
    handleChatEvent,
    listNotificationRules,
    saveNotificationRule,
    async listRequests(filters, user) {
      const rows = await repository.listPatientRequests(filters, user);
      return decorateTeamNoteIndicators(rows
        // Pilot work must not inflate the ordinary live staff queue or its counts.
        .filter((request) => !isWatchpat(request) || (filters.source === 'watchpat' && request.bhwPatientId === 'BHW0000'))
        .filter((request) => canViewRequest(request, user))
        .map((request) => ({ ...request, canAct: canActOnRequest(request, user) })), user);
    },
    async getRequest(id, user) {
      const request = await requireReadableRequest(id, user);
      return (await decorateTeamNoteIndicators([{ ...request, canAct: canActOnRequest(request, user) }], user))[0];
    },
    async listCommunications(id, user) {
      await this.getRequest(id, user);
      return repository.listRequestCommunications(id);
    },
    listTeamNotes,
    createTeamNote,
    markTeamNotesRead,
  };
}
