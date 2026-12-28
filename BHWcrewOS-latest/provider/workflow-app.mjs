import { analyzeNote } from "../engine/note-analyze.mjs";
import { createPermission, creationKeyFor, listPatientsWithRetry, resetCreationKey } from "./encounter-create-guard.mjs";
import { canApproveDocumentation } from "../engine/documentation-authority.mjs";
import {
  WORKFLOW_STATUS,
  STATUS_LABELS,
  urgencyFor,
  buildEncounterPacket,
  canQueueCharmEntry,
  isProviderReviewStatus,
  summarizeQueue,
  refreshEncounterIntelligence,
} from "../engine/encounter-workflow.mjs";
import {
  applyCodingOpportunity,
  approvedCodingAddenda,
  requiresProviderCodingResolution,
  resolveCodingClarification,
} from "../engine/coding-opportunities.mjs";
import {
  approvedAuditAddenda,
  assertClinicalAuditReport,
  carryForwardClinicalAuditDecisions,
  clinicalAuditSummary,
  controlledClinicalFinding,
  normalizeClinicalAudit,
  parseClinicalAuditReport,
  resolveClinicalAuditFinding,
} from "../engine/clinical-audit.mjs";
import {
  alertTransition,
  buildCharmPacket,
  parseQueue,
  serializeQueue,
} from "../engine/encounter-pilot.mjs";
import { createEncounterCloudClient } from "./cloud-queue.mjs";
import { showCrewToast } from "../shared/crew-toast.mjs";
import {
  controlledMedicationReviews,
  normalizeMedication,
  normalizeStructuredEncounter,
  structuredEncounterAfterNoteEdit,
  structuredLines,
} from "../engine/structured-encounter.mjs";
import { visitSafetyStrip } from "../engine/visit-safety-strip.mjs";
import { validateMedicationAuthorizationHandoff } from "../engine/medication-prior-auth.mjs";
import { canTakeBackPriorAuth, dismissPriorAuth, isPriorAuthDismissed, restorePriorAuth, startPriorAuth, startedPriorAuths, suggestedPriorAuths, takeBackPriorAuth } from "../engine/prior-auth-state.mjs";
import {
  PRIOR_AUTH_KINDS,
  PRIOR_AUTH_STAGES,
  SERVICE_NOTE_ID,
  addProviderQuestion,
  findActivePriorAuth,
  insuranceGap,
  priorAuthEntries,
  priorAuthKind,
  priorAuthName,
  priorAuthTotals,
  serviceSuggestion,
  serviceSuggestionCase,
  startPriorAuthForVisit,
} from "../engine/prior-auth-cases.mjs";
import {
  BENEFIT_ADMINISTRATORS,
  COVERAGE_EVIDENCE_STATUSES,
  COVERAGE_SOURCE_TYPES,
  EPA_CASE_STATUSES,
  EPA_SUBMISSION_METHODS,
  PAYER_CATALOG,
  isMedicationEpaCaseComplete,
  APPROVAL_REMINDER_DAYS,
  medicationApprovalExpiry,
  medicationApprovalReminders,
  medicationEpaCaseUrgency,
  medicationEpaSummary,
  providerQuestionSummary,
  updateMedicationEpaCase,
} from "../engine/medication-epa-workbench.mjs";
import {
  PRIMARY_NOTE_TEMPLATES,
  NOTE_MODULES,
  ENCOUNTER_CONTEXT_FIELDS,
  composeEncounterNote,
  contextReviewSummary,
  normalizeNotePlan,
} from "../engine/note-composer.mjs";
import {
  DEFAULT_ENCOUNTER_OWNER,
  normalizeEncounterOwner,
  ownerIdentityForStaff,
} from "../engine/staff-identity.mjs";

const QUEUE_KEY = "bhw_encounter_queue_v1";
const NOTES_KEY = "bhw_encounter_session_notes_v1";
const AUDIT_INPUTS_KEY = "bhw_provider_audit_inputs_v1";
const ALERTS_KEY = "bhw_encounter_alert_levels_v1";
const THEME_KEY = "bhw_provider_theme_v1";
const PENDING_PATIENT_KEY = "bhw_pending_encounter_patient_v1";
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? "").replace(/[&<>\"]/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
}[character]));
const ago = (hours) => hours < 1 ? `${Math.max(1, Math.round(hours * 60))}m` : `${Math.round(hours)}h`;
const mdmLabel = (rank) => ["not established", "straightforward", "low", "moderate", "high"][Number(rank) || 0] || "not established";

