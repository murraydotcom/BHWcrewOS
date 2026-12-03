// Weekly check-in reminders for patients in remote patient monitoring (RPM),
// chronic care management (CCM) and any other configured care program.
//
// One no-PHI Dialpad text per patient per week links to the myBHW check-in,
// where the patient enters how they feel and what has changed. Answers stay in
// Health Core; this service only records that a reminder went out.
//
// Off unless PATIENT_CHECKIN_OUTREACH_ENABLED=true. While
// PATIENT_CHECKIN_OUTREACH_SYNTHETIC_ONLY is not "false", only the synthetic
// patient BHW0000 is considered, and BHW0000 is recorded as a preview without
// calling Dialpad. Consent, STOP opt-out, active-patient, verified-destination,
// quiet-hours and once-per-week controls always apply.

import { deterministicId, quietHoursState, renderSmsTemplate } from "./workflow-automation.mjs";

export const CHECKIN_OUTREACH_TEMPLATE_ID = "weekly-checkin:sms";
export const SYNTHETIC_PATIENT_ID = "BHW0000";
export const CHECKIN_OUTREACH_PROGRAMS = Object.freeze([
  "APCM", "CCM", "PCM", "BHI", "COCM", "CHI", "PIN", "PIN-PS", "RPM", "RTM",
]);
export const DEFAULT_CHECKIN_PROGRAMS = Object.freeze(["RPM", "CCM"]);
export const DEFAULT_CHECKIN_TEMPLATE = "BHW Medical Group: Time for your weekly check-in. "
  + "Tell your care team how you are feeling and anything that has changed: {{patientPortalUrl}} "
  + "Reply STOP to opt out.";

const cleanText = (value, max = 240) => String(value ?? "").trim().slice(0, max);
const iso = (value) => (value instanceof Date ? value : new Date(value)).toISOString();
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function safeHttpsUrl(value) {
  try {
    const url = new URL(cleanText(value, 1000));
    return url.protocol === "https:" ? url.toString() : "";
  } catch { return ""; }
}

export function checkinOutreachConfig(environment = {}) {
  const programs = cleanText(environment.PATIENT_CHECKIN_OUTREACH_PROGRAMS, 200)
    .split(",").map((item) => item.trim().toUpperCase()).filter((item) => CHECKIN_OUTREACH_PROGRAMS.includes(item));
  const day = Number.parseInt(cleanText(environment.PATIENT_CHECKIN_OUTREACH_DAY, 2), 10);
  return {
    enabled: cleanText(environment.PATIENT_CHECKIN_OUTREACH_ENABLED, 10).toLowerCase() === "true",
    syntheticOnly: cleanText(environment.PATIENT_CHECKIN_OUTREACH_SYNTHETIC_ONLY, 10).toLowerCase() !== "false",
    programs: programs.length ? [...new Set(programs)] : [...DEFAULT_CHECKIN_PROGRAMS],
    sendDay: Number.isInteger(day) && day >= 0 && day <= 6 ? day : 1,
    checkinUrl: safeHttpsUrl(environment.PATIENT_CHECKIN_URL) || safeHttpsUrl(environment.PATIENT_PORTAL_URL),
    template: cleanText(environment.PATIENT_CHECKIN_OUTREACH_TEMPLATE, 480) || DEFAULT_CHECKIN_TEMPLATE,
    quietHours: {
      timeZone: cleanText(environment.SMS_TIME_ZONE || "America/New_York", 100),
      start: cleanText(environment.SMS_QUIET_HOURS_START || "20:00", 20),
      end: cleanText(environment.SMS_QUIET_HOURS_END || "08:00", 20),
    },
  };
}

function localParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { date: `${values.year}-${values.month}-${values.day}`, weekday: WEEKDAYS.indexOf(values.weekday) };
}

export function localWeekday(now = new Date(), timeZone = "America/New_York") {
  return localParts(now instanceof Date ? now : new Date(now), timeZone).weekday;
}

