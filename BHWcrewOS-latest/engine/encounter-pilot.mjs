import {
  buildEncounterPacket,
  canQueueCharmEntry,
  urgencyFor,
} from "./encounter-workflow.mjs";
import { normalizeEncounterOwner } from "./staff-identity.mjs";

export const PILOT_STORAGE_VERSION = 1;
export const CHARM_PACKET_SCHEMA = "bhw-charm-draft/v2";

const LEVEL_RANK = Object.freeze({
  ontrack: 0,
  warning: 1,
  critical: 2,
  overdue: 3,
  complete: 4,
});

function cleanText(value, fallback = "") {
  return String(value ?? fallback).trim();
}

function cleanList(values = []) {
  return Array.from(new Set([].concat(values).map((value) => cleanText(value).toUpperCase()).filter(Boolean)));
}

function cleanAuditTrail(values = []) {
  return [].concat(values || []).slice(-100).map((entry) => ({
    at: cleanText(entry?.at) || new Date().toISOString(),
    text: cleanText(entry?.text).slice(0, 240),
  })).filter((entry) => entry.text);
}

export function encounterMetadata(encounter = {}) {
  return {
    id: cleanText(encounter.id),
    encounterId: cleanText(encounter.encounterId || encounter.id),
    bhwPatientId: cleanText(encounter.bhwPatientId).toUpperCase(),
    updatedAt: cleanText(encounter.updatedAt),
    completedAt: cleanText(encounter.completedAt),
    provider: cleanText(encounter.provider, "Amaris"),
    visitType: cleanText(encounter.visitType, "Office visit"),
    payer: cleanText(encounter.payer, "Unknown payer"),
    status: cleanText(encounter.status, "visit_complete"),
    owner: normalizeEncounterOwner(encounter.owner),
    providerApproved: Boolean(encounter.providerApproved),
    charmDraftSaved: Boolean(encounter.charmDraftSaved),
    auditTrail: cleanAuditTrail(encounter.auditTrail),
  };
}

export function serializeQueue(encounters = []) {
  return JSON.stringify({
    version: PILOT_STORAGE_VERSION,
    savedAt: new Date().toISOString(),
    encounters: encounters.map(encounterMetadata).filter((encounter) => encounter.id),
  });
}

export function parseQueue(raw, clinicalById = {}) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.version !== PILOT_STORAGE_VERSION || !Array.isArray(parsed.encounters)) return [];
    return parsed.encounters.map((metadata) => {
      const sessionClinical = clinicalById?.[metadata.id];
      const legacyNote = typeof sessionClinical === "string" ? sessionClinical : "";
      return buildEncounterPacket({
        ...metadata,
        note: cleanText(sessionClinical?.note || legacyNote),
        sourceTranscript: cleanText(sessionClinical?.sourceTranscript),
        notePlan: sessionClinical?.notePlan,
        noteBuilderInput: sessionClinical?.noteBuilderInput,
        encounterSnapshot: sessionClinical?.encounterSnapshot,
        noteDraftMeta: sessionClinical?.noteDraftMeta,
        coverage: sessionClinical?.coverage,
        codes: cleanList(sessionClinical?.codes),
        diagnoses: cleanList(sessionClinical?.diagnoses),
        medications: Array.isArray(sessionClinical?.medications) ? sessionClinical.medications : [],
        orders: Array.isArray(sessionClinical?.orders) ? sessionClinical.orders : [],
        referrals: Array.isArray(sessionClinical?.referrals) ? sessionClinical.referrals : [],
        followUp: Array.isArray(sessionClinical?.followUp) ? sessionClinical.followUp : [],
        patientInstructions: Array.isArray(sessionClinical?.patientInstructions) ? sessionClinical.patientInstructions : [],
        pendingResults: Array.isArray(sessionClinical?.pendingResults) ? sessionClinical.pendingResults : [],
        returnPrecautions: Array.isArray(sessionClinical?.returnPrecautions) ? sessionClinical.returnPrecautions : [],
        tasks: Array.isArray(sessionClinical?.tasks) ? sessionClinical.tasks : [],
        documents: Array.isArray(sessionClinical?.documents) ? sessionClinical.documents : [],
        codingRecommendations: Array.isArray(sessionClinical?.codingRecommendations) ? sessionClinical.codingRecommendations : [],
        clinicalAudit: sessionClinical?.clinicalAudit,
        medicationEpaCases: Array.isArray(sessionClinical?.medicationEpaCases) ? sessionClinical.medicationEpaCases : [],
      });
    }).filter((encounter) => encounter.id);
  } catch {
    return [];
  }
}

export function alertTransition(encounter, previousLevel = "ontrack", now = new Date()) {
  const urgency = urgencyFor(encounter, now);
  const previousRank = LEVEL_RANK[previousLevel] ?? 0;
  const currentRank = LEVEL_RANK[urgency.level] ?? 0;
  if (encounter.status === "closed" || currentRank < 1 || currentRank <= previousRank) return null;
  return {
    encounterId: cleanText(encounter.id),
    level: urgency.level,
    label: urgency.label,
    hours: urgency.hours,
  };
}

export function buildCharmPacket(encounter = {}, now = new Date()) {
  const gate = canQueueCharmEntry(encounter);
  const charmPatientId = cleanText(encounter.charmPatientId || encounter.mrn).toUpperCase();
  const dateOfService = cleanText(encounter.dateOfService || encounter.completedAt).slice(0, 10);
  const patientDisplayName = cleanText(encounter.patientDisplayName);
  const patientDateOfBirth = cleanText(encounter.patientDateOfBirth).slice(0, 10);
  const reasons = gate.reasons.slice();
  if (!charmPatientId) reasons.push("The encounter needs the patient's exact Charm Patient Record ID (Patient Registry MRN or BHW patient ID) before guided handoff.");
  if (!dateOfService) reasons.push("The encounter needs a date of service before guided handoff.");
  if (!cleanText(encounter.provider)) reasons.push("The encounter needs a provider before guided handoff.");
  if (reasons.length) return { ok: false, reasons, packet: null };
  const encounterId = cleanText(encounter.encounterId || encounter.id);
  return {
    ok: true,
    reasons: [],
    packet: {
      schema: CHARM_PACKET_SCHEMA,
      approved: true,
      handoffMode: "guided_exact_match",
      createdAt: new Date(now).toISOString(),
      encounterId,
      charmPatientId,
      dateOfService,
      patientDisplayName,
      patientDateOfBirth,
      bhwPatientId: cleanText(encounter.bhwPatientId).toUpperCase(),
      provider: cleanText(encounter.provider),
      completedAt: cleanText(encounter.completedAt),
      payer: cleanText(encounter.payer),
      visitType: cleanText(encounter.visitType),
      note: cleanText(encounter.note),
      codes: cleanList(encounter.codes),
      diagnoses: cleanList(encounter.diagnoses),
      medications: [].concat(encounter.medications || []),
      orders: [].concat(encounter.orders || []),
      referrals: [].concat(encounter.referrals || []),
      followUp: [].concat(encounter.followUp || []),
      patientInstructions: [].concat(encounter.patientInstructions || []),
      pendingResults: [].concat(encounter.pendingResults || []),
      returnPrecautions: [].concat(encounter.returnPrecautions || []),
      match: {
        charmPatientId,
        bhwPatientId: cleanText(encounter.bhwPatientId).toUpperCase(),
        encounterId,
        dateOfService,
        provider: cleanText(encounter.provider),
        patientDisplayName,
        patientDateOfBirth,
      },
    },
  };
}