function storageGet(storage, key, fallback = null) {
  try {
    const value = storage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

function readJson(storage, key, fallback = {}) {
  try {
    return JSON.parse(storageGet(storage, key, "")) || fallback;
  } catch {
    return fallback;
  }
}

function storageSet(storage, key, value) {
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

const sessionClinical = readJson(sessionStorage, NOTES_KEY, {});
let rows = parseQueue(storageGet(localStorage, QUEUE_KEY, ""), sessionClinical);
let selected = rows[0]?.id || null;
let filter = "open";
const reports = new Map();
let cloudClient = null;
let cloudState = "connecting";
let cloudSaveTimer;
let activeTab = "clinical";
// "queue" shows the visits; "prior-auth" shows the prior authorization section.
let pageView = globalThis.location?.hash === "#prior-auth" ? "prior-auth" : "queue";
let paFilter = "open";
let paSelected = "";
// Sections a person opened or closed, by visit, so a redraw does not undo it.
const sectionChoices = new Map();
let shownDetailId = "";
let analyzingId = "";
let structuringId = "";
let approvalPendingId = "";
const processingErrors = new Map();
let patients = [];
const encounterCreation = { key: "", fingerprint: "" };
let registryReady = false;
const cloudBaselines = new Map();
const cloudSavedAt = new Map();
const cloudPendingIds = new Set();
const cloudSaveChains = new Map();
const noteEditingIds = new Set();
const noteAutosaveTimers = new Map();
// The note as it stood before the current edit, so the structured lists can follow it.
const noteBeforeEdit = new Map();

function signedInStaffIdentity() {
  try {
    const token = sessionStorage.getItem("crewos_token") || "";
    const [body, signature] = token.split(".");
    if (!body || !signature) return DEFAULT_ENCOUNTER_OWNER;
    const normalized = body.replace(/-/g, "+").replace(/_/g, "/");
    const padding = "=".repeat((4 - (normalized.length % 4)) % 4);
    return ownerIdentityForStaff(JSON.parse(atob(normalized + padding)));
  } catch {
    return DEFAULT_ENCOUNTER_OWNER;
  }
}

const currentOwnerIdentity = signedInStaffIdentity();
const documentationProvider = (() => {
  try {
    const [body] = (sessionStorage.getItem("crewos_token") || "").split(".");
    return canApproveDocumentation(JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/"))));
  } catch { return false; }
})();

const lineValues = (value) => String(value || "").split("\n").map((item) => item.trim()).filter(Boolean);

function cloudFingerprint(row = {}) {
  const fields = [
    "id", "encounterId", "bhwPatientId", "completedAt", "provider", "visitType", "sourceTranscript",
    "notePlan", "encounterSnapshot", "noteBuilderInput", "noteDraftMeta", "coverage", "medicationEpaCases",
    "payer", "note", "codes", "diagnoses", "medications", "orders", "referrals", "followUp",
    "patientInstructions", "pendingResults", "returnPrecautions", "status", "owner", "providerApproved",
    "charmDraftSaved", "auditTrail", "crewDocumentation", "tasks", "documents", "codingRecommendations", "clinicalAudit",
  ];
  return JSON.stringify(Object.fromEntries(fields.map((field) => [field, row[field]])));
}

function rememberCloudVersion(row = {}) {
  if (!row.id) return;
  cloudBaselines.set(row.id, cloudFingerprint(row));
  if (row.updatedAt) cloudSavedAt.set(row.id, row.updatedAt);
}

function setNoteSaveState(row, override = "") {
  const badge = $("noteSaveState");
  if (!badge || !row) return;
  const baselineMatches = cloudBaselines.get(row.id) === cloudFingerprint(row);
  let state = override;
  if (!state) {
    if (noteEditingIds.has(row.id)) state = "not-saved";
    else if (cloudPendingIds.has(row.id)) state = "saving";
    else if (cloudClient && baselineMatches) state = "cloud";
    else if (row.note || row.sourceTranscript) state = "device";
    else state = "not-saved";
  }
  const savedAt = cloudSavedAt.get(row.id) || row.updatedAt;
  const labels = {
    "not-saved": "Not saved",
    saving: "Saving…",
    device: "Saved on this device only",
    cloud: `Saved to BHW Cloud${savedAt ? ` at ${new Date(savedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}`,
  };
  badge.className = `badge ${state === "cloud" ? "complete" : "warning"}`;
  badge.textContent = labels[state] || labels["not-saved"];
}

function queueEncounterSave(row, crewDocumentationAction = "") {
  if (!cloudClient) return Promise.reject(new Error("The protected Google Cloud connection is not available."));
  const prior = cloudSaveChains.get(row.id) || Promise.resolve();
  const task = prior.catch(() => {}).then(async () => {
    const current = rows.find((candidate) => candidate.id === row.id);
    if (!current || (!crewDocumentationAction && cloudBaselines.get(current.id) === cloudFingerprint(current))) {
      if (current) {
        cloudPendingIds.delete(current.id);
        setNoteSaveState(current);
      }
      return current;
    }
    const snapshot = JSON.parse(JSON.stringify(current));
    cloudPendingIds.add(current.id);
    setNoteSaveState(current);
    try {
      const saved = await cloudClient.saveAndVerify(snapshot, crewDocumentationAction);
      const latest = rows.find((candidate) => candidate.id === current.id);
      const canonical = buildEncounterPacket(saved || snapshot);
      // The API normalizes structured fields. Adopt its verified shape only
      // when no newer local edit arrived while the save was in flight.
      if (latest && cloudFingerprint(latest) === cloudFingerprint(snapshot)) Object.assign(latest, canonical);
      if (latest && saved?.updatedAt) latest.updatedAt = saved.updatedAt;
      rememberCloudVersion(canonical);
      setCloudState("connected");
      return saved;
    } catch (error) {
      setCloudState("error");
      throw error;
    } finally {
      cloudPendingIds.delete(current.id);
      const latest = rows.find((candidate) => candidate.id === current.id);
      setNoteSaveState(latest);
    }
  });
  cloudSaveChains.set(row.id, task);
  void task.finally(() => {
    if (cloudSaveChains.get(row.id) === task) cloudSaveChains.delete(row.id);
  }).catch(() => {});
  return task;
}

async function flushDirtyEncounters() {
  if (!cloudClient) return;
  const dirty = rows.filter((row) => cloudBaselines.get(row.id) !== cloudFingerprint(row));
  await Promise.all(dirty.map((row) => queueEncounterSave(row)));
}

function persist({ cloud = true } = {}) {
  storageSet(localStorage, QUEUE_KEY, serializeQueue(rows));
  const clinical = Object.fromEntries(rows
    .filter((row) => row.note || row.sourceTranscript || Object.keys(row.noteBuilderInput || {}).length || row.codes.length || row.diagnoses.length || row.tasks.length || row.documents.length || row.codingRecommendations.length || row.clinicalAudit?.status !== "not_run")
    .map((row) => [row.id, {
      note: row.note,
      sourceTranscript: row.sourceTranscript,
      notePlan: row.notePlan,
      noteBuilderInput: row.noteBuilderInput,
      encounterSnapshot: row.encounterSnapshot,
      noteDraftMeta: row.noteDraftMeta,
      coverage: row.coverage,
      medicationEpaCases: row.medicationEpaCases,
      codes: row.codes,
      diagnoses: row.diagnoses,
      medications: row.medications,
      orders: row.orders,
      referrals: row.referrals,
      followUp: row.followUp,
      patientInstructions: row.patientInstructions,
      pendingResults: row.pendingResults,
      returnPrecautions: row.returnPrecautions,
      tasks: row.tasks,
      documents: row.documents,
      codingRecommendations: row.codingRecommendations,
      clinicalAudit: row.clinicalAudit,
    }]));
  storageSet(sessionStorage, NOTES_KEY, JSON.stringify(clinical));
  if (cloudClient && cloud) {
    clearTimeout(cloudSaveTimer);
    rows.filter((row) => cloudBaselines.get(row.id) !== cloudFingerprint(row)).forEach((row) => cloudPendingIds.add(row.id));
    setNoteSaveState(rows.find((row) => row.id === selected));
    cloudSaveTimer = setTimeout(async () => {
      try {
        await flushDirtyEncounters();
        setCloudState("connected");
      } catch (error) {
        setCloudState("error");
        showToast(error.message || "Google Cloud sync could not complete. Your browser copy remains available.");
      }
    }, 450);
  }
}

function setCloudState(state) {
  cloudState = state;
  const badge = $("cloudStatus");
  const privacy = $("queuePrivacy");
  if (!badge || !privacy) return;
  badge.className = `badge ${state === "connected" ? "complete" : "warning"}`;
  const labels = {
    connecting: "Connecting…",
    connected: "Google Cloud synced",
    browser: "Browser-only",
    error: "Cloud sync interrupted",
  };
  badge.textContent = labels[state] || labels.browser;
  privacy.textContent = state === "connected"
    ? "Protected Google Cloud queue enabled. Freed and CharmHealth remain the designated medical records."
    : "Temporary browser queue active. Note text and clinical codes remain session-only until Google Cloud reconnects.";
}

function showToast(message, duration = 6500) {
  showCrewToast($("toast"), message, duration);
}

async function copyText(text, successMessage) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMessage);
    return true;
  } catch {
    showToast("Clipboard access was blocked. Use Ctrl+C from the open field instead.");
    return false;
  }
}

function log(row, text) {
  row.auditTrail.push({ at: new Date().toISOString(), text });
  row.auditTrail = row.auditTrail.slice(-100);
}

function selectedModules(container = document) {
  return [...container.querySelectorAll("input[data-note-module]:checked")].map((input) => input.value);
}

function notePlanFromDetail(row) {
  if (!$('dPrimaryTemplate')) return normalizeNotePlan(row.notePlan);
  return normalizeNotePlan({
    primaryTemplate: $('dPrimaryTemplate').value,
    modules: selectedModules($('dModuleGrid')),
    awvType: $('dAwvType')?.value || "",
  });
}

function builderInputFromDetail(row) {
  const current = row.noteBuilderInput || {};
  const value = (id, fallback = "") => $(id) ? $(id).value : fallback;
  return {
    ...current,
    chiefConcern: value("nbChiefConcern", current.chiefConcern),
    hpi: value("nbHpi", current.hpi),
    relevantHistory: value("nbRelevantHistory", current.relevantHistory),
    ros: value("nbRos", current.ros),
    exam: value("nbExam", current.exam),
    problemList: value("nbProblemList", current.problemList),
    assessment: value("nbAssessment", current.assessment),
    plan: value("nbPlan", current.plan),
    orders: value("nbOrders", current.orders),
    referrals: value("nbReferrals", current.referrals),
    patientInstructions: value("nbPatientInstructions", current.patientInstructions),
    returnPrecautions: value("nbReturnPrecautions", current.returnPrecautions),
    followUp: value("nbFollowUp", current.followUp),
    timeMdm: value("nbTimeMdm", current.timeMdm),
    codingSummary: value("nbCodingSummary", current.codingSummary),
    transcriptReviewed: Boolean(current.transcriptReviewed),
    transitionalCare: {
      ...current.transitionalCare,
      inpatientFacilityAndDates: value("nbTcmFacilityDates", current.transitionalCare?.inpatientFacilityAndDates),
      interactiveContact: value("nbTcmContact", current.transitionalCare?.interactiveContact),
      dischargeInformationReview: value("nbTcmDischargeReview", current.transitionalCare?.dischargeInformationReview),
      medicationReconciliation: value("nbTcmMedicationReconciliation", current.transitionalCare?.medicationReconciliation),
      faceToFaceVisit: value("nbTcmFaceToFace", current.transitionalCare?.faceToFaceVisit),
      transitionServices: value("nbTcmTransitionServices", current.transitionalCare?.transitionServices),
      mdmAttestation: value("nbTcmMdm", current.transitionalCare?.mdmAttestation),
    },
    awv: {
      ...current.awv,
      historyUpdate: value("nbAwvHistory", current.awv?.historyUpdate),
      providers: value("nbAwvProviders", current.awv?.providers),
      measurements: value("nbAwvMeasurements", current.awv?.measurements),
      cognition: value("nbAwvCognition", current.awv?.cognition),
      functionSafety: value("nbAwvFunction", current.awv?.functionSafety),
      preventionSchedule: value("nbAwvPrevention", current.awv?.preventionSchedule),
      opioidSudReview: value("nbAwvSubstance", current.awv?.opioidSudReview),
      personalizedPlan: value("nbAwvPlan", current.awv?.personalizedPlan),
    },
    conditionManagement: {
      ...current.conditionManagement,
      status: value("nbConditionStatus", current.conditionManagement?.status),
      objective: value("nbConditionObjective", current.conditionManagement?.objective),
      problemsGoals: value("nbConditionGoals", current.conditionManagement?.problemsGoals),
      interventions: value("nbConditionInterventions", current.conditionManagement?.interventions),
      treatmentResponse: value("nbConditionTreatment", current.conditionManagement?.treatmentResponse),
      monitoringCoordination: value("nbConditionCoordination", current.conditionManagement?.monitoringCoordination),
    },
    preventiveCare: {
      ...current.preventiveCare,
      screenings: value("nbPreventiveScreenings", current.preventiveCare?.screenings),
      counselingPlan: value("nbPreventivePlan", current.preventiveCare?.counselingPlan),
    },
    controlledMedication: {
      ...current.controlledMedication,
      clinicalReview: value("nbControlledClinical", current.controlledMedication?.clinicalReview),
      pdmp: value("nbControlledPdmp", current.controlledMedication?.pdmp),
      agreementConsent: value("nbControlledAgreement", current.controlledMedication?.agreementConsent),
      sampleMonitoring: value("nbControlledSample", current.controlledMedication?.sampleMonitoring),
      safetyCounseling: value("nbControlledSafety", current.controlledMedication?.safetyCounseling),
      followUp: value("nbControlledFollowUp", current.controlledMedication?.followUp),
    },
    behavioralHealth: {
      ...current.behavioralHealth,
      mse: value("nbBehavioralMse", current.behavioralHealth?.mse),
      risk: value("nbBehavioralRisk", current.behavioralHealth?.risk),
      interventionsResponse: value("nbBehavioralInterventions", current.behavioralHealth?.interventionsResponse),
    },
    charmedMinds: {
      ...current.charmedMinds,
      functionalConcern: value("nbCharmedConcern", current.charmedMinds?.functionalConcern),
      screeningProfile: value("nbCharmedScreening", current.charmedMinds?.screeningProfile),
      goalsPlan: value("nbCharmedGoals", current.charmedMinds?.goalsPlan),
    },
  };
}

const medicationLines = (row) => structuredLines(row.medications.map((item) => item.sourceText || [item.name, item.doseFrequency].filter(Boolean).join(" — ")));

function showStructuredLists(row) {
  const lists = {
    dMedications: medicationLines(row),
    dOrders: structuredLines(row.orders),
    dReferrals: structuredLines(row.referrals),
    dFollowUp: structuredLines(row.followUp),
    dInstructions: structuredLines(row.patientInstructions),
    dPendingResults: structuredLines(row.pendingResults),
    dReturnPrecautions: structuredLines(row.returnPrecautions),
  };
  Object.entries(lists).forEach(([id, value]) => { if ($(id) && $(id).value !== value) $(id).value = value; });
}

function sync(row, { invalidateApproval = true } = {}) {
  const nextNote = $("dNote").value;
  const nextSourceTranscript = $("dTranscript") ? $("dTranscript").value : row.sourceTranscript;
  const nextNotePlan = notePlanFromDetail(row);
  const nextBuilderInput = builderInputFromDetail(row);
  if (!row.providerApproved || row.sourceTranscript !== nextSourceTranscript) nextBuilderInput.transcriptReviewed = false;
  const nextOwner = normalizeEncounterOwner($("dOwner").value, currentOwnerIdentity);
  const nextCodes = $("dCodes").value.split(/[\s,]+/).map((value) => value.trim().toUpperCase()).filter(Boolean);
  const nextDiagnoses = $("dDiagnoses").value.split(/[\s,]+/).map((value) => value.trim().toUpperCase()).filter(Boolean);
  const clinicalChanged = row.note !== nextNote
    || row.sourceTranscript !== nextSourceTranscript
    || JSON.stringify(normalizeNotePlan(row.notePlan)) !== JSON.stringify(nextNotePlan)
    || JSON.stringify(row.noteBuilderInput || {}) !== JSON.stringify(nextBuilderInput)
    || row.codes.join("|") !== nextCodes.join("|")
    || row.diagnoses.join("|") !== nextDiagnoses.join("|");
  const previousNote = noteBeforeEdit.has(row.id) ? noteBeforeEdit.get(row.id) : row.note;
  const noteChanged = previousNote !== nextNote;
  noteBeforeEdit.delete(row.id);
  row.note = nextNote;
  row.sourceTranscript = nextSourceTranscript;
  row.notePlan = nextNotePlan;
  row.noteBuilderInput = nextBuilderInput;
  row.owner = nextOwner;
  row.codes = Array.from(new Set(nextCodes));
  row.diagnoses = Array.from(new Set(nextDiagnoses));
  const listedInput = {
    medications: lineValues($("dMedications")?.value).map((value, index) => normalizeMedication(value, index)),
    orders: lineValues($("dOrders")?.value),
    referrals: lineValues($("dReferrals")?.value),
    followUp: lineValues($("dFollowUp")?.value),
    patientInstructions: lineValues($("dInstructions")?.value),
    pendingResults: lineValues($("dPendingResults")?.value),
    returnPrecautions: lineValues($("dReturnPrecautions")?.value),
  };
  const structuredInput = noteChanged ? structuredEncounterAfterNoteEdit(listedInput, previousNote, nextNote) : listedInput;
  Object.assign(row, normalizeStructuredEncounter(structuredInput, row.note));
  // Autosave does not redraw the page, so the lists on screen are updated here.
  if (noteChanged) showStructuredLists(row);
  refreshEncounterIntelligence(row);
  if (clinicalChanged && invalidateApproval && row.providerApproved) {
    row.providerApproved = false;
    row.charmDraftSaved = false;
    row.noteBuilderInput.transcriptReviewed = false;
    row.status = WORKFLOW_STATUS.DRAFT_RECEIVED;
    log(row, "Clinical content changed; prior provider approval was removed");
  }
  return clinicalChanged;
}

// Overdue PA follow-ups plus approvals that expired or expire within a week.
function paAttention(row, reminders) {
  const renewals = (reminders.get(row.id) || []).filter((item) => ["critical", "overdue"].includes(item.level));
  return medicationEpaSummary(startedPriorAuths(row.medicationEpaCases)).overdue + renewals.length;
}

function filteredRows(reminders = medicationApprovalReminders(rows)) {
  return rows.filter((row) => {
    const renewals = reminders.get(row.id) || [];
    const urgency = urgencyFor(row);
    if (filter === "all") return true;
    if (filter === "urgent") return ["critical", "overdue"].includes(urgency.level) || paAttention(row, reminders) > 0;
    if (filter === "provider") return isProviderReviewStatus(row.status);
    // The visit is usually closed long before its approval runs out.
    return row.status !== WORKFLOW_STATUS.CLOSED || renewals.length > 0;
  }).sort((left, right) => paAttention(right, reminders) - paAttention(left, reminders) || urgencyFor(right).hours - urgencyFor(left).hours);
}

function renderKpis() {
  const summary = summarizeQueue(rows);
  const data = [
    [summary.total, "Queue encounters", ""],
    [summary.ready, "Provider review", ""],
    [summary.clarification, "Need clarification", ""],
    [summary.dueSoon, "Due within 4h", summary.dueSoon ? "alert" : ""],
    [summary.overdue, "Over 24h", summary.overdue ? "alert" : ""],
    [summary.charmSaved, "Charm drafts saved", ""],
  ];
  $("kpis").innerHTML = data.map(([value, label, className]) => `<div class="kpi ${className}"><div class="v">${value}</div><div class="l">${label}</div></div>`).join("");
}

function renderQueue() {
  const reminders = medicationApprovalReminders(rows);
  const list = filteredRows(reminders);
  $("queue").innerHTML = list.length ? list.map((row) => {
    const urgency = urgencyFor(row);
    const medicationPa = medicationEpaSummary(startedPriorAuths(row.medicationEpaCases));
    const renewals = reminders.get(row.id) || [];
    const renewalBadge = renewals.length ? `<span class="badge ${esc(renewals[0].level)}">${esc(renewals[0].medicationName)}: ${esc(renewals[0].label)}${renewals.length > 1 ? ` · ${renewals.length - 1} more` : ""}</span>` : "";
    return `<div class="enc ${row.id === selected ? "on" : ""}" data-id="${esc(row.id)}"><div><div class="enc-title">${esc(row.id)} · ${esc(row.provider)}</div><div class="enc-meta">${row.bhwPatientId ? `${esc(row.bhwPatientId)} · ` : ""}${esc(row.visitType)} · ${esc(row.payer)} · ${ago(urgency.hours)} since visit</div><div class="status">${esc(STATUS_LABELS[row.status])} · Owner: ${esc(row.owner)}${row.note ? '<span class="session-flag">note loaded</span>' : ""}</div></div><div class="queue-badges"><span class="badge ${urgency.level}">${esc(urgency.label)}</span>${medicationPa.total ? `<span class="badge ${medicationPa.overdue ? "overdue" : medicationPa.open ? "ontrack" : "complete"}">PA ${medicationPa.complete}/${medicationPa.total}${medicationPa.overdue ? ` · ${medicationPa.overdue} overdue` : ""}</span>` : ""}${renewalBadge}</div></div>`;
  }).join("") : `<div class="empty"><b>No encounters in this view.</b><br>Add the first real encounter using its encounter ID—not the patient name.<br><button class="btn primary" id="emptyAdd">+ Add encounter</button></div>`;
  document.querySelectorAll(".enc").forEach((element) => {
    element.onclick = () => {
      if (structuringId || analyzingId) { showToast("Wait for this encounter's processing to finish before switching visits."); return; }
      selected = element.dataset.id;
      render();
    };
  });
  if ($("emptyAdd")) $("emptyAdd").onclick = openEncounterModal;
}

function statusOptions(current) {
  return Object.values(WORKFLOW_STATUS).map((status) => `<option value="${status}" ${status === current ? "selected" : ""}>${esc(STATUS_LABELS[status])}</option>`).join("");
}

function templateOptions(current) {
  return Object.entries(PRIMARY_NOTE_TEMPLATES).map(([id, item]) => `<option value="${esc(id)}" ${id === current ? "selected" : ""}>${esc(item.label)}</option>`).join("");
}

function moduleOptions(selected = []) {
  const chosen = new Set(selected);
  return Object.entries(NOTE_MODULES).map(([id, item]) => `<label class="module-option"><input type="checkbox" data-note-module value="${esc(id)}" ${chosen.has(id) ? "checked" : ""}><span>${esc(item.label)}</span></label>`).join("");
}

function renderEncounterContext(row) {
  const summary = contextReviewSummary(row.encounterSnapshot);
  if (!summary.total) return '<div class="notice"><b>Encounter context has not been imported yet.</b> The Patient Registry link is active; the next data-connection step will populate the pre-visit questionnaire, HRA, medications, allergies, problem list, and other master-list fields here.</div>';
  return `<div class="notice"><b>${summary.total} imported context item${summary.total === 1 ? "" : "s"}.</b> ${summary.reviewed} reviewed for note use · ${summary.needsReview} still require reconciliation. Imported data never enters the note silently.</div>${summary.fields.map(({ field, items }) => `<div class="context-field"><b>${esc(ENCOUNTER_CONTEXT_FIELDS[field])}</b>${items.map((item) => `<div class="context-item">${esc(item.value)}<span class="context-meta">${esc(item.source)}${item.updatedAt ? ` · updated ${esc(item.updatedAt)}` : ""}${item.patientReported ? " · patient reported" : ""} · ${esc(item.reviewedForNote ? "reviewed for note" : item.reconciliationStatus.replaceAll("_", " "))}</span></div>`).join("")}</div>`).join("")}`;
}

function noteField(id, label, value = "", rows = 3) {
  return `<div class="field"><label>${esc(label)}</label><textarea id="${esc(id)}" rows="${rows}">${esc(value || "")}</textarea></div>`;
}

function renderModuleBuilderFields(input = {}) {
  return `<details open style="margin-top:10px"><summary>Core clinical details</summary><div class="formgrid" style="margin-top:10px">${noteField("nbHpi", "History of present illness", input.hpi, 6)}${noteField("nbRelevantHistory", "Relevant history", input.relevantHistory)}${noteField("nbRos", "Relevant ROS", input.ros)}${noteField("nbExam", "Objective / examination", input.exam)}${noteField("nbOrders", "Orders", input.orders)}${noteField("nbReferrals", "Referrals / care coordination", input.referrals)}${noteField("nbPatientInstructions", "Patient instructions", input.patientInstructions)}${noteField("nbReturnPrecautions", "Return precautions", input.returnPrecautions)}${noteField("nbTimeMdm", "Time / MDM attestation", input.timeMdm)}</div></details>
  <details style="margin-top:10px"><summary>Transitional Care Management</summary><div class="formgrid" style="margin-top:10px">${noteField("nbTcmFacilityDates", "Inpatient facility and admission/discharge dates", input.transitionalCare?.inpatientFacilityAndDates)}${noteField("nbTcmContact", "Interactive contact within 2 business days", input.transitionalCare?.interactiveContact)}${noteField("nbTcmDischargeReview", "Discharge information reviewed", input.transitionalCare?.dischargeInformationReview)}${noteField("nbTcmMedicationReconciliation", "Medication reconciliation and management", input.transitionalCare?.medicationReconciliation)}${noteField("nbTcmFaceToFace", "Face-to-face visit timing", input.transitionalCare?.faceToFaceVisit)}${noteField("nbTcmTransitionServices", "Transition needs and non-face-to-face services", input.transitionalCare?.transitionServices)}${noteField("nbTcmMdm", "Provider-confirmed MDM attestation", input.transitionalCare?.mdmAttestation)}</div><div class="privacy">The system organizes documented facts only. It does not select 99495, 99496, or an MDM level.</div></details>
  <details style="margin-top:10px"><summary>Annual Wellness Visit cascade</summary><div class="formgrid" style="margin-top:10px">${noteField("nbAwvHistory", "Medical and family history update", input.awv?.historyUpdate)}${noteField("nbAwvProviders", "Providers and suppliers", input.awv?.providers)}${noteField("nbAwvMeasurements", "Measurements", input.awv?.measurements)}${noteField("nbAwvCognition", "Cognitive assessment", input.awv?.cognition)}${noteField("nbAwvFunction", "Function and safety", input.awv?.functionSafety)}${noteField("nbAwvPrevention", "Screening/prevention schedule", input.awv?.preventionSchedule)}${noteField("nbAwvSubstance", "Opioid and substance-use review", input.awv?.opioidSudReview)}${noteField("nbAwvPlan", "Personalized prevention plan", input.awv?.personalizedPlan)}</div></details>
  <details style="margin-top:10px"><summary>Condition Management and Preventive Care</summary><div class="formgrid" style="margin-top:10px">${noteField("nbConditionStatus", "Condition status / interval change", input.conditionManagement?.status)}${noteField("nbConditionObjective", "Objective monitoring", input.conditionManagement?.objective)}${noteField("nbConditionGoals", "Problems, goals, and expected outcomes", input.conditionManagement?.problemsGoals)}${noteField("nbConditionInterventions", "Planned interventions and medical management", input.conditionManagement?.interventions)}${noteField("nbConditionTreatment", "Treatment and response", input.conditionManagement?.treatmentResponse)}${noteField("nbConditionCoordination", "Monitoring and care coordination", input.conditionManagement?.monitoringCoordination)}${noteField("nbPreventiveScreenings", "Preventive screenings", input.preventiveCare?.screenings)}${noteField("nbPreventivePlan", "Preventive counseling and plan", input.preventiveCare?.counselingPlan)}</div></details>
  <details style="margin-top:10px"><summary>Controlled Medication Monitoring</summary><div class="formgrid" style="margin-top:10px">${noteField("nbControlledClinical", "Indication, adherence, effect, adverse effects", input.controlledMedication?.clinicalReview)}${noteField("nbControlledPdmp", "PDMP review", input.controlledMedication?.pdmp)}${noteField("nbControlledAgreement", "Agreement / consent", input.controlledMedication?.agreementConsent)}${noteField("nbControlledSample", "Sample obtained / monitoring", input.controlledMedication?.sampleMonitoring)}${noteField("nbControlledSafety", "Safety counseling", input.controlledMedication?.safetyCounseling)}${noteField("nbControlledFollowUp", "Controlled-medication follow-up", input.controlledMedication?.followUp)}</div></details>
  <details style="margin-top:10px"><summary>Behavioral Health</summary><div class="formgrid" style="margin-top:10px">${noteField("nbBehavioralMse", "Mental status examination", input.behavioralHealth?.mse)}${noteField("nbBehavioralRisk", "Safety / risk assessment", input.behavioralHealth?.risk)}${noteField("nbBehavioralInterventions", "Interventions, response, and progress", input.behavioralHealth?.interventionsResponse)}</div></details>
  <details style="margin-top:10px"><summary>CharmEd Minds</summary><div class="formgrid" style="margin-top:10px">${noteField("nbCharmedConcern", "Functional concern and context", input.charmedMinds?.functionalConcern)}${noteField("nbCharmedScreening", "Standardized screening and cognitive profile", input.charmedMinds?.screeningProfile)}${noteField("nbCharmedGoals", "Goals, transfer, and support plan", input.charmedMinds?.goalsPlan)}</div></details>`;
}

function hasNote(row) {
  return Boolean(String(row.note || "").trim());
}

// A newly generated draft starts from the defaults again, so its warnings are seen.
function sectionKey(row, name) {
  return `${row.id}:${name}:${row.noteDraftMeta?.extractedAt || ""}`;
}

function sectionOpen(row, name, openByDefault) {
  return sectionChoices.get(sectionKey(row, name)) ?? openByDefault;
}

// Used when an action needs a section that may be closed.
function openSection(row, name) {
  sectionChoices.set(sectionKey(row, name), true);
  const section = document.querySelector(`#detail [data-section="${name}"]`);
  if (section) section.open = true;
}

function renderSafetyStrip(row) {
  const renewals = (medicationApprovalReminders(rows).get(row.id) || []).length;
  const strip = visitSafetyStrip(row, { auditRunning: analyzingId === row.id, renewals });
  return `<div class="safety-strip" role="group" aria-label="What still needs attention on this visit">${strip.items.map((item) => `<span class="badge ${item.level}">${esc(item.label)}</span>`).join("")}${strip.message ? `<span class="safety-message">${esc(strip.message)}</span>` : ""}</div>`;
}

function renderNoteBuilder(row) {
  const notePlan = normalizeNotePlan(row.notePlan);
  const input = row.noteBuilderInput || {};
  const missing = (row.noteDraftMeta?.missing || []).filter((item) => item !== "Provider review of transcription");
  const warnings = row.noteDraftMeta?.warnings || [];
  const sourceEvidence = row.noteDraftMeta?.sourceEvidence || [];
  const warningsResolved = Boolean(row.noteDraftMeta?.warningsResolved);
  const structuring = structuringId === row.id || analyzingId === row.id;
  // Closed once a note exists, unless warnings inside it still need the provider.
  const openByDefault = !hasNote(row) || structuring || (warnings.length > 0 && !warningsResolved);
  return `<details class="detail-section" data-section="builder" ${sectionOpen(row, "builder", openByDefault) ? "open" : ""}><summary><b>Encounter Note Builder</b> — one primary template plus applicable modules${missing.length ? ` · ${missing.length} required element${missing.length === 1 ? "" : "s"} missing` : ""}</summary>
    <div class="formgrid" style="margin-top:12px"><div class="field"><label>Primary note template</label><select id="dPrimaryTemplate">${templateOptions(notePlan.primaryTemplate)}</select></div><div class="field"><label>AWV type, when applicable</label><select id="dAwvType"><option value="">Not applicable / select</option><option value="initial" ${notePlan.awvType === "initial" ? "selected" : ""}>Initial AWV</option><option value="subsequent" ${notePlan.awvType === "subsequent" ? "selected" : ""}>Subsequent AWV</option></select></div><div class="field"><label>Chief concern / reason</label><input id="nbChiefConcern" value="${esc(input.chiefConcern || "")}" placeholder="Patient-stated reason for visit"></div></div>
    <div class="field"><label>Additional modules</label><div class="module-grid" id="dModuleGrid">${moduleOptions(notePlan.modules)}</div><div class="privacy">Condition Management covers clinical condition follow-up. Medication content appears only when addressed. CCM is excluded.</div></div>
    <div class="formgrid" style="margin-top:12px"><div class="field"><label>Problem list / status</label><textarea id="nbProblemList" rows="6">${esc(input.problemList || "")}</textarea></div><div class="field"><label>Assessment (one line per condition, most complex first)</label><textarea id="nbAssessment" rows="6">${esc(input.assessment || "")}</textarea></div><div class="field"><label>Plan (by condition)</label><textarea id="nbPlan" rows="8">${esc(input.plan || "")}</textarea></div><div class="field"><label>Follow-up</label><textarea id="nbFollowUp" rows="4">${esc(input.followUp || "")}</textarea></div><div class="field"><label>CPT codes, rationale, and ICD-10 pairings</label><textarea id="nbCodingSummary" rows="6">${esc(input.codingSummary || "")}</textarea></div></div>
    ${renderModuleBuilderFields(input)}
    ${warnings.length ? `<div class="notice"><b>${warnings.length} source conflict or missing-information warning${warnings.length === 1 ? "" : "s"} require provider review.</b><ul>${warnings.map((warning) => `<li>${esc(warning)}</li>`).join("")}</ul><label class="module-option"><input type="checkbox" id="nbWarningsResolved" ${warningsResolved ? "checked" : ""}><span>I reviewed these warnings and corrected or addressed them in the note.</span></label></div>` : ""}
    ${sourceEvidence.length ? `<details style="margin-top:10px"><summary>Source evidence used by the organizer</summary><ul>${sourceEvidence.map((item) => `<li>${esc(item)}</li>`).join("")}</ul></details>` : ""}
    ${missing.length ? `<div class="notice"><b>${missing.length} required element${missing.length === 1 ? "" : "s"} still need documentation.</b><br>${missing.map(esc).join(" · ")}</div>` : ""}
    <div class="notice"><b>Process the Freed note in one action.</b> Generate the structured draft and run the documentation, coding, and clinical audit together. Review Required Changes and Coding clarification &amp; opportunities afterward. A generated draft alone is not an audited note.</div>
    <div class="actions"><button class="btn primary" id="generateNote" ${structuring ? "disabled" : ""}>${analyzingId === row.id ? "Draft created — running full audit…" : structuring ? "Organizing source into note…" : "Generate draft + audit"}</button><button class="btn" id="rebuildNote" ${structuring ? "disabled" : ""}>Rebuild from entered fields</button></div>
  </details><details style="margin-top:12px"><summary><b>Imported patient and pre-visit context</b></summary><div style="margin-top:12px">${renderEncounterContext(row)}</div></details>`;
}

function reviewCorrectionState(row) {
  const audit = approvedAuditAddenda(row.clinicalAudit).map((item) => ({ ...item, kind: "audit" }));
  const coding = approvedCodingAddenda(row.codingRecommendations).map((item) => ({ ...item, kind: "coding" }));
  const pendingAudit = clinicalAuditSummary(row.clinicalAudit).pending;
  const pendingCoding = [].concat(row.codingRecommendations || []).filter(requiresProviderCodingResolution).reduce((count, recommendation) => count
    + [].concat(recommendation.clarifications || []).filter((question) => question.decision === "pending").length, 0);
  return { audit, coding, corrections: [...audit, ...coding], pendingAudit, pendingCoding };
}

function renderCorrectionBundle(row) {
  const state = reviewCorrectionState(row);
  if (!state.corrections.length) return "";
  const pending = state.pendingAudit + state.pendingCoding;
  return `<div class="notice"><b>One-cycle correction bundle: ${state.corrections.length} provider-confirmed fact${state.corrections.length === 1 ? "" : "s"} ready.</b> ${pending ? `Finish the remaining ${pending} provider decision${pending === 1 ? "" : "s"}; then` : ""} append all confirmed facts once and rerun documentation, coding, and the clinical audit once. Unrelated resolved decisions will remain resolved when the same finding returns unchanged.</div><div class="actions"><button class="btn primary" id="applyConfirmedCorrections" ${pending ? "disabled" : ""}>Apply all confirmed corrections + rerun once</button></div>`;
}

function renderDetail() {
  const row = rows.find((candidate) => candidate.id === selected);
  if (!row) {
    $("detail").innerHTML = '<div class="empty">Select an encounter or add the first encounter.</div>';
    return;
  }
  const urgency = urgencyFor(row);
  const report = reports.get(row.id);
  const auditSummary = clinicalAuditSummary(row.clinicalAudit);
  const pendingCoding = row.codingRecommendations.filter((item) => item.status === "pending").length;
  const openTasks = row.tasks.filter((task) => task.status !== "complete").length;
  const railPlace = { id: shownDetailId, top: $("detailRail")?.scrollTop || 0 };
  shownDetailId = row.id;
  $("detail").innerHTML = `
    <div class="card-head"><div><h3>${esc(row.id)} · Encounter packet</h3><div class="enc-meta">${row.bhwPatientId ? `${esc(row.bhwPatientId)} · ` : ""}${esc(row.provider)} · ${esc(row.payer)} · completed ${ago(urgency.hours)} ago</div></div><span class="badge ${urgency.level}">${esc(urgency.label)}</span></div>
    <div class="detail-body"><div class="notice"><b>Operational pilot:</b> ${cloudState === "connected" ? "this packet is encrypted and synchronized through the protected BHW Google Cloud project." : "this packet is temporarily using browser storage until Google Cloud connects."} Freed and CharmHealth remain the designated medical records.</div>
    <div class="detail-split"><div class="detail-main">
    <details class="detail-section detail-drawer" data-section="status" ${sectionOpen(row, "status", !hasNote(row)) ? "open" : ""}><summary><b>Status, owner and approved codes</b> — ${esc(STATUS_LABELS[row.status])}${row.codes.length ? ` · ${esc(row.codes.join(", "))}` : ""}</summary>
    <div class="formgrid"><div class="field"><label>Status</label><select id="dStatus">${statusOptions(row.status)}</select></div><div class="field"><label>Owner — full name, credentials/title</label><input id="dOwner" value="${esc(normalizeEncounterOwner(row.owner, currentOwnerIdentity))}" placeholder="First Last, credentials — title"></div><div class="field"><label>Approved CPT/HCPCS — after note audit</label><input id="dCodes" value="${esc(row.codes.join(", "))}" placeholder="Review and apply the post-note recommendations"></div></div>
    <div class="field"><label>Approved ICD-10-CM diagnoses — after note audit</label><input id="dDiagnoses" value="${esc(row.diagnoses.join(", "))}" placeholder="Review and apply the post-note recommendations"></div></details>
    <div style="margin-top:12px">${renderNoteBuilder(row)}</div>
    <details class="detail-section" data-section="source" style="margin-top:12px" ${sectionOpen(row, "source", !hasNote(row)) ? "open" : ""}><summary><b>Source transcription or imported clinical draft</b>${row.sourceTranscript ? " — ready" : ""}</summary><div class="field" style="margin-top:8px"><textarea id="dTranscript" rows="7" aria-label="Source transcription or imported clinical draft">${esc(row.sourceTranscript || "")}</textarea><div class="privacy">Source material remains separate from the structured note. Provider review is required before generation.</div></div></details>
    <div class="field" style="margin-top:12px"><label>Structured clinical note — editable provider draft</label><textarea id="dNote" rows="18">${esc(row.note)}</textarea><div class="actions" style="margin-top:7px"><span id="noteSaveState" class="badge warning">Not saved</span><span class="privacy" style="margin:0">Autosaves after you pause. Cloud saves are read back and verified.</span></div></div>
    <details class="audit-raw"><summary>Structured encounter packet — auto-extracted, reviewable</summary><div class="formgrid" style="margin-top:12px"><div class="field"><label>Medications — one per line</label><textarea id="dMedications" rows="5">${esc(medicationLines(row))}</textarea></div><div class="field"><label>Orders — one per line</label><textarea id="dOrders" rows="5">${esc(structuredLines(row.orders))}</textarea></div><div class="field"><label>Referrals — one per line</label><textarea id="dReferrals" rows="5">${esc(structuredLines(row.referrals))}</textarea></div><div class="field"><label>Follow-up</label><textarea id="dFollowUp" rows="5">${esc(structuredLines(row.followUp))}</textarea></div><div class="field"><label>Patient instructions</label><textarea id="dInstructions" rows="5">${esc(structuredLines(row.patientInstructions))}</textarea></div><div class="field"><label>Pending results</label><textarea id="dPendingResults" rows="5">${esc(structuredLines(row.pendingResults))}</textarea></div><div class="field"><label>Return precautions</label><textarea id="dReturnPrecautions" rows="5">${esc(structuredLines(row.returnPrecautions))}</textarea></div></div></details>
    <div class="actions"><button class="btn" id="pasteFreed">Paste source transcript / draft</button><button class="btn primary" id="analyze" ${analyzingId === row.id ? "disabled" : ""}>${analyzingId === row.id ? "Running full clinical audit…" : "Run documentation + coding + clinical audit"}</button><button class="btn" id="savePacket">Update packet</button><button class="btn danger" id="deleteEncounter">Remove encounter</button></div>
    </div><div class="detail-rail" id="detailRail">
    ${renderSafetyStrip(row)}
    ${renderCorrectionBundle(row)}
    <div class="tabs"><button class="tab ${activeTab === "clinical" ? "on" : ""}" data-tab="clinical">Required Changes${auditSummary.pending ? ` (${auditSummary.pending})` : ""}</button><button class="tab ${activeTab === "audit" ? "on" : ""}" data-tab="audit">Documentation</button><button class="tab ${activeTab === "coding" ? "on" : ""}" data-tab="coding">Coding clarification & opportunities${pendingCoding ? ` (${pendingCoding})` : ""}</button><button class="tab ${activeTab === "actions" ? "on" : ""}" data-tab="actions">Tasks, AVS & drafts${openTasks ? ` (${openTasks})` : ""}</button><button class="tab ${activeTab === "charm" ? "on" : ""}" data-tab="charm">Charm entry</button><button class="tab ${activeTab === "history" ? "on" : ""}" data-tab="history">Audit trail</button></div>
    <div class="panel ${activeTab === "clinical" ? "on" : ""}" id="p-clinical">${renderClinicalAudit(row)}</div>
    <div class="panel ${activeTab === "audit" ? "on" : ""}" id="p-audit">${renderReport(report)}</div>
    <div class="panel ${activeTab === "coding" ? "on" : ""}" id="p-coding">${renderCoding(row)}</div>
    <div class="panel ${activeTab === "actions" ? "on" : ""}" id="p-actions">${renderOutputs(row)}</div>
    <div class="panel ${activeTab === "charm" ? "on" : ""}" id="p-charm">${renderCharm(row)}</div>
    <div class="panel ${activeTab === "history" ? "on" : ""}" id="p-history">${renderHistory(row)}</div></div></div></div>`;
  wireDetail(row);
  document.querySelectorAll("#detail .detail-section > summary").forEach((summary) => {
    const section = summary.parentElement;
    summary.addEventListener("click", () => sectionChoices.set(sectionKey(row, section.dataset.section), !section.open));
  });
  // The right column scrolls by itself, so a redraw keeps the person's place in it.
  if (railPlace.id === row.id && $("detailRail")) $("detailRail").scrollTop = railPlace.top;
  if (!documentationProvider) {
    document.querySelectorAll("#providerApproved, #nbWarningsResolved, .audit-decision, .coding-decision, #applyConfirmedCorrections, .audit-response, .audit-addendum, .coding-response, .coding-addendum").forEach((control) => { control.disabled = true; });
    const notice = document.createElement("div");
    notice.className = "notice";
    notice.textContent = "Documentation staff: prepare the draft, run processing, and send findings to Dr. Murray. Provider decisions, warning resolution, and final clinical approval require her provider account.";
    $("detail").prepend(notice);
  }
  if (structuringId || analyzingId || approvalPendingId) document.querySelectorAll("#detail input, #detail textarea, #detail select, #detail button").forEach((control) => { control.disabled = true; });
  setNoteSaveState(row);
}

function renderClinicalAudit(row) {
  if (processingErrors.has(row.id)) return `<div class="notice" role="alert"><b>Processing did not complete.</b> ${esc(processingErrors.get(row.id))}<br>The saved draft remains available. Run the audit again before provider approval.</div>`;
  const audit = row.clinicalAudit || {};
  const summary = clinicalAuditSummary(audit);
  const controlledLabels = {
    diagnosisLinkage: "Diagnosis / indication linkage",
    doseFrequency: "Dose and frequency",
    pdmp: "Applicable PDMP review",
    agreementConsent: "Applicable agreement / consent",
    monitoring: "Applicable monitoring",
    safetyCounseling: "Safety counseling",
    followUp: "Follow-up",
  };
  const controlled = controlledMedicationReviews(row);
  const controlledHtml = controlled.length ? `<h4>Controlled-medication review</h4>${controlled.map((review) => `<div class="document-card"><b>${esc(review.medication)}</b><p class="privacy">Detected from: ${esc(review.sourceText)}</p>${Object.entries(review.checks).map(([key, check]) => {
    const finding = controlledClinicalFinding(audit, review, key, controlled.length);
    const status = check.status === "documented" ? "documented" : finding?.decision && finding.decision !== "pending" ? finding.decision.replaceAll("_", " ") : "needs decision";
    return `<div class="check ${check.status === "documented" || (finding?.decision && finding.decision !== "pending") ? "present" : "missing"}"><div class="mark">${check.status === "documented" || (finding?.decision && finding.decision !== "pending") ? "✓" : "!"}</div><div><b>${esc(controlledLabels[key] || key)}</b><small>${esc(status)}${check.evidence ? ` · ${esc(check.evidence)}` : ""}</small></div></div>`;
  }).join("")}</div>`).join("")}` : "";
  if (audit.status === "not_run" || !audit.rawReport) {
    return `${processingErrors.has(row.id) ? `<div class="notice" role="alert"><b>Processing did not complete.</b> ${esc(processingErrors.get(row.id))}</div>` : ""}<div class="notice"><b>${analyzingId === row.id ? "Clinical audit is running now." : "Required Changes has not been generated yet — this is not a clean audit."}</b> Use <b>Generate draft + audit</b> for source material, or <b>Run documentation + coding + clinical audit</b> for an existing structured note. Results appear here only after the audit completes.</div>${controlledHtml}`;
  }
  const risk = audit.recommendedRisk ? audit.recommendedRisk.toUpperCase() : "NOT STATED";
  const suggestedCpt = audit.suggestedCodesAfterChanges?.cpt || [];
  const suggestedDx = audit.suggestedCodesAfterChanges?.icd10 || [];
  const codingAsDocumented = audit.codingAsDocumented || {};
  const corrections = approvedAuditAddenda(audit);
  return `<div class="notice"><b>${esc(audit.verdict || "Clinical audit completed")}</b> · Recommended risk ${esc(risk)} — provider confirmation required${audit.estimatedFixMinutes !== null ? ` · Estimated fix ${esc(audit.estimatedFixMinutes)} min` : ""}.<br>${summary.blocking ? `<b>${summary.blocking} Critical/High finding${summary.blocking === 1 ? "" : "s"} block Charm approval until resolved.</b>` : summary.pending ? `${summary.pending} finding${summary.pending === 1 ? "" : "s"} still need a decision.` : "All findings have a provider decision."}</div>
    ${controlledHtml}
    <div class="review-note"><b>Coding specificity as documented:</b> CPT/HCPCS ${esc((codingAsDocumented.cpt || []).join(", ") || "none stated")} · ICD-10-CM ${esc((codingAsDocumented.icd10 || []).join(", ") || "none stated")}<br><b>HCC relevance:</b> ${esc(codingAsDocumented.hccRelevance || "none stated; validation required")}<br><b>Z-code opportunities:</b> ${esc((codingAsDocumented.zCodes || []).join(", ") || codingAsDocumented.zCodeEvidence || "none stated")}</div>
    <div class="review-note"><b>Audit-suggested codes after changes — review only:</b> CPT/HCPCS ${esc(suggestedCpt.join(", ") || "none stated")} · ICD-10-CM ${esc(suggestedDx.join(", ") || "none stated")}. These are never applied automatically.</div>
    ${audit.findings?.length ? audit.findings.map((finding) => `<div class="audit-finding severity-${esc(finding.severity)}" data-audit-id="${esc(finding.id)}"><div class="output-head"><div><span class="code-chip">${esc(finding.severity.toUpperCase())}</span> <b>${esc(finding.issue)}</b></div><span class="badge ${finding.decision === "pending" ? "warning" : "complete"}">${esc(finding.decision.replaceAll("_", " "))}</span></div><div class="review-note"><b>Location:</b> ${esc(finding.location || "See audit finding")}</div><div class="review-note"><b>Suggested correction:</b> ${esc(finding.suggestedFix || finding.issue)}</div><div class="source"><b>Supporting source:</b> ${esc(finding.supportingSource || "Current primary-source verification required")}</div><div class="field"><label>Your context / reason</label><input class="audit-response" value="${esc(finding.providerResponse || "")}" placeholder="Optional provider context"></div><div class="field"><label>Exact correction to add only if it actually occurred</label><textarea class="audit-addendum" rows="3" placeholder="Enter only facts you can personally confirm occurred during this visit.">${esc(finding.approvedAddendum || "")}</textarea></div><div class="actions"><button class="btn audit-decision" data-decision="occurred">Occurred — draft correction</button><button class="btn audit-decision" data-decision="already_documented">Already documented</button><button class="btn audit-decision" data-decision="not_done">Not done — create task</button><button class="btn audit-decision" data-decision="dismissed">Dismiss</button></div></div>`).join("") : '<p class="privacy">No actionable findings were identified.</p>'}
    ${audit.guidelineChecks?.length ? `<h4>Relevant condition-guideline checks</h4>${audit.guidelineChecks.map((item) => `<div class="review-note"><b>${esc(item.topic || "Guideline check")}</b>${esc(item.note || "")}<div class="source">Source: ${esc(item.source)} · Year: ${esc(item.year)}</div></div>`).join("")}` : ""}
    ${corrections.length ? `<div class="notice"><b>${corrections.length} provider-confirmed correction${corrections.length === 1 ? " is" : "s are"} ready.</b> It is included in the one-cycle correction bundle above.</div>` : ""}
    <details class="audit-raw"><summary>Full clinical audit output</summary><pre>${esc(audit.rawReport)}</pre></details>
    <div class="actions"><button class="btn" id="reanalyzeAudit">Run the full analysis again</button></div>`;
}

function renderReport(report) {
  if (!report) return '<div class="empty">Paste the Freed note, then run documentation intelligence to compare it with BHW standards and the entered codes.</div>';
  return `<div class="notice"><b>${report.summary.readiness}% documentation readiness.</b> ${report.summary.missing} missing · ${report.summary.review} verify · ${report.summary.present} present.</div>${report.checks.map((check) => `<div class="check ${check.status}"><div class="mark">${check.status === "present" ? "✓" : check.status === "missing" ? "✕" : "!"}</div><div><b>${esc(check.label)}</b><small>${esc(check.detail)} · ${esc(check.source)}</small></div></div>`).join("")}`;
}

function renderCoding(row) {
  const items = row.codingRecommendations || [];
  if (!items.length) return '<div class="empty"><b>No coding rule matched this note yet.</b><br>This does not mean coding is complete. Review the documentation audit and payer-specific opportunities. The engine will not infer diagnoses from medications, symptoms, or test results.</div>';
  const corrections = approvedCodingAddenda(items);
  return `<div class="notice"><b>Coding clarification and revenue-opportunity review—not an automatic code selector.</b> The engine compares documented MDM and total time, asks only evidence-specific questions, and never adds a code automatically. Confirm only work that occurred during the encounter.</div>${items.map((item) => {
    const applied = item.status === "applied";
    const dismissed = item.status === "dismissed";
    const current = item.replaceCode ? `${item.replaceCode} → ` : "";
    const reviewOnly = item.action === "review";
    const pendingQuestions = [].concat(item.clarifications || []).some((question) => question.decision === "pending");
    const blockingProviderReview = requiresProviderCodingResolution(item);
    const pendingLabel = item.reviewKind === "current_code_evidence_review"
      ? "needs decision"
      : item.requiresDecision && !blockingProviderReview ? "optional RCM follow-up"
      : item.reviewKind === "encounter_evidence_required"
        ? "context only"
        : reviewOnly ? "clarify" : item.status;
    const mdm = item.mdm;
    const mdmHtml = mdm ? `<div class="mdm-grid"><div><b>Problems</b><span>${esc(mdmLabel(mdm.problems?.rank))}</span></div><div><b>Data</b><span>${esc(mdmLabel(mdm.data?.rank))}</span></div><div><b>Risk</b><span>${esc(mdmLabel(mdm.risk?.rank))}</span></div></div>` : "";
    const questionsHtml = [].concat(item.clarifications || []).map((question) => `<div class="coding-clarification" data-recommendation-id="${esc(item.id)}" data-clarification-id="${esc(question.id)}"><div class="output-head"><div><b>${esc(question.label)}</b><p>${esc(question.question)}</p></div><span class="badge ${question.decision === "pending" ? "warning" : "complete"}">${esc(question.decision.replaceAll("_", " "))}</span></div>${question.evidence ? `<div class="evidence"><b>Why this question appeared</b><div>“${esc(question.evidence)}”</div></div>` : ""}<div class="review-note">${esc(question.reason)}</div><div class="field"><label>Your answer or chart location</label><input class="coding-response" value="${esc(question.providerResponse || "")}" placeholder="Required for Already documented; optional context otherwise"></div><div class="field"><label>Exact provider-confirmed fact to add only if it occurred</label><textarea class="coding-addendum" rows="3" placeholder="Do not copy the suggestion. Enter only the fact you can personally confirm.">${esc(question.approvedAddendum || "")}</textarea></div><div class="actions"><button class="btn coding-decision" data-decision="occurred">Occurred — add exact fact</button><button class="btn coding-decision" data-decision="already_documented">Already documented</button><button class="btn coding-decision" data-decision="not_done">Did not occur</button><button class="btn coding-decision" data-decision="not_applicable">Not applicable</button></div></div>`).join("");
    const reviewButton = item.reviewKind === "current_code_evidence_review"
      ? "Remove the code or add encounter evidence, then rerun"
      : item.requiresDecision && !blockingProviderReview
        ? "Optional revenue review — does not block provider"
        : item.reviewKind === "encounter_evidence_required"
          ? "Clinical context only — not addable"
          : "Resolve Required Changes and rerun";
    return `<div class="recommendation ${esc(item.status)}"><div class="output-head"><div><span class="code-chip">${esc(item.category.toUpperCase())}</span> <b>${esc(current)}${esc(item.code)}</b><p>${esc(item.title)}</p></div><span class="badge ${applied ? "complete" : dismissed ? "warning" : "ontrack"}">${applied || dismissed ? esc(item.status) : esc(pendingLabel)}</span></div>${mdmHtml}<div class="evidence"><b>Evidence found</b><div>“${esc(item.evidence || "No qualifying evidence captured.")}”</div></div>${item.missingDocumentation ? `<div class="review-note"><b>${reviewOnly ? "Documentation/eligibility check:" : "Before applying:"}</b> ${esc(item.missingDocumentation)}</div>` : ""}${questionsHtml}<div class="review-note"><b>Coverage check:</b> ${esc(item.coverageNote)}</div><div class="source"><a href="${esc(item.sourceUrl)}" target="_blank" rel="noopener">${esc(item.sourceLabel)}</a></div><div class="actions"><button class="btn primary apply-code" data-recommendation-id="${esc(item.id)}" ${applied || dismissed || pendingQuestions || !["add", "replace"].includes(item.action) ? "disabled" : ""}>${item.action === "replace" ? "Apply supported code change" : item.action === "add" ? "Add to approved fields" : esc(reviewButton)}</button><button class="btn dismiss-code" data-recommendation-id="${esc(item.id)}" ${applied || dismissed || item.requiresDecision ? "disabled" : ""}>Dismiss</button></div></div>`;
  }).join("")}${corrections.length ? `<div class="notice"><b>${corrections.length} provider-confirmed coding fact${corrections.length === 1 ? " is" : "s are"} ready.</b> It is included in the one-cycle correction bundle above.</div>` : ""}`;
}

function optionList(entries, current) {
  const items = Array.isArray(entries) ? entries.map((item) => [item.id, item.label]) : Object.entries(entries);
  return items.map(([value, label]) => `<option value="${esc(value)}" ${value === current ? "selected" : ""}>${esc(label)}</option>`).join("");
}

function localDateTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function shortDate(value) {
  return new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function renderEpaQuestion(question, kind) {
  const suggested = question.source === "encounter_suggestion";
  return `<div class="epa-question" data-question-kind="${esc(kind)}" data-question-id="${esc(question.id)}">
    <div class="output-head"><div><b>${esc(question.label)}</b>${suggested ? '<p class="privacy">Suggested from the encounter—provider must verify it before attesting.</p>' : ""}</div><select class="epa-question-disposition" aria-label="Question status">${optionList({ unanswered: "Needs answer", answered: "Answered", not_applicable: "Not applicable" }, question.disposition)}</select></div>
    <textarea class="epa-question-answer" rows="2" placeholder="Enter the documented answer; do not infer missing clinical facts.">${esc(question.answer)}</textarea>
  </div>`;
}

const PRIOR_AUTH_REASONS = { new: "New medicine", restarted: "Restarted medicine", switched: "Switched medicine", coverage_issue: "Coverage problem in the note", requested: "Medicine" };
const paLabel = (item) => (priorAuthKind(item) === "medication" ? PRIOR_AUTH_REASONS[item.action] || "Medicine" : PRIOR_AUTH_KINDS[item.action]);
const planText = (item) => [item.coverageProfile?.payer, item.coverageProfile?.planName].map((value) => String(value || "").trim())
  .filter((value, index, all) => value && !/^unknown payer$/i.test(value) && all.indexOf(value) === index).join(" · ");

function renderPriorAuthSuggestion(row, item) {
  const gap = insuranceGap(item);
  const active = item.id === SERVICE_NOTE_ID ? null : findActivePriorAuth(rows, { bhwPatientId: row.bhwPatientId, kind: priorAuthKind(item), name: priorAuthName(item) });
  const resource = PAYER_CATALOG.find((entry) => entry.id === item.coverageProfile?.payerProfileId);
  const link = resource?.formularyUrl && item.id !== SERVICE_NOTE_ID ? ` <a href="${esc(resource.formularyUrl)}" target="_blank" rel="noopener">Open the plan's drug list ↗</a>` : "";
  return `<div class="pa-suggestion" data-pa-case-id="${esc(item.id)}"><div><b>${esc(priorAuthName(item))}</b> <span class="badge quiet">${esc(item.id === SERVICE_NOTE_ID ? "Coverage wording in the note" : paLabel(item))}</span>
    <p><b>Note:</b> ${esc(item.sourceText)}</p>
    <p><b>Insurance:</b> ${esc(planText(item) || "Not on this visit")}${gap ? ` <span class="pa-gap">${esc(gap)}</span>` : ""}${link}</p></div>
    <div class="pa-suggestion-actions">${active
    ? `<span class="privacy">Already ${active.stage === "approved" ? "approved" : "started"} on ${esc(active.encounterId)}.</span><button class="btn pa-open" data-pa-key="${esc(active.key)}">Open it</button>`
    : `<button class="btn primary pa-start">Start prior authorization</button>`}<button class="btn pa-dismiss">Not needed</button></div></div>`;
}

function renderPriorAuths(row) {
  const service = serviceSuggestion(row);
  const suggestions = [...suggestedPriorAuths(row.medicationEpaCases).filter((item) => item.id !== SERVICE_NOTE_ID), ...(service ? [serviceSuggestionCase(row, service.sentence)] : [])];
  const dismissed = [].concat(row.medicationEpaCases || []).filter(isPriorAuthDismissed);
  const started = startedPriorAuths(row.medicationEpaCases);
  const summary = medicationEpaSummary(started);
  return `<section class="epa-workbench"><div class="output-head"><div><h4>Prior authorizations</h4><p>${started.length ? "Started cases are also in the Prior authorizations section." : "None started for this visit."}</p></div>${started.length ? `<span class="badge ${summary.overdue ? "warning" : summary.open ? "ontrack" : "complete"}">${summary.open} open${summary.overdue ? ` · ${summary.overdue} overdue` : ""}</span>` : ""}</div>
    ${suggestions.length ? `<div class="pa-suggestions"><p class="privacy">Going by the note, these may need one. Nothing is counted until someone starts it. CrewHQ can't see the plan's answer, so check the plan first.</p>${suggestions.map((item) => renderPriorAuthSuggestion(row, item)).join("")}</div>` : ""}
    ${started.map((item) => renderPriorAuthForm(row, item)).join("")}
    ${dismissed.length ? `<details class="pa-dismissed"><summary>Marked not needed (${dismissed.length})</summary>${dismissed.map((item) => `<div class="pa-dismissed-row" data-pa-case-id="${esc(item.id)}"><span>${esc(priorAuthName(item))} · ${esc(item.events.at(-1)?.text || "")}</span><button class="btn pa-restore">Show again</button></div>`).join("")}</details>` : ""}
    <div class="actions"><button class="btn pa-manual">Start another prior authorization</button></div></section>`;
}

function renderPriorAuthForm(row, caseItem) {
      const profile = caseItem.coverageProfile || {};
      const evidence = caseItem.coverageEvidence || {};
      const review = caseItem.providerReview || {};
      const questionnaire = caseItem.payerQuestionnaire || {};
      const submission = caseItem.submission || {};
      const urgency = medicationEpaCaseUrgency(caseItem);
      const expiry = medicationApprovalExpiry(caseItem);
      const caseLevel = ["warning", "critical", "overdue"].includes(expiry.level) ? expiry.level : urgency.level;
      const questions = providerQuestionSummary(caseItem);
      const events = [].concat(caseItem.events || []).slice().reverse();
      const payerResource = PAYER_CATALOG.find((item) => item.id === profile.payerProfileId) || PAYER_CATALOG[0];
      const isDrug = priorAuthKind(caseItem) === "medication";
      return `<article class="epa-case urgency-${esc(caseLevel)}" data-epa-case-id="${esc(caseItem.id)}" data-encounter-id="${esc(row.id)}">
        <div class="output-head"><div><span class="code-chip">${esc(paLabel(caseItem))}</span> <b>${esc(priorAuthName(caseItem))}</b><p>${esc(caseItem.sourceText)}</p></div><div class="epa-badges"><span class="badge ${urgency.level === "complete" ? "complete" : urgency.overdue ? "warning" : "ontrack"}">${esc(urgency.label)}${urgency.dueAt ? ` · ${esc(shortDate(urgency.dueAt))}` : ""}</span>${expiry.label ? `<span class="badge ${esc(expiry.level)}">${esc(expiry.label)}${submission.expirationAt ? ` · ${esc(shortDate(submission.expirationAt))}` : ""}</span>` : ""}<span class="badge ${questions.missing ? "warning" : "complete"}">${questions.complete}/${questions.total} answers</span></div></div>

        <details open><summary>${isDrug ? "Payer and prescription benefit identity" : "Insurance"}</summary><div class="epa-grid">
          <div class="field"><label>Payer / line of business</label><select data-epa-field="payerProfileId">${optionList(PAYER_CATALOG, profile.payerProfileId)}</select></div>
          <div class="field"><label>Payer name on card</label><input data-epa-field="payer" value="${esc(profile.payer)}" placeholder="Exact name from card or eligibility"></div>
          <div class="field"><label>Plan name</label><input data-epa-field="planName" value="${esc(profile.planName)}"></div>
          <div class="field"><label>Member ID</label><input data-epa-field="memberId" value="${esc(profile.memberId)}"></div>
          ${isDrug ? `<div class="field"><label>BIN</label><input data-epa-field="bin" value="${esc(profile.bin)}"></div>` : ""}
          ${isDrug ? `<div class="field"><label>PCN</label><input data-epa-field="pcn" value="${esc(profile.pcn)}"></div>` : ""}
          ${isDrug ? `<div class="field"><label>Rx group</label><input data-epa-field="rxGroup" value="${esc(profile.rxGroup)}"></div>` : ""}
          <div class="field"><label>Medical group number</label><input data-epa-field="groupNumber" value="${esc(profile.groupNumber)}"></div>
          ${isDrug ? `<div class="field"><label>PBM / benefit administrator</label><select data-epa-field="benefitAdministratorId">${optionList(BENEFIT_ADMINISTRATORS, profile.benefitAdministratorId)}</select></div>` : ""}
          ${isDrug ? `<div class="field"><label>PBM name</label><input data-epa-field="pbm" value="${esc(profile.pbm)}" placeholder="CarelonRx or other administrator"></div>` : ""}
          <div class="field"><label>Medicare contract ID</label><input data-epa-field="medicareContractId" value="${esc(profile.medicareContractId)}" placeholder="H####"></div>
          <div class="field"><label>Medicare PBP ID</label><input data-epa-field="medicarePbpId" value="${esc(profile.medicarePbpId)}"></div>
          ${isDrug ? `<div class="field epa-span"><label>Matched formulary resource</label>${payerResource.formularyUrl ? `<a class="btn" href="${esc(payerResource.formularyUrl)}" target="_blank" rel="noopener">Open ${esc(payerResource.label)} formulary / drug lookup ↗</a>` : '<span class="privacy">Select the exact payer and line of business to open its official drug-list resource.</span>'}</div>` : ""}
        </div></details>

        <details open><summary>Provider clinical answers</summary><p class="privacy">Questions are anticipated from the documented medication and diagnosis context. They are not represented as the payer's exact questionnaire.</p>${caseItem.questions.map((question) => renderEpaQuestion(question, "common")).join("")}
          <div class="pa-ask"><input class="pa-ask-text" aria-label="Question for the provider" placeholder="Something the note doesn't say? Ask the provider here."><button class="btn pa-ask-add">Add question</button></div></details>

        <details><summary>Exact payer questions</summary><div class="epa-grid">
          <div class="field"><label>Question source / key</label><input data-epa-field="questionnaireSource" value="${esc(questionnaire.source)}" placeholder="Portal, key ID, fax, or call reference"></div>
          <div class="field"><label>Received</label><input type="datetime-local" data-epa-field="questionnaireReceivedAt" value="${esc(localDateTime(questionnaire.receivedAt))}"></div>
        </div><div class="field"><label>Paste exact questions—one per line</label><textarea data-epa-field="questionnaireRawText" rows="5" placeholder="Paste the real payer questions here. Save once to turn them into answer fields.">${esc(questionnaire.rawText)}</textarea></div>
        ${questionnaire.questions?.length ? questionnaire.questions.map((question) => renderEpaQuestion(question, "payer")).join("") : '<p class="privacy">No exact payer questionnaire has been captured yet. The packet can still be prepared with the anticipated questions above.</p>'}</details>

        <details open><summary>Provider review and staff handoff</summary><div class="epa-grid">
          <div class="field"><label>Provider name</label><input data-epa-field="attestedBy" value="${esc(review.attestedBy)}"></div>
          <div class="field"><label>Case stage</label><select data-epa-field="status">${optionList(EPA_CASE_STATUSES, caseItem.status)}</select></div>
          <div class="field epa-span"><label class="epa-attestation"><input type="checkbox" data-epa-field="attested" ${review.attested ? "checked" : ""}> I verified that these answers are supported by this encounter or the patient's record and are appropriate to give the MA/front desk for the external PA. I did not infer undocumented facts.</label></div>
        </div></details>

        <details><summary>Coverage check evidence</summary><div class="epa-grid">
          <div class="field"><label>Result</label><select data-epa-field="evidenceStatus">${optionList(COVERAGE_EVIDENCE_STATUSES, evidence.status)}</select></div>
          <div class="field"><label>Source type</label><select data-epa-field="evidenceSourceType">${optionList(COVERAGE_SOURCE_TYPES, evidence.sourceType)}</select></div>
          <div class="field"><label>Source label / reference</label><input data-epa-field="evidenceSourceLabel" value="${esc(evidence.sourceLabel)}"></div>
          <div class="field"><label>Authorized source URL</label><input type="url" data-epa-field="evidenceSourceUrl" value="${esc(evidence.sourceUrl)}"></div>
          <div class="field"><label>Checked</label><input type="datetime-local" data-epa-field="evidenceCheckedAt" value="${esc(localDateTime(evidence.checkedAt))}"></div>
          <div class="field"><label>Formulary/criteria effective date</label><input type="date" data-epa-field="evidenceEffectiveDate" value="${esc(evidence.effectiveDate)}"></div>
          <div class="field"><label>Verified by</label><input data-epa-field="evidenceVerifiedBy" value="${esc(evidence.verifiedBy)}"></div>
          <div class="field epa-span"><label>Restrictions / evidence notes</label><textarea data-epa-field="evidenceNotes" rows="3">${esc(evidence.notes)}</textarea></div>
        </div></details>

        <details><summary>External submission, decision, and follow-up</summary><p class="privacy">The follow-up date sets the overdue badge. If you also type a next action date, the earlier one counts. For an approval, enter its expiration date and the queue shows a renewal reminder ${APPROVAL_REMINDER_DAYS} days before. The reminder ends when you enter the renewed date, or when you close the case because the medication was stopped.</p><div class="epa-grid">
          <div class="field"><label>Submission method</label><select data-epa-field="submissionMethod">${optionList(EPA_SUBMISSION_METHODS, submission.method)}</select></div>
          <div class="field"><label>Confirmation / PA reference</label><input data-epa-field="submissionReference" value="${esc(submission.reference)}"></div>
          <div class="field"><label>Submitted</label><input type="datetime-local" data-epa-field="submittedAt" value="${esc(localDateTime(submission.submittedAt))}"></div>
          <div class="field"><label>Follow up</label><input type="datetime-local" data-epa-field="followUpAt" value="${esc(localDateTime(submission.followUpAt))}"></div>
          <div class="field"><label>Next workbench action due</label><input type="datetime-local" data-epa-field="nextActionAt" value="${esc(localDateTime(caseItem.nextActionAt))}"></div>
          <div class="field"><label>Decision received</label><input type="datetime-local" data-epa-field="decisionAt" value="${esc(localDateTime(submission.decisionAt))}"></div>
          <div class="field"><label>Authorization expires</label><input type="datetime-local" data-epa-field="expirationAt" value="${esc(localDateTime(submission.expirationAt))}"></div>
          <div class="field epa-span"><label>Decision reason / next step</label><textarea data-epa-field="decisionReason" rows="3">${esc(submission.decisionReason)}</textarea></div>
          <div class="field epa-span"><label>Staff notes</label><textarea data-epa-field="submissionNotes" rows="3">${esc(submission.notes)}</textarea></div>
        </div></details>
        <div class="actions"><button class="btn primary epa-case-save">Save prior authorization</button>${canTakeBackPriorAuth(caseItem) ? '<button class="btn pa-take-back">Not needed, take off the list</button>' : ""}</div>
        ${events.length ? `<details><summary>PA activity history</summary><div class="audit">${events.map((event) => `<div class="audit-row"><b>${esc(event.text)}</b><div>${new Date(event.at).toLocaleString()}</div></div>`).join("")}</div></details>` : ""}
      </article>`;
}

// Prior authorizations: the same form is used on the chart and in the section.
function priorAuthFromForm(card, caseItem) {
  const value = (name) => card.querySelector(`[data-epa-field="${name}"]`)?.value || "";
  const shown = (fields) => Object.fromEntries(Object.entries(fields).filter(([name]) => card.querySelector(`[data-epa-field="${name}"]`)));
  const checked = (name) => Boolean(card.querySelector(`[data-epa-field="${name}"]`)?.checked);
  const profileEntry = PAYER_CATALOG.find((item) => item.id === value("payerProfileId")) || PAYER_CATALOG[0];
  const questionPatch = (question, kind) => {
    const questionCard = [...card.querySelectorAll(`.epa-question[data-question-kind="${kind}"]`)].find((element) => element.dataset.questionId === question.id);
    if (!questionCard) return question;
    return {
      ...question,
      answer: questionCard.querySelector(".epa-question-answer")?.value || "",
      disposition: questionCard.querySelector(".epa-question-disposition")?.value || "unanswered",
      source: question.source === "staff_question" ? "staff_question" : kind === "common" ? "provider" : question.source === "encounter_suggestion" ? "provider" : question.source,
    };
  };
  return {
    status: value("status"),
    coverageProfile: {
      payerProfileId: profileEntry.id,
      payerFamily: profileEntry.family,
      lineOfBusiness: profileEntry.lineOfBusiness,
      ...shown({
        payer: value("payer"),
        planName: value("planName"),
        memberId: value("memberId"),
        bin: value("bin"),
        pcn: value("pcn"),
        rxGroup: value("rxGroup"),
        groupNumber: value("groupNumber"),
        benefitAdministratorId: value("benefitAdministratorId"),
        pbm: value("pbm"),
        medicareContractId: value("medicareContractId"),
        medicarePbpId: value("medicarePbpId"),
      }),
    },
    questions: caseItem.questions.map((question) => questionPatch(question, "common")),
    payerQuestionnaire: {
      source: value("questionnaireSource"),
      receivedAt: value("questionnaireReceivedAt"),
      rawText: value("questionnaireRawText"),
      questions: [].concat(caseItem.payerQuestionnaire?.questions || []).map((question) => questionPatch(question, "payer")),
    },
    providerReview: {
      attested: checked("attested"),
      attestedBy: value("attestedBy"),
      attestedAt: caseItem.providerReview?.attestedAt,
    },
    coverageEvidence: {
      status: value("evidenceStatus"),
      sourceType: value("evidenceSourceType"),
      sourceLabel: value("evidenceSourceLabel"),
      sourceUrl: value("evidenceSourceUrl"),
      checkedAt: value("evidenceCheckedAt"),
      effectiveDate: value("evidenceEffectiveDate"),
      verifiedBy: value("evidenceVerifiedBy"),
      notes: value("evidenceNotes"),
    },
    submission: {
      method: value("submissionMethod"),
      reference: value("submissionReference"),
      submittedAt: value("submittedAt"),
      followUpAt: value("followUpAt"),
      decisionAt: value("decisionAt"),
      expirationAt: value("expirationAt"),
      decisionReason: value("decisionReason"),
      notes: value("submissionNotes"),
    },
    nextActionAt: value("nextActionAt"),
  };
}

// A closed or signed visit stays as it was signed; only its case list changes.
const visitLocked = (row) => Boolean(row.providerApproved) || row.status === WORKFLOW_STATUS.CLOSED;

function savePriorAuth(card, row, caseItem) {
  const result = updateMedicationEpaCase(caseItem, priorAuthFromForm(card, caseItem));
  if (!result.ok) {
    showToast(result.reasons.join(" "), 9000);
    return;
  }
  row.medicationEpaCases = row.medicationEpaCases.map((item) => item.id === caseItem.id ? result.caseItem : item);
  const locked = visitLocked(row);
  if (!locked) row.coverage = { ...(row.coverage || {}), ...result.caseItem.coverageProfile };
  const drugCases = startedPriorAuths(row.medicationEpaCases).filter((item) => priorAuthKind(item) === "medication");
  const allComplete = drugCases.length > 0 && drugCases.every(isMedicationEpaCaseComplete);
  if (!locked) row.tasks.filter((task) => task.type === "medication_authorization").forEach((task) => {
    task.status = allComplete ? "complete" : "open";
    task.completedAt = allComplete ? new Date().toISOString() : "";
  });
  if (allComplete && !locked) row.documents.filter((document) => document.type === "medication_authorization").forEach((document) => {
    document.status = "complete";
    document.updatedAt = new Date().toISOString();
  });
  log(row, `${priorAuthName(result.caseItem)} prior authorization saved as ${EPA_CASE_STATUSES[result.caseItem.status]}`);
  persist();
  render();
  showToast(result.caseItem.status === "ready_for_staff" ? "Provider answers are ready for the MA/front desk benefit check."
    : medicationApprovalExpiry(result.caseItem).state === "date_needed" ? "Saved as approved. Add the expiration date so the queue can remind staff to renew it."
      : "Prior authorization saved.");
}

function changePriorAuths(row, cases, note, toast) {
  row.medicationEpaCases = cases;
  if (!visitLocked(row)) refreshEncounterIntelligence(row);
  log(row, note);
  persist();
  render();
  showToast(toast);
}

function openPriorAuth(key) {
  paSelected = key;
  paFilter = "all";
  setPageView("prior-auth");
}

function wirePriorAuths(root, row) {
  const each = (selector, action) => root.querySelectorAll(selector).forEach((button) => { button.onclick = () => action(button); });
  const caseOf = (button) => row.medicationEpaCases.find((item) => item.id === button.closest("[data-pa-case-id], [data-epa-case-id]")?.dataset[button.closest("[data-pa-case-id]") ? "paCaseId" : "epaCaseId"]);
  const replace = (current, next) => row.medicationEpaCases.map((item) => (item === current ? next : item));
  each(".epa-case-save", (button) => {
    const card = button.closest(".epa-case");
    const item = caseOf(button);
    if (card && item) savePriorAuth(card, row, item);
  });
  each(".pa-start", (button) => {
    const item = caseOf(button);
    if (!item || item.id === SERVICE_NOTE_ID) { openPriorAuthStart(row, "imaging"); return; }
    changePriorAuths(row, replace(item, startPriorAuth(item, currentOwnerIdentity)), `${priorAuthName(item)} prior authorization started by ${currentOwnerIdentity}`, `${priorAuthName(item)} is now in Prior authorizations.`);
  });
  each(".pa-dismiss", (button) => {
    const item = caseOf(button) || serviceSuggestionCase(row, serviceSuggestion(row)?.sentence);
    const next = dismissPriorAuth(item, currentOwnerIdentity);
    const others = row.medicationEpaCases.filter((entry) => entry.id !== item.id);
    changePriorAuths(row, row.medicationEpaCases.includes(item) ? replace(item, next) : [...others, next], `${priorAuthName(item)}: prior authorization marked not needed by ${currentOwnerIdentity}`, "Marked not needed. It comes back if the medicine changes.");
  });
  each(".pa-take-back", (button) => {
    const item = caseOf(button);
    if (item) changePriorAuths(row, replace(item, takeBackPriorAuth(item, currentOwnerIdentity)), `${priorAuthName(item)}: prior authorization taken off the list by ${currentOwnerIdentity}`, "Taken off the list. To bring it back, open the visit and choose Show again.");
  });
  each(".pa-restore", (button) => {
    const item = caseOf(button);
    if (item) changePriorAuths(row, replace(item, restorePriorAuth(item, currentOwnerIdentity)), `${priorAuthName(item)}: prior authorization suggestion shown again`, "The suggestion is back.");
  });
  each(".pa-open", (button) => openPriorAuth(button.dataset.paKey));
  each(".pa-manual", () => openPriorAuthStart(row));
  each(".pa-ask-add", (button) => {
    const item = caseOf(button);
    const text = button.closest(".pa-ask")?.querySelector(".pa-ask-text")?.value.trim();
    if (!item || !text) { showToast("Type the question first."); return; }
    // Keep what is typed in the form; the stage changes only with Save.
    const typed = updateMedicationEpaCase(item, { ...priorAuthFromForm(button.closest(".epa-case"), item), status: item.status });
    if (!typed.ok) { showToast(typed.reasons.join(" "), 9000); return; }
    changePriorAuths(row, replace(item, addProviderQuestion(typed.caseItem, text, currentOwnerIdentity)), `Prior authorization question added for the provider: ${priorAuthName(item)}`, "The question is on this case for the provider.");
  });
}

const visitDate = (row) => (Number.isFinite(new Date(row.completedAt).getTime()) ? shortDate(row.completedAt) : "No date");

// The section lists the cases people started, for every patient in the queue.
const PA_FILTERS = {
  open: ["Open", (entry) => !["approved", "finished"].includes(entry.stage)],
  overdue: ["Overdue", (entry) => entry.urgency.overdue],
  provider: ["Needs provider answers", (entry) => entry.stage === "provider"],
  staff: ["With staff", (entry) => entry.stage === "staff"],
  payer: ["Waiting on the payer", (entry) => entry.stage === "payer"],
  renewals: ["Approvals to renew", (entry) => Boolean(entry.renewal)],
  all: ["All started", () => true],
};

function renderPriorAuthBanner(entries) {
  const totals = priorAuthTotals(entries);
  const parts = [
    totals.overdue ? `${totals.overdue} overdue` : "",
    totals.provider ? `${totals.provider} ${totals.provider === 1 ? "needs" : "need"} provider answers` : "",
    totals.staff ? `${totals.staff} with staff` : "",
    totals.payer ? `${totals.payer} waiting on the payer` : "",
    totals.renewals ? `${totals.renewals} to renew` : "",
  ].filter(Boolean);
  // Nothing shows until someone has started a case that still needs work.
  $("paQueueBanner").innerHTML = totals.open || totals.renewals
    ? `<div class="pa-banner ${totals.overdue ? "overdue" : ""}"><span><b>${totals.open} prior authorization${totals.open === 1 ? "" : "s"} open</b>${parts.length ? ` · ${esc(parts.join(" · "))}` : ""}</span><button class="btn" id="paBannerOpen">Open the list</button></div>`
    : "";
  if ($("paBannerOpen")) $("paBannerOpen").onclick = () => setPageView("prior-auth");
}

function renderPriorAuthList(entries = priorAuthEntries(rows)) {
  const totals = { ...priorAuthTotals(entries), all: entries.length };
  $("viewPriorAuth").textContent = `Prior authorizations${totals.open ? ` (${totals.open})` : ""}`;
  renderPriorAuthBanner(entries);
  $("paTiles").innerHTML = Object.entries(PA_FILTERS).map(([id, [label]]) => `<button class="kpi pa-tile ${paFilter === id ? "on" : ""} ${id === "overdue" && totals.overdue ? "alert" : ""}" data-pa-filter="${id}" aria-pressed="${paFilter === id}"><span class="v">${totals[id]}</span><span class="l">${esc(label)}</span></button>`).join("");
  const shown = entries.filter(PA_FILTERS[paFilter][1]);
  $("paList").innerHTML = shown.length ? shown.map((entry) => {
    const badge = entry.renewal ? [entry.renewal.level, entry.renewal.label]
      : ["approved", "finished"].includes(entry.stage) ? ["complete", EPA_CASE_STATUSES[entry.caseItem.status]]
        : [entry.urgency.level, entry.urgency.overdue ? `Overdue since ${shortDate(entry.urgency.dueAt)}` : entry.urgency.dueAt ? `Follow up ${shortDate(entry.urgency.dueAt)}` : "Add a follow-up date"];
    return `<button class="enc pa-row ${entry.key === paSelected ? "on" : ""}" data-pa-key="${esc(entry.key)}"><span><span class="enc-title">${esc(entry.bhwPatientId || "No patient ID")} · ${esc(priorAuthName(entry.caseItem))}</span><span class="enc-meta">${esc(planText(entry.caseItem) || "Insurance missing")} · visit ${esc(entry.encounterId)}${entry.visitClosed ? ", closed" : ""}</span><span class="status">${esc(PRIOR_AUTH_STAGES[entry.stage])}${entry.stage === "provider" && entry.questions ? `: ${entry.questions} question${entry.questions === 1 ? "" : "s"}` : ""}${entry.started ? ` · Started by ${esc(entry.started.by)}, ${esc(shortDate(entry.started.at))}` : ""}</span></span><span class="badge ${esc(badge[0])}">${esc(badge[1])}</span></button>`;
  }).join("") : `<div class="empty">${entries.length ? "Nothing in this group." : "No prior authorizations have been started yet."}</div>`;
  document.querySelectorAll("[data-pa-filter]").forEach((button) => { button.onclick = () => { paFilter = button.dataset.paFilter; renderPriorAuthList(); }; });
  document.querySelectorAll(".pa-row").forEach((button) => { button.onclick = () => { paSelected = button.dataset.paKey; renderPriorAuthList(); renderPriorAuthDetail(); }; });
}

function renderPriorAuthDetail() {
  const [encounterId, ...rest] = paSelected.split("|");
  const row = rows.find((item) => item.id === encounterId);
  const caseItem = startedPriorAuths(row?.medicationEpaCases).find((item) => item.id === rest.join("|"));
  if (!row || !caseItem) {
    $("paDetail").innerHTML = '<div class="empty">Pick a prior authorization to see its answers, dates and decision.</div>';
    return;
  }
  const closed = row.status === WORKFLOW_STATUS.CLOSED;
  $("paDetail").innerHTML = `<div class="card-head"><div><h3>${esc(row.bhwPatientId || "No patient ID")} · ${esc(priorAuthName(caseItem))}</h3><div class="enc-meta">${esc(row.id)} · ${esc(visitDate(row))} · ${esc(row.provider)}</div></div><button class="btn" id="paOpenVisit">Open the visit</button></div>
    <div class="detail-body">${visitLocked(row) ? `<div class="notice"><b>This visit is ${closed ? "closed" : "signed off"} and stays that way.</b> Saving here doesn't change its note, codes, status or sign-off.</div>` : ""}<div class="detail-rail pa-form">${renderPriorAuthForm(row, caseItem)}</div></div>`;
  wirePriorAuths($("paDetail"), row);
  $("paOpenVisit").onclick = () => {
    if (structuringId || analyzingId) { showToast("Wait for this encounter's processing to finish before switching visits."); return; }
    selected = row.id;
    activeTab = "actions";
    filter = closed ? "all" : filter;
    setPageView("queue");
  };
}

function showPageView() {
  const list = pageView === "prior-auth";
  $("queueView").hidden = list;
  $("paView").hidden = !list;
  [["viewQueue", !list], ["viewPriorAuth", list]].forEach(([id, on]) => {
    $(id).className = `view-tab ${on ? "on" : ""}`;
    $(id).setAttribute("aria-pressed", String(on));
  });
}

function setPageView(view) {
  pageView = view;
  const hash = view === "prior-auth" ? "#prior-auth" : "#queue";
  if (globalThis.location && globalThis.location.hash !== hash) globalThis.history?.replaceState(null, "", hash);
  render();
}

function visitsFor(patientId) {
  return rows.filter((row) => row.bhwPatientId === patientId).sort((left, right) => String(right.completedAt).localeCompare(String(left.completedAt)));
}

function renderPriorAuthVisits(chosen = "") {
  const patientId = $("paPatient").value.trim().toUpperCase();
  const visits = visitsFor(patientId);
  $("paVisit").innerHTML = visits.length
    ? visits.map((row) => `<option value="${esc(row.id)}" ${row.id === chosen ? "selected" : ""}>${esc(visitDate(row))} · ${esc(row.visitType)}${row.status === WORKFLOW_STATUS.CLOSED ? " · closed" : ""}</option>`).join("")
    : `<option value="">${patientId ? "No visit in CrewHQ" : "Pick a patient first"}</option>`;
  $("paStartNote").textContent = patientId && !visits.length
    ? "This patient has no visit in CrewHQ yet, and a prior authorization is saved with a visit. Add the visit first."
    : "";
  if (visits.length) renderPriorAuthPreview(chosen || visits[0].id);
}

function renderPriorAuthPreview(id) {
  const row = rows.find((item) => item.id === id);
  if (!row) return;
  const sample = serviceSuggestionCase(row);
  $("paStartNote").textContent = [`Insurance: ${planText(sample) || "missing"}.`, insuranceGap(sample), `Diagnoses: ${row.diagnoses.join(", ") || "none coded yet"}.`].filter(Boolean).join(" ");
}

function openPriorAuthStart(row = null, kind = "medication") {
  setPageView("prior-auth");
  $("paStartBox").open = true;
  $("paKind").value = kind;
  $("paPatient").value = row?.bhwPatientId || "";
  $("paName").value = "";
  $("paReason").value = "";
  renderPriorAuthVisits(row?.id);
  $(row ? "paName" : "paPatient").focus();
}

function createPriorAuth() {
  const row = rows.find((item) => item.id === $("paVisit").value && item.bhwPatientId === $("paPatient").value.trim().toUpperCase());
  if (!row) { showToast("Pick the patient and the visit this is for."); return; }
  const request = { kind: $("paKind").value, name: $("paName").value.trim(), reason: $("paReason").value.trim() };
  const active = findActivePriorAuth(rows, { bhwPatientId: row.bhwPatientId, ...request });
  if (active) {
    openPriorAuth(active.key);
    showToast(`This patient already has one ${active.stage === "approved" ? "approved" : "open"} for ${priorAuthName(active.caseItem)}, so a second wasn't made.`, 9000);
    return;
  }
  const result = startPriorAuthForVisit(row, request, currentOwnerIdentity);
  if (!result.ok) { showToast(result.reason); return; }
  paSelected = `${row.id}|${result.caseItem.id}`;
  paFilter = "open";
  $("paStartBox").open = false;
  changePriorAuths(row, result.cases, `${priorAuthName(result.caseItem)} prior authorization started by ${currentOwnerIdentity}`, `${priorAuthName(result.caseItem)} was started.`);
}

function renderOutputs(row) {
  const tasks = row.tasks || [];
  const documents = row.documents || [];
  const completed = tasks.filter((task) => task.status === "complete").length;
  return `${renderPriorAuths(row)}<div class="notice"><b>${tasks.length - completed} open task${tasks.length - completed === 1 ? "" : "s"}; ${documents.length} generated draft${documents.length === 1 ? "" : "s"}.</b> Drafts live in this encounter packet and synchronize to the protected queue. Edit them here, download when needed, and mark the work complete.</div><h4>Completion tasks</h4>${tasks.length ? tasks.map((task) => `<label class="task ${task.status === "complete" ? "done" : ""}"><input type="checkbox" class="task-toggle" data-task-id="${esc(task.id)}" ${task.status === "complete" ? "checked" : ""}><span><b>${esc(task.title)}</b><small>${esc(task.reason)} · Owner: ${esc(task.owner)} · Suggested role: ${esc(task.recommendedRole)} · Due ${new Date(task.dueAt).toLocaleString()}</small></span></label>`).join("") : '<p class="privacy">Paste or update the note to generate work tasks.</p>'}<h4>Generated documents and forms</h4>${documents.length ? documents.map((document) => `<div class="document-card"><div class="output-head"><div><b>${esc(document.title)}</b><p>${esc(document.reason)}</p></div><span class="badge ${document.status === "complete" ? "complete" : "warning"}">${esc(document.status)}</span></div><textarea class="document-content" data-document-id="${esc(document.id)}" rows="12">${esc(document.content)}</textarea><div class="actions"><button class="btn document-save" data-document-id="${esc(document.id)}">Save draft</button><button class="btn document-ready" data-document-id="${esc(document.id)}" ${document.status === "complete" ? "disabled" : ""}>${document.type === "medication_authorization" ? "Ready for MA/front desk" : "Mark ready"}</button><button class="btn primary document-complete" data-document-id="${esc(document.id)}" ${document.status === "complete" ? "disabled" : ""}>Complete</button><button class="btn document-download" data-document-id="${esc(document.id)}">Download .txt</button></div></div>`).join("") : '<p class="privacy">No generated document is required from the language detected in this note.</p>'}`;
}

function charmEntryGate(row) {
  const gate = canQueueCharmEntry(row);
  if (approvalPendingId === row.id || !row.crewDocumentation?.review?.actorId) {
    gate.reasons.push("Save the provider’s review confirmation in BHW Cloud before Charm draft entry.");
  }
  const saved = JSON.parse(cloudBaselines.get(row.id) || "null");
  const current = JSON.parse(cloudFingerprint(row));
  const relevant = Object.keys(current).filter((key) => !["auditTrail", "status", "owner", "tasks", "charmDraftSaved"].includes(key));
  if (!saved || relevant.some((key) => JSON.stringify(saved[key]) !== JSON.stringify(current[key]))) {
    gate.reasons.push("Save and verify the current packet in BHW Cloud before Charm draft entry.");
  }
  return { allowed: gate.reasons.length === 0, reasons: gate.reasons };
}

function renderCharm(row) {
  const gate = charmEntryGate(row);
  const openDownstream = [].concat(row.tasks || []).filter((task) => task.status !== "complete").length;
  return `<div class="notice"><b>Supervised Charm Draft Bridge</b><br>Copy one approved packet to the no-network browser extension. It can fill detected draft text fields, but it never saves or signs the chart.</div>
    <div class="approval"><label><input type="checkbox" id="providerApproved" ${row.providerApproved && row.crewDocumentation?.review ? "checked" : ""} ${approvalPendingId === row.id ? "disabled" : ""}> I reviewed the source transcription, if present, and the final note, diagnoses, codes, modifiers, units, and generated documents. I approve this packet for supervised Charm draft entry.</label></div>
    <ul class="guardrails"><li>Personally match both patient and encounter before entry.</li><li>Never add unsupported findings or change clinical meaning.</li><li>The bridge never signs, prescribes, saves, submits a claim, or releases information.</li><li>Review every highlighted field in CharmHealth before saving it yourself.</li></ul>
    <div class="actions"><button class="btn" id="copyApprovedNote" ${gate.allowed ? "" : "disabled"}>Copy approved note</button><button class="btn bronze" id="copyCharm" ${gate.allowed ? "" : "disabled"}>Copy Charm packet</button><a class="btn link" href="charm-bridge-setup.html">Bridge setup</a><button class="btn" id="markCharmSaved" ${gate.allowed ? "" : "disabled"}>Confirm Charm draft saved</button><button class="btn primary" id="closeEncounter" ${row.charmDraftSaved ? "" : "disabled"}>${openDownstream ? "Close documentation; keep tasks open" : "Close workflow"}</button>${row.charmDraftSaved ? '<span class="badge complete">Draft verified in Charm</span>' : ""}</div>
    ${row.charmDraftSaved && openDownstream ? `<p class="privacy">${openDownstream} downstream task${openDownstream === 1 ? " remains" : "s remain"}. Closing documentation will leave the encounter in Orders/forms pending until staff complete them.</p>` : ""}
    ${gate.allowed ? "" : `<p class="privacy">${esc(gate.reasons.join(" "))}</p>`}`;
}

function renderHistory(row) {
  const formatEvent = (label, event) => event
    ? `<div><b>${label}:</b> ${esc(event.actorName || event.actorId)} · ${esc(new Date(event.at).toLocaleString())}</div>`
    : `<div><b>${label}:</b> Not recorded</div>`;
  const recorded = row.crewDocumentation || {};
  return `<div class="notice">${formatEvent("Draft generation", recorded.generation)}${formatEvent("Current provider review", recorded.review)}</div><div class="audit">${row.auditTrail.length ? row.auditTrail.slice().reverse().map((entry) => `<div class="audit-row"><b>${esc(entry.text)}</b><div>${new Date(entry.at).toLocaleString()}</div></div>`).join("") : '<div class="privacy">No workflow activity recorded.</div>'}</div>`;
}

async function clinicalAuditInputHash(row) {
  const inputs = [
    row.id, row.completedAt, row.visitType, row.payer, row.codes, row.diagnoses, row.medications,
    row.orders, row.referrals, row.followUp, row.patientInstructions, row.pendingResults,
    row.returnPrecautions, row.note.trim(),
  ];
  const bytes = new TextEncoder().encode(JSON.stringify(inputs));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function runEncounterAnalysis(row, { preserveResolvedAudit = false } = {}) {
  if (analyzingId) return;
  processingErrors.delete(row.id);
  const previousAudit = normalizeClinicalAudit(row.clinicalAudit);
  sync(row);
  if (row.note.trim().length < 20) {
    showToast("Paste the Freed note before running the full analysis.");
    return;
  }
  const savedAuditInputs = readJson(sessionStorage, AUDIT_INPUTS_KEY, {});
  const previousInputs = savedAuditInputs[row.id];
  if (previousAudit.rawReport && previousAudit.automationRunId
      && previousInputs?.run === previousAudit.automationRunId
      && previousInputs.hash === await clinicalAuditInputHash(row)) {
    activeTab = "clinical";
    render();
    showToast("The note and audit inputs are unchanged. Showing your existing findings and decisions.");
    return;
  }
  if (analyzingId) return;
  reports.set(row.id, analyzeNote(row.note, { codes: row.codes, dxCodes: row.diagnoses }));
  row.clinicalAudit = parseClinicalAuditReport("", row);
  row.providerApproved = false;
  row.charmDraftSaved = false;
  row.status = WORKFLOW_STATUS.AUDIT_REVIEW;
  activeTab = "clinical";
  analyzingId = row.id;
  log(row, "Documentation, coding, and clinical audit started from the encounter packet");
  persist({ cloud: false });
  render();

  try {
    if (!cloudClient) throw new Error("The protected Google Cloud audit connection is not available yet. Wait for Google Cloud synced, then run the analysis again.");
    clearTimeout(noteAutosaveTimers.get(row.id));
    noteAutosaveTimers.delete(row.id);
    noteEditingIds.delete(row.id);
    persist({ cloud: false });
    await queueEncounterSave(row);
    const packet = structuredClone(row);
    const inputHash = await clinicalAuditInputHash(packet);
    const result = await cloudClient.analyze(packet);
    if (inputHash !== await clinicalAuditInputHash(row)) {
      throw new Error("The encounter changed during analysis. Run the audit again for the updated note.");
    }
    assertClinicalAuditReport(result.rawReport);
    const audit = parseClinicalAuditReport(result.rawReport, row);
    audit.source = result.source || "BHW on-demand documentation analysis";
    audit.sourceNoteHash = result.sourceNoteHash || "";
    audit.automatedAt = result.automatedAt || new Date().toISOString();
    audit.model = result.model || "";
    audit.automationRunId = result.automationRunId || "";
    row.clinicalAudit = preserveResolvedAudit
      ? carryForwardClinicalAuditDecisions(audit, previousAudit)
      : audit;
    refreshEncounterIntelligence(row);
    const summary = clinicalAuditSummary(row.clinicalAudit);
    const pendingCoding = row.codingRecommendations.some(requiresProviderCodingResolution);
    row.status = summary.pending
      ? WORKFLOW_STATUS.AUDIT_REVIEW
      : pendingCoding ? WORKFLOW_STATUS.CODING_REVIEW : WORKFLOW_STATUS.READY_FOR_PROVIDER;
    log(row, `Full clinical analysis completed; ${summary.pending} Required Changes finding${summary.pending === 1 ? "" : "s"} require provider decisions`);
    persist({ cloud: false });
    let saveWarning = "";
    try {
      await queueEncounterSave(row);
      savedAuditInputs[row.id] = { run: audit.automationRunId, hash: inputHash };
      storageSet(sessionStorage, AUDIT_INPUTS_KEY, JSON.stringify(savedAuditInputs));
    } catch {
      saveWarning = " BHW Cloud could not verify the audit save. The result is available in this tab.";
    }
    const summaryMessage = summary.pending
      ? "Analysis complete. Required Changes is first—resolve each finding before Charm approval."
      : "Analysis complete with no unresolved Required Changes findings.";
    showToast(summaryMessage + saveWarning, saveWarning ? 9000 : 6500);
  } catch (error) {
    processingErrors.set(row.id, error.message || "The clinical audit could not complete. No approval was granted.");
    row.status = WORKFLOW_STATUS.NEEDS_CLARIFICATION;
    log(row, "Clinical audit could not complete; provider review remains blocked");
    showToast(error.message || "The clinical audit could not complete. No approval was granted.", 9000);
  } finally {
    analyzingId = "";
    persist({ cloud: false });
    render();
  }
}

function composeReviewedNote(row, metadata = {}) {
  const input = row.noteBuilderInput || {};
  const result = composeEncounterNote({
    ...row,
    ...input,
    transcript: row.sourceTranscript,
    transcriptReviewed: false,
    noteReviewed: false,
    notePlan: row.notePlan,
    encounterSnapshot: row.encounterSnapshot,
    orders: input.orders ?? row.orders,
    referrals: input.referrals ?? row.referrals,
    patientInstructions: input.patientInstructions ?? row.patientInstructions,
    returnPrecautions: input.returnPrecautions ?? row.returnPrecautions,
    followUp: input.followUp ?? row.followUp,
  });
  row.note = result.note;
  row.notePlan = result.notePlan;
  row.noteDraftMeta = {
    ...(row.noteDraftMeta || {}),
    ...metadata,
    generatedAt: result.generatedAt,
    generator: metadata.generator || row.noteDraftMeta?.generator || "BHW Encounter Note Builder",
    missing: result.missing,
  };
  row.providerApproved = false;
  row.charmDraftSaved = false;
  row.clinicalAudit = normalizeClinicalAudit(null);
  row.status = WORKFLOW_STATUS.DRAFT_RECEIVED;
  reports.delete(row.id);
  refreshEncounterIntelligence(row);
  return result;
}

function wireDetail(row) {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.onclick = () => {
      document.querySelectorAll(".tab,.panel").forEach((element) => element.classList.remove("on"));
      tab.classList.add("on");
      $("p-" + tab.dataset.tab).classList.add("on");
      activeTab = tab.dataset.tab;
    };
  });

  document.querySelectorAll(".audit-decision").forEach((button) => {
    button.onclick = () => {
      const card = button.closest(".audit-finding");
      const decision = button.dataset.decision;
      const providerResponse = card?.querySelector(".audit-response")?.value || "";
      const approvedAddendum = card?.querySelector(".audit-addendum")?.value || "";
      if (decision === "occurred" && !approvedAddendum.trim()) {
        showToast("Enter the exact fact you can confirm occurred. The audit suggestion itself cannot become chart documentation.");
        card?.querySelector(".audit-addendum")?.focus();
        return;
      }
      row.clinicalAudit = resolveClinicalAuditFinding(row.clinicalAudit, card.dataset.auditId, decision, { providerResponse, approvedAddendum });
      refreshEncounterIntelligence(row);
      const summary = clinicalAuditSummary(row.clinicalAudit);
      const pendingCoding = row.codingRecommendations.some(requiresProviderCodingResolution);
      row.providerApproved = false;
      row.charmDraftSaved = false;
      row.status = summary.pending ? WORKFLOW_STATUS.AUDIT_REVIEW : pendingCoding ? WORKFLOW_STATUS.CODING_REVIEW : WORKFLOW_STATUS.READY_FOR_PROVIDER;
      log(row, `Clinical audit finding ${card.dataset.auditId} marked ${decision.replaceAll("_", " ")}`);
      persist();
      render();
    };
  });

  if ($("applyConfirmedCorrections")) $("applyConfirmedCorrections").onclick = async () => {
    const state = reviewCorrectionState(row);
    if (!state.corrections.length || state.pendingAudit || state.pendingCoding) return;
    const corrections = [...new Map(state.corrections.map((item) => [item.text, item])).values()];
    const block = corrections.map((item) => `- ${item.text}`).join("\n");
    $("dNote").value = `${$("dNote").value.trim()}\n\nProvider-confirmed review clarification:\n${block}`.trim();
    const appliedAt = new Date().toISOString();
    row.clinicalAudit.findings.forEach((finding) => {
      if (state.audit.some((item) => item.id === finding.id)) finding.addendumAppliedAt = appliedAt;
    });
    for (const correction of state.coding) {
      const recommendation = row.codingRecommendations.find((item) => item.id === correction.recommendationId);
      const question = recommendation?.clarifications?.find((item) => item.id === correction.id);
      if (question) question.addendumAppliedAt = appliedAt;
    }
    log(row, `${corrections.length} provider-confirmed review correction${corrections.length === 1 ? "" : "s"} appended in one bundle; full analysis will rerun once`);
    await runEncounterAnalysis(row, { preserveResolvedAudit: true });
  };

  if ($("reanalyzeAudit")) $("reanalyzeAudit").onclick = () => runEncounterAnalysis(row, { preserveResolvedAudit: true });

  const autosaveNote = () => {
    clearTimeout(noteAutosaveTimers.get(row.id));
    noteAutosaveTimers.delete(row.id);
    noteEditingIds.delete(row.id);
    if (selected === row.id) sync(row);
    else refreshEncounterIntelligence(row);
    persist({ cloud: false });
    if (!cloudClient) {
      setNoteSaveState(row, row.note || row.sourceTranscript ? "device" : "not-saved");
      return;
    }
    void queueEncounterSave(row).then(() => {
      persist({ cloud: false });
      setNoteSaveState(row);
    }).catch((error) => {
      setNoteSaveState(row, "device");
      showToast(error.message || "The note could not be verified in BHW Cloud. Your device copy remains available.", 9000);
    });
  };
  $("dNote").oninput = () => {
    const nextNote = $("dNote").value;
    if (row.note !== nextNote) {
      row.clinicalAudit = normalizeClinicalAudit(null);
      reports.delete(row.id);
    }
    if (!noteBeforeEdit.has(row.id)) noteBeforeEdit.set(row.id, row.note);
    if (row.note !== nextNote && row.providerApproved) {
      row.providerApproved = false;
      row.charmDraftSaved = false;
      row.status = WORKFLOW_STATUS.DRAFT_RECEIVED;
    }
    row.note = nextNote;
    noteEditingIds.add(row.id);
    setNoteSaveState(row);
    clearTimeout(noteAutosaveTimers.get(row.id));
    noteAutosaveTimers.set(row.id, setTimeout(autosaveNote, 900));
  };
  $("dNote").onblur = () => {
    if (noteEditingIds.has(row.id)) autosaveNote();
  };

  // Source-only packets and builder edits need the same save protection as notes.
  const sourceAndBuilderChanged = (event) => {
    if (event.target.id === "dTranscript" && row.noteBuilderInput) row.noteBuilderInput.transcriptReviewed = false;
    sync(row);
    row.providerApproved = false;
    row.charmDraftSaved = false;
    row.clinicalAudit = normalizeClinicalAudit(null);
    reports.delete(row.id);
    noteEditingIds.add(row.id);
    persist({ cloud: false });
    setNoteSaveState(row);
    clearTimeout(noteAutosaveTimers.get(row.id));
    noteAutosaveTimers.set(row.id, setTimeout(autosaveNote, 900));
  };
  document.querySelectorAll('#detail [id^="nb"]:not(#nbWarningsResolved), #dTranscript, #dPrimaryTemplate, #dAwvType, #dModuleGrid input').forEach((input) => {
    if (!["INPUT", "TEXTAREA", "SELECT"].includes(input.tagName)) return;
    input.addEventListener(input.type === "checkbox" || input.tagName === "SELECT" ? "change" : "input", sourceAndBuilderChanged);
    input.addEventListener("blur", () => { if (noteEditingIds.has(row.id)) autosaveNote(); });
  });

  if ($("nbWarningsResolved")) $("nbWarningsResolved").onchange = () => {
    row.noteDraftMeta = { ...(row.noteDraftMeta || {}), warningsResolved: $("nbWarningsResolved").checked };
    row.providerApproved = false;
    row.charmDraftSaved = false;
    log(row, $("nbWarningsResolved").checked
      ? "Provider confirmed structured-note warnings were reviewed and addressed"
      : "Structured-note warning review confirmation was removed");
    persist();
    render();
  };

  $("generateNote").onclick = async () => {
    if (structuringId || analyzingId || approvalPendingId) return;
    if (row.providerApproved || row.charmDraftSaved) {
      showToast("Remove the existing approval before generating a replacement draft.");
      return;
    }
    processingErrors.delete(row.id);
    row.notePlan = notePlanFromDetail(row);
    row.noteBuilderInput = builderInputFromDetail(row);
    row.sourceTranscript = $("dTranscript").value.trim();
    if (!row.sourceTranscript) {
      showToast("Paste or enter the source transcription before generating the structured note.");
      openSection(row, "source");
      $("dTranscript").focus();
      return;
    }
    if (!cloudClient) {
      showToast("The protected Google Cloud note organizer is not connected. Wait for Google Cloud synced, then try again.");
      return;
    }
    const draftSource = row.sourceTranscript;
    row.noteBuilderInput.transcriptReviewed = false;
    structuringId = row.id;
    render();
    try {
      await queueEncounterSave(row, "generate");
      const extraction = await cloudClient.structureNote(row);
      if (row.sourceTranscript.trim() !== draftSource) {
        throw new Error("The source transcription changed during drafting. Generate the draft again.");
      }
      row.noteBuilderInput = {
        ...(extraction.noteBuilderInput || {}),
        transcriptReviewed: false,
      };
      const warnings = Array.isArray(extraction.warnings) ? extraction.warnings : [];
      const result = composeReviewedNote(row, {
        generator: "BHW Protected Structured Note Organizer",
        extractedAt: extraction.extractedAt || new Date().toISOString(),
        model: extraction.model || "",
        sourceNoteHash: extraction.sourceNoteHash || "",
        warnings,
        sourceEvidence: Array.isArray(extraction.sourceEvidence) ? extraction.sourceEvidence : [],
        warningsResolved: false,
      });
      log(row, `Protected source organized into a ${PRIMARY_NOTE_TEMPLATES[row.notePlan.primaryTemplate].label} draft; ${warnings.length} warning${warnings.length === 1 ? "" : "s"} require provider review`);
      persist({ cloud: false });
      try {
        await queueEncounterSave(row);
      } catch {
        const message = "Draft created in this tab. BHW Cloud could not verify the save. Reconnect and run the analysis to retry.";
        processingErrors.set(row.id, message);
        showToast(message, 9000);
        return;
      }
      // Refresh the editors before analysis synchronizes the current packet.
      render();
      await runEncounterAnalysis(row);
    } catch (error) {
      processingErrors.set(row.id, error.message || "The protected note organizer could not complete. No note was replaced.");
      log(row, "Protected structured-note generation did not complete; no note was replaced");
      showToast(error.message || "The protected note organizer could not complete. No note was replaced.", 9000);
    } finally {
      structuringId = "";
      persist({ cloud: false });
      render();
    }
  };

  $("rebuildNote").onclick = async () => {
    if (structuringId || analyzingId || approvalPendingId) return;
    row.notePlan = notePlanFromDetail(row);
    row.noteBuilderInput = builderInputFromDetail(row);
    row.sourceTranscript = $("dTranscript").value.trim();
    row.noteBuilderInput.transcriptReviewed = false;
    const result = composeReviewedNote(row);
    log(row, "Structured note draft rebuilt from entered fields without rerunning source extraction");
    persist({ cloud: false });
    render();
    let saveWarning = "";
    try {
      await queueEncounterSave(row);
      persist({ cloud: false });
    } catch {
      saveWarning = " BHW Cloud could not verify the note save. The draft is available in this tab.";
    }
    const summaryMessage = result.missing.length
      ? `Draft rebuilt. ${result.missing.length} required element${result.missing.length === 1 ? "" : "s"} still need documentation.`
      : "Draft rebuilt from the entered fields. Run the full clinical audit next.";
    showToast(summaryMessage + saveWarning, saveWarning ? 9000 : 6500);
  };

  $("pasteFreed").onclick = async () => {
    // The pasted source, and the Generate button that comes next, are in these two.
    openSection(row, "source");
    openSection(row, "builder");
    try {
      const note = await navigator.clipboard.readText();
      if (!note.trim()) throw new Error("The clipboard is empty.");
      $("dTranscript").value = note;
      if (row.noteBuilderInput) row.noteBuilderInput.transcriptReviewed = false;
      sync(row);
      row.providerApproved = false;
      row.charmDraftSaved = false;
      row.clinicalAudit = normalizeClinicalAudit(null);
      row.status = WORKFLOW_STATUS.DRAFT_RECEIVED;
      reports.delete(row.id);
      log(row, "Source transcription or clinical draft pasted into the encounter packet");
      persist();
      render();
      showToast("Source material loaded. Review it, select the note template and modules, then choose Generate draft + audit.");
    } catch (error) {
      showToast(error.message || "Clipboard access was blocked. Click in the note box and press Ctrl+V.");
    }
  };

  $("analyze").onclick = () => runEncounterAnalysis(row, {
    preserveResolvedAudit: normalizeClinicalAudit(row.clinicalAudit).status !== "not_run",
  });

  $("savePacket").onclick = async () => {
    const button = $("savePacket");
    clearTimeout(noteAutosaveTimers.get(row.id));
    noteAutosaveTimers.delete(row.id);
    noteEditingIds.delete(row.id);
    const changed = sync(row);
    log(row, changed ? "Encounter packet updated; approval rechecked" : "Encounter packet updated");
    persist({ cloud: false });
    if (!cloudClient) {
      render();
      setNoteSaveState(row, "device");
      showToast("Saved on this device only. BHW Cloud is not connected.");
      return;
    }
    button.disabled = true;
    button.textContent = "Saving…";
    cloudPendingIds.add(row.id);
    setNoteSaveState(row);
    try {
      const saved = await queueEncounterSave(row);
      persist({ cloud: false });
      render();
      showToast(`Saved to BHW Cloud and verified at ${new Date(saved.updatedAt || Date.now()).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      render();
      setNoteSaveState(row, "device");
      showToast(error.message || "The note could not be verified in BHW Cloud. Your device copy remains available.", 9000);
    }
  };

  $("dStatus").onchange = (event) => {
    row.status = event.target.value;
    log(row, `Status changed to ${STATUS_LABELS[row.status]}`);
    persist();
    render();
  };

  document.querySelectorAll(".coding-decision").forEach((button) => {
    button.onclick = () => {
      const card = button.closest(".coding-clarification");
      const recommendation = row.codingRecommendations.find((item) => item.id === card?.dataset.recommendationId);
      const decision = button.dataset.decision;
      const providerResponse = card?.querySelector(".coding-response")?.value || "";
      const approvedAddendum = card?.querySelector(".coding-addendum")?.value || "";
      if (decision === "occurred" && !approvedAddendum.trim()) {
        showToast("Enter the exact fact you can personally confirm occurred. A coding question cannot become chart documentation by itself.");
        card?.querySelector(".coding-addendum")?.focus();
        return;
      }
      if (decision === "already_documented" && !providerResponse.trim()) {
        showToast("Enter where the supporting fact is already documented so it can be verified on rerun.");
        card?.querySelector(".coding-response")?.focus();
        return;
      }
      if (!resolveCodingClarification(recommendation, card.dataset.clarificationId, decision, { providerResponse, approvedAddendum })) return;
      row.providerApproved = false;
      row.charmDraftSaved = false;
      row.status = WORKFLOW_STATUS.CODING_REVIEW;
      log(row, `Coding clarification ${card.dataset.clarificationId} marked ${decision.replaceAll("_", " ")}`);
      persist();
      render();
    };
  });

  document.querySelectorAll(".apply-code").forEach((button) => {
    button.onclick = () => {
      const recommendation = row.codingRecommendations.find((item) => item.id === button.dataset.recommendationId);
      if (!recommendation || !applyCodingOpportunity(row, recommendation)) return;
      row.providerApproved = false;
      row.charmDraftSaved = false;
      row.status = WORKFLOW_STATUS.CODING_REVIEW;
      refreshEncounterIntelligence(row);
      log(row, `${recommendation.code} coding recommendation applied to the editable encounter fields; provider approval required`);
      persist();
      render();
      showToast(`${recommendation.code} added to the editable fields. Review the evidence and approve before Charm entry.`);
    };
  });

  document.querySelectorAll(".dismiss-code").forEach((button) => {
    button.onclick = () => {
      const recommendation = row.codingRecommendations.find((item) => item.id === button.dataset.recommendationId);
      if (!recommendation) return;
      recommendation.status = "dismissed";
      recommendation.decidedAt = new Date().toISOString();
      log(row, `${recommendation.code} coding recommendation dismissed`);
      const stillPending = row.codingRecommendations.some((item) => item.status === "pending");
      if (!stillPending && row.status === WORKFLOW_STATUS.CODING_REVIEW) row.status = WORKFLOW_STATUS.READY_FOR_PROVIDER;
      persist();
      render();
    };
  });

  wirePriorAuths($("detail"), row);

  document.querySelectorAll(".task-toggle").forEach((checkbox) => {
    checkbox.onchange = () => {
      const task = row.tasks.find((item) => item.id === checkbox.dataset.taskId);
      if (!task) return;
      if (checkbox.checked && task.type === "medication_authorization") {
        const epaCases = startedPriorAuths(row.medicationEpaCases).filter((item) => priorAuthKind(item) === "medication");
        if (epaCases.length && !epaCases.every(isMedicationEpaCaseComplete)) {
          checkbox.checked = false;
          showToast("Keep this task open until every medication PA case is approved, confirmed not required, or closed with its tracked outcome.");
          return;
        }
        const handoff = row.documents.find((item) => item.id === task.documentId);
        if (!epaCases.length && (!handoff || handoff.status === "draft")) {
          checkbox.checked = false;
          showToast("Review the medication PA packet and use Ready for MA/front desk before completing this task.");
          return;
        }
      }
      task.status = checkbox.checked ? "complete" : "open";
      task.completedAt = checkbox.checked ? new Date().toISOString() : "";
      if (row.charmDraftSaved) row.status = row.tasks.every((item) => item.status === "complete") ? WORKFLOW_STATUS.CLOSED : WORKFLOW_STATUS.DOWNSTREAM_PENDING;
      log(row, `${task.title} task marked ${task.status}`);
      persist();
      render();
    };
  });

  const saveDocument = (button, status) => {
    const documentItem = row.documents.find((item) => item.id === button.dataset.documentId);
    const content = button.closest(".document-card")?.querySelector(".document-content")?.value;
    if (!documentItem || typeof content !== "string") return;
    if (documentItem.type === "medication_authorization" && status === "ready") {
      const validation = validateMedicationAuthorizationHandoff(content);
      if (!validation.valid) {
        showToast(validation.reasons.join(" "));
        return;
      }
    }
    if (documentItem.type === "medication_authorization" && status === "complete") {
      const epaCases = startedPriorAuths(row.medicationEpaCases).filter((item) => priorAuthKind(item) === "medication");
      if (epaCases.length && !epaCases.every(isMedicationEpaCaseComplete)) {
        showToast("The handoff can be marked ready now, but it stays open until the external PA outcome is tracked in the workbench.");
        return;
      }
    }
    const changed = documentItem.content !== content || documentItem.status !== status;
    documentItem.content = content;
    documentItem.status = status;
    documentItem.updatedAt = new Date().toISOString();
    if (changed && row.providerApproved) {
      row.providerApproved = false;
      row.charmDraftSaved = false;
      row.status = WORKFLOW_STATUS.READY_FOR_PROVIDER;
    }
    if (status === "complete") {
      const task = row.tasks.find((item) => item.documentId === documentItem.id);
      if (task) {
        task.status = "complete";
        task.completedAt = new Date().toISOString();
      }
      if (row.charmDraftSaved) row.status = row.tasks.every((item) => item.status === "complete") ? WORKFLOW_STATUS.CLOSED : WORKFLOW_STATUS.DOWNSTREAM_PENDING;
    }
    log(row, `${documentItem.title} saved as ${status}`);
    persist();
    render();
    showToast(`${documentItem.title} saved in the encounter packet.`);
  };

  document.querySelectorAll(".document-save").forEach((button) => { button.onclick = () => saveDocument(button, "draft"); });
  document.querySelectorAll(".document-ready").forEach((button) => { button.onclick = () => saveDocument(button, "ready"); });
  document.querySelectorAll(".document-complete").forEach((button) => { button.onclick = () => saveDocument(button, "complete"); });
  document.querySelectorAll(".document-download").forEach((button) => {
    button.onclick = () => {
      const documentItem = row.documents.find((item) => item.id === button.dataset.documentId);
      const content = button.closest(".document-card")?.querySelector(".document-content")?.value;
      if (!documentItem || typeof content !== "string") return;
      documentItem.content = content;
      documentItem.updatedAt = new Date().toISOString();
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `${row.id}-${documentItem.type}-draft.txt`.replace(/[^a-z0-9._-]+/gi, "-");
      link.click();
      URL.revokeObjectURL(link.href);
      log(row, `${documentItem.title} downloaded for supervised use`);
      persist();
    };
  });

  $("providerApproved").onchange = async () => {
    if (!documentationProvider || approvalPendingId || structuringId || analyzingId) return;
    const wantsApproval = $("providerApproved").checked;
    sync(row);
    const auditSummary = clinicalAuditSummary(row.clinicalAudit);
    const unresolvedSourceWarnings = (row.noteDraftMeta?.warnings || []).length && !row.noteDraftMeta?.warningsResolved;
    if ($("providerApproved").checked && unresolvedSourceWarnings) {
      row.providerApproved = false;
      showToast("Review and address every structured-note source warning before approving Charm entry.");
    } else if ($("providerApproved").checked && auditSummary.status === "not_run") {
      row.providerApproved = false;
      showToast("Run the Required Changes clinical audit before approving Charm entry.");
    } else if ($("providerApproved").checked && auditSummary.blocking) {
      row.providerApproved = false;
      showToast(`Resolve the ${auditSummary.blocking} pending Critical/High clinical audit finding${auditSummary.blocking === 1 ? "" : "s"} before approving Charm entry.`);
    } else if ($("providerApproved").checked && (!row.note.trim() || !row.codes.length)) {
      row.providerApproved = false;
      showToast("An approved note and at least one approved CPT/HCPCS code are required.");
    } else if (!wantsApproval) {
      row.providerApproved = false;
      row.noteBuilderInput.transcriptReviewed = false;
      row.charmDraftSaved = false;
      row.status = WORKFLOW_STATUS.READY_FOR_PROVIDER;
      log(row, "Provider approval removed");
    } else if (!cloudClient) {
      showToast("Connect to BHW Cloud before confirming provider review.");
    } else {
      const candidate = { ...row, providerApproved: true };
      const gate = canQueueCharmEntry(candidate);
      if (!gate.allowed) {
        showToast(gate.reasons.join(" "));
      } else {
        approvalPendingId = row.id;
        row.providerApproved = true;
        row.charmDraftSaved = false;
        row.status = WORKFLOW_STATUS.APPROVED_FOR_ENTRY;
        render();
        try {
          await queueEncounterSave(row, "confirm-review");
          showToast("Provider review saved and verified for this packet.");
          persist({ cloud: false });
        } catch (error) {
          row.providerApproved = false;
          row.noteBuilderInput.transcriptReviewed = false;
          row.status = WORKFLOW_STATUS.READY_FOR_PROVIDER;
          showToast(error.message || "Provider review could not be verified. Refresh before retrying.");
          persist({ cloud: false });
        } finally {
          approvalPendingId = "";
          render();
        }
        return;
      }
    }
    persist();
    render();
  };

  $("copyApprovedNote").onclick = async () => {
    sync(row);
    if (!charmEntryGate(row).allowed) {
      persist();
      render();
      showToast("Clinical content changed. Review and approve it again before copying.");
      return;
    }
    await copyText(row.note, "Approved note copied. Paste it only into the matched Charm encounter.");
    log(row, "Approved note copied for supervised Charm entry");
    persist();
  };

  $("copyCharm").onclick = async () => {
    sync(row);
    const gate = charmEntryGate(row);
    const result = gate.allowed ? buildCharmPacket(row) : { ok: false, reasons: gate.reasons };
    if (!result.ok) {
      persist();
      render();
      showToast(result.reasons.join(" "));
      return;
    }
    if (await copyText(JSON.stringify(result.packet, null, 2), "Approved Charm packet copied. Open the matched Charm encounter and the BHW bridge.")) {
      row.status = WORKFLOW_STATUS.APPROVED_FOR_ENTRY;
      log(row, "Approved Charm packet copied to the supervised draft bridge");
      persist();
      renderQueue();
    }
  };

  $("markCharmSaved").onclick = () => {
    sync(row);
    if (!charmEntryGate(row).allowed) { persist(); render(); return; }
    if (!confirm("Confirm that you personally reviewed the matched Charm encounter and saved the draft without signing or submitting it.")) return;
    row.charmDraftSaved = true;
    row.status = WORKFLOW_STATUS.CHARM_DRAFT_SAVED;
    log(row, "Provider confirmed the reviewed draft was saved in CharmHealth");
    persist();
    render();
  };

  $("closeEncounter").onclick = () => {
    const openTasks = row.tasks.filter((task) => task.status !== "complete");
    row.status = openTasks.length ? WORKFLOW_STATUS.DOWNSTREAM_PENDING : WORKFLOW_STATUS.CLOSED;
    log(row, openTasks.length
      ? `Documentation closed after Charm draft verification; ${openTasks.length} downstream task${openTasks.length === 1 ? " remains" : "s remain"}`
      : "Encounter workflow closed after Charm draft verification");
    persist();
    render();
  };

  $("deleteEncounter").onclick = async () => {
    const priorAuths = startedPriorAuths(row.medicationEpaCases).length;
    if (!confirm(`Remove ${row.id} from this browser's operational queue? This does not alter Freed or CharmHealth.${priorAuths ? ` It also removes the ${priorAuths} prior authorization${priorAuths === 1 ? "" : "s"} saved with it.` : ""}`)) return;
    rows = rows.filter((candidate) => candidate.id !== row.id);
    if (cloudClient) {
      try { await cloudClient.remove(row.id); }
      catch (error) { setCloudState("error"); showToast(error.message || "The cloud copy could not be removed."); }
    }
    reports.delete(row.id);
    selected = rows[0]?.id || null;
    persist();
    render();
    showToast("Encounter removed from this browser queue.");
  };
}

function updateClock() {
  $("clock").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + " · monitoring";
}

function checkAlerts() {
  const previous = readJson(localStorage, ALERTS_KEY, {});
  let changed = false;
  rows.forEach((row) => {
    const urgency = urgencyFor(row);
    const transition = alertTransition(row, previous[row.id] || "ontrack");
    if (transition) {
      const message = `${row.id}: ${transition.label}. Current owner: ${row.owner}.`;
      showToast(message, 9000);
      if ("Notification" in window && Notification.permission === "granted") {
        new Notification("BHW 24-hour chart alert", { body: message, tag: `bhw-${row.id}-${transition.level}` });
      }
    }
    if (previous[row.id] !== urgency.level) {
      previous[row.id] = urgency.level;
      changed = true;
    }
  });
  if (changed) storageSet(localStorage, ALERTS_KEY, JSON.stringify(previous));
}

function render() {
  renderKpis();
  renderQueue();
  renderDetail();
  renderPriorAuthList();
  renderPriorAuthDetail();
  showPageView();
  updateClock();
}

function tick() {
  renderKpis();
  renderQueue();
  renderPriorAuthList();
  updateClock();
  checkAlerts();
}

let registryRefresh = null;

// Refresh the current Registry each time the New encounter window opens. The
// window opens right away; a failed refresh keeps the last good list.
function refreshPatientRegistry() {
  if (!cloudClient) return Promise.resolve();
  if (!registryRefresh) {
    registryRefresh = listPatientsWithRetry(cloudClient)
      .then((list) => {
        patients = list;
        registryReady = true;
        renderPatientOptions();
      })
      .catch(() => { if (!patients.length) registryReady = false; })
      .finally(() => {
        registryRefresh = null;
        if ($("modal").classList.contains("on")) renderEncounterIdNotice();
      });
  }
  return registryRefresh;
}

function renderEncounterIdNotice() {
  const automaticIdsReady = Boolean(cloudClient);
  $("encounterIdNotice").innerHTML = registryReady
    ? "<b>The Encounter ID is assigned automatically by Google Cloud.</b> Select the verified BHW Patient ID for clinical work. Use reserved ID <b>BHW0000</b> only for the de-identified synthetic role-play pilot; it never links to the Patient Registry."
    : automaticIdsReady
      ? (registryRefresh
        ? "<b>The Encounter ID is assigned automatically by Google Cloud.</b> Loading the Patient Registry list. You can type the BHW Patient ID now; Google Cloud checks it against the Patient Registry when the packet is created."
        : "<b>The Encounter ID is assigned automatically by Google Cloud.</b> The Patient Registry list did not load, so names and coverage will not fill in. Type the BHW Patient ID; Google Cloud checks it against the Patient Registry when the packet is created.")
      : "<b>Google Cloud is not connected, so a new Encounter ID cannot be reserved safely.</b> You may enter an existing Encounter ID only for temporary or migration work.";
}

async function openEncounterModal() {
  if (structuringId || analyzingId) { showToast("Wait for this encounter's processing to finish before adding a visit."); return; }
  $("modal").classList.add("on");
  const automaticIdsReady = Boolean(cloudClient);
  resetCreationKey(encounterCreation);
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  $("mCompleted").value = date.toISOString().slice(0, 16);
  const pendingPatientId = storageGet(sessionStorage, PENDING_PATIENT_KEY, "");
  if (pendingPatientId) {
    $("mPatient").value = pendingPatientId;
    try { sessionStorage.removeItem(PENDING_PATIENT_KEY); } catch { /* session storage may be unavailable */ }
  }
  $("mId").readOnly = automaticIdsReady;
  $("mId").value = "";
  $("mId").placeholder = automaticIdsReady ? "Assigned when saved" : "ENC-YYYY-####";
  $("mPrimary").value = "established_office";
  $("mModules").querySelectorAll("input[data-note-module]").forEach((input) => { input.checked = false; });
  refreshPatientRegistry();
  renderEncounterIdNotice();
  $("mPatient").focus();
}

function renderPatientOptions() {
  const options = patients.map((patient) => {
    const lastName = [patient.legalLastName, patient.nameSuffix].filter(Boolean).join(" ");
    const name = [lastName, patient.legalFirstName].filter(Boolean).join(", ");
    return `<option value="${esc(patient.bhwPatientId)}" label="${esc(name || patient.bhwPatientId)}"></option>`;
  }).join("");
  $("patientOptions").innerHTML = options;
}

function renderNotePlanOptions() {
  $("mPrimary").innerHTML = templateOptions("established_office");
  $("mModules").innerHTML = moduleOptions([]);
}

document.querySelectorAll(".filter").forEach((button) => {
  button.onclick = () => {
    document.querySelectorAll(".filter").forEach((candidate) => candidate.classList.remove("on"));
    button.classList.add("on");
    filter = button.dataset.filter;
    renderQueue();
  };
});

$("theme").onclick = () => {
  const dark = document.documentElement.dataset.theme === "dark";
  document.documentElement.dataset.theme = dark ? "light" : "dark";
  storageSet(localStorage, THEME_KEY, dark ? "light" : "dark");
};

if (storageGet(localStorage, THEME_KEY) === "dark") document.documentElement.dataset.theme = "dark";

$("alerts").onclick = async () => {
  if (!("Notification" in window)) {
    showToast("This browser does not support desktop notifications. The dashboard alerts will still work while it is open.");
    return;
  }
  const permission = await Notification.requestPermission();
  $("alerts").textContent = permission === "granted" ? "Alerts enabled" : "Alerts blocked";
  showToast(permission === "granted" ? "Desktop 12-, 20-, and 24-hour alerts are enabled." : "Desktop alerts were not enabled. Dashboard urgency badges will continue working.");
};

if ("Notification" in window && Notification.permission === "granted") $("alerts").textContent = "Alerts enabled";

$("viewQueue").onclick = () => setPageView("queue");
$("viewPriorAuth").onclick = () => setPageView("prior-auth");
$("paPatient").onchange = () => renderPriorAuthVisits();
$("paVisit").onchange = () => renderPriorAuthPreview($("paVisit").value);
$("paCreate").onclick = createPriorAuth;
$("paKind").innerHTML = optionList(PRIOR_AUTH_KINDS, "medication");
window.addEventListener("hashchange", () => {
  pageView = location.hash === "#prior-auth" ? "prior-auth" : "queue";
  render();
});

$("newEncounter").onclick = openEncounterModal;
$("cancel").onclick = () => $("modal").classList.remove("on");
$("create").onclick = async () => {
  const button = $("create");
  const bhwPatientId = $("mPatient").value.trim().toUpperCase();
  const permission = createPermission({ bhwPatientId, cloudReady: Boolean(cloudClient), registryReady, patients });
  if (!permission.ok) {
    showToast(permission.message);
    $("mPatient").focus();
    return;
  }
  const completedAt = new Date($("mCompleted").value);
  if (!Number.isFinite(completedAt.getTime())) {
    showToast("Enter the visit completion date and time.");
    return;
  }
  const selectedPatient = patients.find((patient) => patient.bhwPatientId === bhwPatientId);
  const draft = {
    bhwPatientId,
    provider: $("mProvider").value.trim() || "Amaris",
    owner: currentOwnerIdentity,
    completedAt: completedAt.toISOString(),
    payer: $("mPayer").value,
    coverage: {
      payer: $("mPayer").value || selectedPatient?.primaryPayer || "",
      planName: selectedPatient?.insurancePlanName || selectedPatient?.primaryPayer || $("mPayer").value || "",
      pbm: selectedPatient?.pbm || "",
      memberId: selectedPatient?.memberId || "",
    },
    visitType: PRIMARY_NOTE_TEMPLATES[$("mPrimary").value]?.label || "Established Office Visit",
    notePlan: normalizeNotePlan({
      primaryTemplate: $("mPrimary").value,
      modules: selectedModules($("mModules")),
    }),
    codes: [],
    auditTrail: [{ at: new Date().toISOString(), text: "Encounter packet created; awaiting Freed draft" }],
  };
  let packet;
  let assignedAutomatically = false;
  button.disabled = true;
  try {
    if (cloudClient) {
      const created = await cloudClient.create(draft, creationKeyFor(encounterCreation, draft));
      packet = buildEncounterPacket(created);
      assignedAutomatically = true;
    } else {
      const id = $("mId").value.trim().toUpperCase();
      if (!/^ENC-\d{4}-\d{4}$/.test(id)) {
        showToast("Enter an existing Encounter ID in the ENC-YYYY-#### format.");
        $("mId").focus();
        return;
      }
      if (rows.some((row) => row.id.toLowerCase() === id.toLowerCase())) {
        showToast("That encounter ID is already in the queue.");
        return;
      }
      packet = buildEncounterPacket({ ...draft, id, encounterId: id });
    }
  } catch (error) {
    showToast(error.message || "The encounter could not be created.");
    return;
  } finally {
    button.disabled = false;
  }
  resetCreationKey(encounterCreation);
  rows.unshift(packet);
  if (assignedAutomatically) rememberCloudVersion(packet);
  selected = packet.id;
  $("mPatient").value = "";
  $("mId").value = "";
  $("modal").classList.remove("on");
  persist();
  render();
  showToast(`${packet.id} ${assignedAutomatically ? "created automatically" : "added"}. Copy the note in Freed, then choose Paste from Freed.`);
};

window.addEventListener("beforeunload", persist);
renderNotePlanOptions();
render();
checkAlerts();
setInterval(tick, 60000);

async function initializeCloudQueue() {
  setCloudState("connecting");
  try {
    const client = await createEncounterCloudClient();
    if (!client) {
      setCloudState("browser");
      return;
    }
    const remoteRows = await client.list();
    cloudClient = client;
    try {
      patients = await listPatientsWithRetry(client);
      registryReady = true;
    } catch {
      patients = [];
      registryReady = false;
    }
    renderPatientOptions();
    if (remoteRows.length) {
      rows = remoteRows.map((row) => {
        const patient = patients.find((item) => item.bhwPatientId === row.bhwPatientId);
        const registryCoverage = patient ? Object.fromEntries(Object.entries({
          payer: patient.primaryPayer || row.payer || "",
          planName: patient.insurancePlanName || patient.primaryPayer || "",
          pbm: patient.pbm || "",
          memberId: patient.memberId || "",
        }).filter(([, value]) => String(value || "").trim())) : {};
        return buildEncounterPacket({ ...row, coverage: { ...(row.coverage || {}), ...registryCoverage } });
      });
      rows.forEach(rememberCloudVersion);
      selected = rows.some((row) => row.id === selected) ? selected : (rows[0]?.id || null);
    } else if (rows.length) {
      await flushDirtyEncounters();
    }
    setCloudState("connected");
    persist();
    render();
  } catch (error) {
    setCloudState("error");
    showToast(error.message || "Google Cloud sync is not available. The temporary browser queue is still working.");
  }
}

initializeCloudQueue();