// ISO-8601 week (Monday start) of the local calendar date, e.g. "2026-W49".
export function checkinWeekKey(now = new Date(), timeZone = "America/New_York") {
  const { date } = localParts(now instanceof Date ? now : new Date(now), timeZone);
  const day = new Date(`${date}T00:00:00.000Z`);
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((day - yearStart) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

// Active enrollments in the configured programs, one entry per patient.
export function eligibleCheckinPatients(enrollments = [], programs = DEFAULT_CHECKIN_PROGRAMS) {
  const wanted = new Set(programs);
  const byPatient = new Map();
  for (const enrollment of Array.isArray(enrollments) ? enrollments : []) {
    const bhwPatientId = cleanText(enrollment?.bhwPatientId, 20).toUpperCase();
    const program = cleanText(enrollment?.program, 20).toUpperCase();
    if (!/^BHW\d{4}$/.test(bhwPatientId) || !wanted.has(program)) continue;
    if (cleanText(enrollment?.status, 40).toLowerCase() !== "active") continue;
    const entry = byPatient.get(bhwPatientId) || { bhwPatientId, programs: [] };
    if (!entry.programs.includes(program)) entry.programs.push(program);
    byPatient.set(bhwPatientId, entry);
  }
  return [...byPatient.values()]
    .map((entry) => ({ ...entry, programs: entry.programs.sort() }))
    .sort((left, right) => left.bhwPatientId.localeCompare(right.bhwPatientId));
}

function consentEligible(consent, bhwPatientId) {
  if (!consent) return "sms-consent-not-found";
  if (consent.bhwPatientId !== bhwPatientId || consent.channel !== "sms") return "sms-consent-patient-or-channel-mismatch";
  if (consent.status !== "current") return `sms-consent-${consent.status || "not-current"}`;
  if (!consent.verifiedAt || !consent.evidenceReference) return "sms-consent-verification-missing";
  return "";
}

export function weeklyCheckinCommunicationId(bhwPatientId, week) {
  return deterministicId("weekly-checkin", bhwPatientId, week);
}

export function createCheckinOutreachService(repository, {
  environment = process.env,
  dialpad = null,
  clock = () => new Date(),
  verifyDispatcher = null,
  logger = console,
} = {}) {
  const config = checkinOutreachConfig(environment);

  async function recordAudit(eventType, bhwPatientId, metadata = {}) {
    if (typeof repository.recordWorkflowAudit !== "function") return;
    await repository.recordWorkflowAudit({
      eventType,
      requestId: "",
      bhwPatientId,
      actor: "system:weekly-checkin",
      actorRole: "system",
      metadata,
      occurredAt: iso(clock()),
    });
  }

  async function enrolledPatients() {
    if (typeof repository.listActiveCareProgramEnrollments !== "function") {
      throw Object.assign(new Error("care-program enrollments are unavailable"), { status: 503 });
    }
    const enrollments = await repository.listActiveCareProgramEnrollments(config.programs);
    return eligibleCheckinPatients(enrollments, config.programs);
  }

  function communication(bhwPatientId, week, content, { status, statusReason = "" }) {
    const now = iso(clock());
    return {
      id: weeklyCheckinCommunicationId(bhwPatientId, week),
      requestId: "",
      bhwPatientId,
      patientReference: deterministicId("patient", bhwPatientId),
      direction: "outbound",
      channel: "sms",
      transport: "dialpad",
      content,
      containsPhi: false,
      templateId: CHECKIN_OUTREACH_TEMPLATE_ID,
      outreachWeek: week,
      status,
      statusReason,
      sendAfter: now,
      destinationHash: "",
      providerMessageId: "",
      providerStatus: "",
      idempotencyKeyHash: deterministicId("weekly-checkin", week),
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      createdBy: "system:weekly-checkin",
    };
  }

  async function sendOne(patient, week, content) {
    const { bhwPatientId } = patient;
    if (bhwPatientId === SYNTHETIC_PATIENT_ID) {
      const reservation = await repository.reserveCommunication(
        communication(bhwPatientId, week, content, { status: "not-sent", statusReason: "synthetic-preview" }),
      );
      if (reservation.created === false) return { status: "already-sent-this-week" };
      await recordAudit("weekly-checkin.preview-recorded", bhwPatientId, { week, programs: patient.programs });
      return { status: "preview", reason: "synthetic-preview" };
    }
    if (config.syntheticOnly) return { status: "skipped", reason: "synthetic-only" };

    const existing = typeof repository.getCommunication === "function"
      ? await repository.getCommunication(weeklyCheckinCommunicationId(bhwPatientId, week)) : null;
    if (existing) return { status: "already-sent-this-week" };

    const context = await repository.getPatientMessagingContext(bhwPatientId);
    if (!context?.patient || context.patient.patientStatus !== "active") return { status: "suppressed", reason: "patient-not-active" };
    const consentReason = consentEligible(context.smsConsent, bhwPatientId);
    if (consentReason) return { status: "suppressed", reason: consentReason };
    if (context.smsSuppression?.active === true) return { status: "suppressed", reason: "sms-opted-out" };
    const destination = cleanText(context.contact?.phoneE164 || context.contact?.phone, 40);
    if (!destination || context.contact?.active === false) return { status: "suppressed", reason: "sms-destination-unavailable" };
    if (!dialpad?.configured) return { status: "suppressed", reason: "messaging-not-configured" };

    const reservation = await repository.reserveCommunication({
      ...communication(bhwPatientId, week, content, { status: "pending" }),
      destinationHash: deterministicId("sms-destination", destination),
    });
    if (reservation.created === false) return { status: "already-sent-this-week" };
    const id = reservation.communication.id;
    try {
      const delivery = await dialpad.sendSms({ to: destination, text: content, idempotencyKey: id });
      await repository.updateCommunication(id, {
        status: "sent", statusReason: "", sentAt: iso(clock()), updatedAt: iso(clock()), attempts: 1, ...delivery,
      });
      await recordAudit("weekly-checkin.sent", bhwPatientId, { week, communicationId: id });
      return { status: "sent" };
    } catch (error) {
      await repository.updateCommunication(id, {
        status: "failed",
        statusReason: cleanText(error.code || "provider-error", 80),
        providerStatus: cleanText(error.providerStatus, 80),
        providerDetail: cleanText(error.providerDetail, 240),
        failedAt: iso(clock()),
        updatedAt: iso(clock()),
        attempts: 1,
      });
      await recordAudit("weekly-checkin.failed", bhwPatientId, { week, communicationId: id });
      return { status: "failed", reason: cleanText(error.code || "provider-error", 80) };
    }
  }

  return {
    config: {
      enabled: config.enabled,
      syntheticOnly: config.syntheticOnly,
      programs: [...config.programs],
      sendDay: config.sendDay,
      linkConfigured: Boolean(config.checkinUrl),
    },

    // Called by Cloud Scheduler (same OIDC identity as /v1/workflow/dispatch),
    // ideally daily at mid-morning. Sends on the configured weekday, and on
    // later days of the same week for anyone who has not had this week's text.
    async run(authorizationHeader) {
      if (typeof verifyDispatcher !== "function") {
        throw Object.assign(new Error("weekly check-in dispatcher is not configured"), { status: 503 });
      }
      await verifyDispatcher(authorizationHeader);
      const now = clock();
      const week = checkinWeekKey(now, config.quietHours.timeZone);
      const base = { enabled: config.enabled, syntheticOnly: config.syntheticOnly, week, processed: 0, results: [] };
      if (!config.enabled) return { ...base, reason: "outreach-not-enabled" };
      const weekday = localWeekday(now, config.quietHours.timeZone);
      const dayIndex = (weekday + 6) % 7;
      const sendIndex = (config.sendDay + 6) % 7;
      if (dayIndex < sendIndex) return { ...base, reason: "before-send-day" };
      if (quietHoursState(now, config.quietHours).quiet) return { ...base, reason: "quiet-hours" };
      if (!config.checkinUrl) throw Object.assign(new Error("PATIENT_CHECKIN_URL is not configured"), { status: 503 });
      const content = renderSmsTemplate({ template: config.template }, { patientPortalUrl: config.checkinUrl });
      const patients = await enrolledPatients();
      const results = [];
      for (const patient of patients) {
        try {
          results.push({ bhwPatientId: patient.bhwPatientId, programs: patient.programs, ...await sendOne(patient, week, content) });
        } catch (error) {
          logger.error?.(JSON.stringify({ event: "weekly-checkin.error", status: Number(error.status) || 500 }));
          results.push({ bhwPatientId: patient.bhwPatientId, programs: patient.programs, status: "failed", reason: "service-error" });
        }
      }
      return { ...base, processed: results.length, results };
    },

    // Staff view of this week's reminders: who is enrolled and whether the
    // text went out. No names, phone numbers or answers are returned.
    async status() {
      const now = clock();
      const week = checkinWeekKey(now, config.quietHours.timeZone);
      const patients = await enrolledPatients();
      const rows = [];
      for (const patient of patients) {
        if (config.syntheticOnly && patient.bhwPatientId !== SYNTHETIC_PATIENT_ID) continue;
        const record = typeof repository.getCommunication === "function"
          ? await repository.getCommunication(weeklyCheckinCommunicationId(patient.bhwPatientId, week)) : null;
        rows.push({
          bhwPatientId: patient.bhwPatientId,
          programs: patient.programs,
          week,
          reminder: record ? { status: record.status, statusReason: record.statusReason || "", sentAt: record.sentAt || record.createdAt || "" } : null,
        });
      }
      return { week, ...this.config, patients: rows };
    },
  };
}
