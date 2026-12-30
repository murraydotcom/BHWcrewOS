import { showPaperwork } from "../patient-paperwork.mjs";
import { createInsurancePanel } from "./insurance-check-panel.mjs";
import { createInsuranceToConfirm } from "./insurance-to-confirm.mjs";
import { createPatientRegistryClient } from "./patient-registry-client.mjs";
import {
  COVERAGE_ORDERS,
  COVERAGE_STATUSES,
  INSURANCE_TYPES,
  INSURANCE_TYPE_LABELS,
  MSP_REASONS,
  MSP_REASON_LABELS,
  PAYER_DIRECTORY,
  coverageSlotsForPatient,
  hasCoverageIdentity,
  insuranceEditorLimitMessage,
  insuranceReviewFlags,
  insuranceStorageForPatient,
  insuranceValidationMessage,
  medicareMbiForPatient,
  payerDirectoryEntry,
} from "../shared/patient-coverage.mjs";
import {
  coverageOrderFromFilename,
  insuranceUpdateMatches,
  parseInsuranceReport,
  prepareInsuranceUpdates,
} from "./patient-insurance-import.mjs";
import { showCrewToast } from "../shared/crew-toast.mjs";

const THEME_KEY = "bhw_provider_theme_v1";
const PENDING_PATIENT_KEY = "bhw_pending_encounter_patient_v1";
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? "").replace(/[&<>\"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[character]));
const STATUS_OPTIONS = ["active", "prospective", "inactive", "transferred", "deceased"];
const CONSENT_SOURCES = ["previsit-form", "new-patient-packet"];
const PORTAL_ACCESS_STATUSES = ["not-invited", "approved", "invited", "active", "paused", "revoked"];
const isProofPreview = location.hostname === "deploy-preview-263--bhwcrewos.netlify.app";
const PROOF_PREVIEW_PATIENT = {
  bhwPatientId: "BHW0000",
  legalFirstName: "Synthetic",
  legalLastName: "Patient",
  dateOfBirth: "",
  patientStatus: "active",
  coverageStatus: "needs-review",
};

let client = null;
let patients = [];
// Front Desk links here with the patient it has open.
let selectedId = /^(?:BHW\d{4}|TMP-[\d-]+)$/.exec(new URLSearchParams(location.search).get("patient") || "")?.[0] || "";
let registryFormDirty = false;
let paperworkTicked = false; // forms ticked but not saved yet
let registryRefreshPromise = null;
let registryLoaded = false;
let insuranceImportPlan = null;
let insuranceImportRunning = false;
const showInsuranceChecks = createInsurancePanel({
  client: { list: (id) => client.insuranceChecks("list", { patientId: id }), pdf: (checkId) => client.insuranceChecks("pdf", { checkId }), details: (checkId) => client.insuranceChecks("details", { checkId }), answer: async (checkId, answer) => { const saved = await client.insuranceChecks("decide", { checkId, answer }); void refreshInsuranceToConfirm(); return saved; } },
  mayChange: () => !registryFormDirty, onChanged: () => refreshPatients({ force: true }),
});

const refreshInsuranceToConfirm = createInsuranceToConfirm({
  slot: $("insuranceToConfirm"), load: () => client.insuranceChecks("waiting"),
  open: (id) => {
    if (registryFormDirty) { showToast("Save or discard the changes on the open record first."); return; }
    if (!patients.some((patient) => patient.bhwPatientId === id)) { showToast("Refresh the registry list, then open this patient."); return; }
    selectedId = id; render();
    $("insuranceChecksPanel")?.scrollIntoView({ block: "center" });
  },
});

function showToast(message) {
  showCrewToast($("toast"), message);
}

function field(id, label, value = "", type = "text", options = []) {
  const optionValues = value && options.length && !options.includes(value) ? [value, ...options] : options;
  const control = optionValues.length
    ? `<select id="${id}">${optionValues.map((option) => `<option value="${esc(option)}" ${option === value ? "selected" : ""}>${esc(option)}</option>`).join("")}</select>`
    : `<input id="${id}" type="${type}" value="${esc(value)}">`;
  return `<div class="field"><label>${esc(label)}</label>${control}</div>`;
}

function labeledSelect(id, label, value, values, labels) {
  const optionValues = value && !values.includes(value) ? [value, ...values] : values;
  return `<div class="field"><label>${esc(label)}</label><select id="${id}">${optionValues.map((option) => `<option value="${esc(option)}" ${option === value ? "selected" : ""}>${esc(labels[option] || option || "Not selected")}</option>`).join("")}</select></div>`;
}

const PAYER_DIRECTORY_OPTIONS = PAYER_DIRECTORY.flatMap((entry) => [entry.name, ...(entry.aliases || [])]
  .map((name) => ({ name, insuranceType: entry.insuranceType })))
  .sort((left, right) => `${left.insuranceType} ${left.name}`.localeCompare(`${right.insuranceType} ${right.name}`));

const NAMED_PAYER_DIRECTORY = PAYER_DIRECTORY
  .filter((entry) => entry.insuranceType && !entry.generic)
  .sort((left, right) => `${left.insuranceType} ${left.name}`.localeCompare(`${right.insuranceType} ${right.name}`));

function payerDirectoryStatus(value) {
  const entry = payerDirectoryEntry(value);
  if (!value) return "Choose a payer from the directory or enter the exact payer name.";
  if (!entry) return "Not in the payer directory. Select the classification after verifying the plan.";
  if (entry.generic) return "Generic Medicaid label only. Verify and choose the patient's actual MCO or payer name.";
  if (!entry.insuranceType) return "Carrier name only; the plan classification still needs review.";
  return `Directory classification: ${INSURANCE_TYPE_LABELS[entry.insuranceType]}.`;
}

function namedPayerOptions(insuranceType, payerName = "") {
  const current = payerDirectoryEntry(payerName);
  const selectedName = current && !current.generic ? current.name : "";
  const entries = insuranceType ? NAMED_PAYER_DIRECTORY.filter((entry) => entry.insuranceType === insuranceType) : NAMED_PAYER_DIRECTORY;
  const placeholder = insuranceType
    ? `Select a named ${INSURANCE_TYPE_LABELS[insuranceType] || "insurance"} payer`
    : "Select a classification first, or browse all named payers";
  if (insuranceType) {
    return `<option value="">${esc(placeholder)}</option>${entries.map((entry) => `<option value="${esc(entry.name)}" ${entry.name === selectedName ? "selected" : ""}>${esc(entry.name)}</option>`).join("")}`;
  }
  const groups = INSURANCE_TYPES.filter(Boolean).map((type) => {
    const groupEntries = entries.filter((entry) => entry.insuranceType === type);
    return groupEntries.length ? `<optgroup label="${esc(INSURANCE_TYPE_LABELS[type])}">${groupEntries.map((entry) => `<option value="${esc(entry.name)}" ${entry.name === selectedName ? "selected" : ""}>${esc(entry.name)}</option>`).join("")}</optgroup>` : "";
  }).join("");
  return `<option value="">${esc(placeholder)}</option>${groups}`;
}

function namedPayerField(id, insuranceType, payerName) {
  return `<div class="field"><label>Named payer directory</label><select id="${id}DirectoryChoice">${namedPayerOptions(insuranceType, payerName)}</select><div class="coverage-help">Choose the verified payer to copy its exact name and classification. Keep the product-specific name in “Plan / program name.”</div></div>`;
}

function payerField(id, value = "", required = false) {
  const listId = `${id}Directory`;
  const options = PAYER_DIRECTORY_OPTIONS.map((option) => `<option value="${esc(option.name)}" label="${esc(INSURANCE_TYPE_LABELS[option.insuranceType] || "Classification required")}"></option>`).join("");
  return `<div class="field"><label>${required ? "Actual primary insurance / payer name *" : "Insurance / payer name"}</label><input id="${id}" type="text" value="${esc(value)}" list="${listId}" autocomplete="off" ${required ? 'required aria-required="true"' : ""}><datalist id="${listId}">${options}</datalist><div class="coverage-help" id="${id}DirectoryStatus">${esc(payerDirectoryStatus(value))}</div></div>`;
}

function wireInsuranceDirectory(prefix) {
  for (const order of COVERAGE_ORDERS) {
    const key = order[0].toUpperCase() + order.slice(1);
    const payer = $(`${prefix}${key}Payer`);
    const type = $(`${prefix}${key}Type`);
    const status = $(`${prefix}${key}PayerDirectoryStatus`);
    const choice = $(`${prefix}${key}PayerDirectoryChoice`);
    if (!payer || !type || !status || !choice) continue;
    const syncPayer = () => {
      const entry = payerDirectoryEntry(payer.value);
      if (entry?.insuranceType) type.value = entry.insuranceType;
      else if (entry && !entry.insuranceType) type.value = "";
      status.textContent = payerDirectoryStatus(payer.value);
      choice.innerHTML = namedPayerOptions(type.value, payer.value);
    };
    payer.addEventListener("input", syncPayer);
    type.addEventListener("change", () => {
      choice.innerHTML = namedPayerOptions(type.value, payer.value);
      status.textContent = payerDirectoryStatus(payer.value);
    });
    choice.addEventListener("change", () => {
      if (!choice.value) return;
      payer.value = choice.value;
      syncPayer();
    });
  }
}

function coverageCard(patient, prefix, order) {
  const coverage = coverageSlotsForPatient(patient)[order];
  const title = ({ primary: "Primary insurance", secondary: "Secondary insurance", other: "Additional / other insurance" })[order];
  const key = order[0].toUpperCase() + order.slice(1);
  const mspField = order === "secondary"
    ? `${labeledSelect(`${prefix}${key}MspReason`, "Medicare-secondary reason", coverage.medicareSecondaryReason, MSP_REASONS, MSP_REASON_LABELS)}<div class="coverage-help">Complete this only when Original Medicare or Medicare Advantage is secondary. Leave it “Not yet verified” rather than guessing.</div>`
    : "";
  return `<section class="coverage-card" data-coverage-order="${order}"><div class="coverage-card-head"><div><b>${esc(title)}</b><span>${esc(order)}</span></div></div><div class="coverage-grid">${labeledSelect(`${prefix}${key}Type`, "Insurance classification", coverage.insuranceType, INSURANCE_TYPES, INSURANCE_TYPE_LABELS)}${namedPayerField(`${prefix}${key}Payer`, coverage.insuranceType, coverage.payerName)}${payerField(`${prefix}${key}Payer`, coverage.payerName, order === "primary")}${field(`${prefix}${key}Plan`, "Plan / program name", coverage.planName)}${field(`${prefix}${key}Member`, "Member / policy ID", coverage.memberId)}${field(`${prefix}${key}Group`, "Group number", coverage.groupNumber)}${field(`${prefix}${key}PayerId`, "Electronic payer ID", coverage.payerId)}${field(`${prefix}${key}From`, "Effective from", coverage.effectiveFrom, "date")}${field(`${prefix}${key}To`, "Effective to", coverage.effectiveTo, "date")}${labeledSelect(`${prefix}${key}Coverage`, "Coverage status", coverage.coverageStatus, COVERAGE_STATUSES, {})}${mspField}</div></section>`;
}

function insuranceFields(patient, prefix) {
  const flags = insuranceReviewFlags(patient);
  const flagMarkup = flags.length
    ? `<div class="insurance-review"><b>Insurance review needed</b><ul>${flags.map((flag) => `<li>${esc(flag)}</li>`).join("")}</ul></div>`
    : `<div class="insurance-review complete"><b>Insurance structure complete</b><div>No structural insurance gaps are detected. Eligibility still requires payer verification.</div></div>`;
  return `<section class="insurance-section"><div class="insurance-title"><div><h4>Insurance coverage</h4><p>The primary coverage must show the actual insurance or payer name. Store its classification separately; “Commercial,” “Medicaid / MCO,” or “Medicare Advantage” is not the payer name. Use the visible named-payer directory to choose the MCO or Medicare Advantage carrier, then retain the specific product in “Plan / program name.” The MBI is never replaced by a Medicare Advantage plan member ID.</p></div></div><div class="mbi-row">${field(`${prefix}MedicareMbi`, "Medicare Beneficiary Identifier (MBI)", medicareMbiForPatient(patient))}<div class="coverage-help">Enter the patient’s 11-character MBI whenever Medicare is primary or secondary. Leave blank until verified.</div></div>${flagMarkup}<div class="coverage-cards">${COVERAGE_ORDERS.map((order) => coverageCard(patient, prefix, order)).join("")}</div></section>`;
}

function patientFields(patient = {}, prefix = "d", includeId = false) {
  return [
    includeId ? field(`${prefix}Id`, "BHW Patient ID", patient.bhwPatientId || "") : "",
    field(`${prefix}First`, "Legal first name", patient.legalFirstName || ""),
    field(`${prefix}Last`, "Legal last name", patient.legalLastName || ""),
    field(`${prefix}Suffix`, "Suffix", patient.nameSuffix || ""),
    field(`${prefix}Preferred`, "Preferred name", patient.preferredName || ""),
    field(`${prefix}Dob`, "Date of birth", patient.dateOfBirth || "", "date"),
    field(`${prefix}Phone`, "Primary phone", patient.phone || "", "tel"),
    field(`${prefix}Email`, "Email", patient.email || "", "email"),
    field(`${prefix}Status`, "Patient status", patient.patientStatus || "active", "select", STATUS_OPTIONS),
    insuranceFields(patient, prefix),
    field(`${prefix}Referral`, "Referral source", patient.referralSource || ""),
    field(`${prefix}Staff`, "Responsible staff", patient.responsibleStaff || "Operations Manager"),
    field(`${prefix}PcpStaffId`, "Main PCP CrewHQ staff ID", patient.primaryCareProvider?.crewStaffId || ""),
    field(`${prefix}PcpProfileId`, "Main PCP Health Core profile ID", patient.primaryCareProvider?.clinicalStaffProfileId || ""),
    field(`${prefix}PcpName`, "Main PCP name", patient.primaryCareProvider?.name || ""),
    field(`${prefix}PcpCredential`, "Main PCP credential", patient.primaryCareProvider?.credential || ""),
    `<label class="attestation"><input id="${prefix}PcpVerified" type="checkbox"><span><b>Verify this main PCP identity</b><small>Required only when assigning or changing the PCP. Confirm the exact CrewHQ and Health Core identities before saving.</small></span></label>`,
  ].join("");
}

function readCoverage(prefix) {
  const slots = Object.fromEntries(COVERAGE_ORDERS.map((order) => {
    const key = order[0].toUpperCase() + order.slice(1);
    return [order, {
      coverageOrder: order,
      insuranceType: $(`${prefix}${key}Type`).value,
      payerName: $(`${prefix}${key}Payer`).value.trim(),
      planName: $(`${prefix}${key}Plan`).value.trim(),
      memberId: $(`${prefix}${key}Member`).value.trim(),
      groupNumber: $(`${prefix}${key}Group`).value.trim(),
      payerId: $(`${prefix}${key}PayerId`).value.trim(),
      effectiveFrom: $(`${prefix}${key}From`).value,
      effectiveTo: $(`${prefix}${key}To`).value,
      coverageStatus: $(`${prefix}${key}Coverage`).value,
      medicareSecondaryReason: order === "secondary" ? $(`${prefix}${key}MspReason`).value : "",
    }];
  }));
  return insuranceStorageForPatient({}, slots, $(`${prefix}MedicareMbi`).value);
}

function readPatient(prefix, bhwPatientId = "") {
  const insurance = readCoverage(prefix);
  return {
    bhwPatientId: (bhwPatientId || $(`${prefix}Id`)?.value || "").trim().toUpperCase(),
    legalFirstName: $(`${prefix}First`).value.trim(),
    legalLastName: $(`${prefix}Last`).value.trim(),
    nameSuffix: $(`${prefix}Suffix`).value.trim(),
    preferredName: $(`${prefix}Preferred`).value.trim(),
    dateOfBirth: $(`${prefix}Dob`).value,
    phone: $(`${prefix}Phone`).value.trim(),
    email: $(`${prefix}Email`).value.trim(),
    patientStatus: $(`${prefix}Status`).value,
    ...insurance,
    referralSource: $(`${prefix}Referral`).value.trim(),
    responsibleStaff: $(`${prefix}Staff`).value.trim(),
    primaryCareProvider: {
      crewStaffId: $(`${prefix}PcpStaffId`).value.trim(),
      clinicalStaffProfileId: $(`${prefix}PcpProfileId`).value.trim(),
      name: $(`${prefix}PcpName`).value.trim(),
      credential: $(`${prefix}PcpCredential`).value.trim(),
    },
    primaryCareProviderVerificationAttestation: $(`${prefix}PcpVerified`).checked,
    lastVerifiedAt: new Date().toISOString(),
  };
}

function validationMessage(patient) {
  if (!/^BHW\d{4}$/.test(patient.bhwPatientId) || patient.bhwPatientId === "BHW0000") return "Enter the verified BHW Patient ID in the BHW#### format.";
  if (!patient.legalFirstName || !patient.legalLastName || !patient.dateOfBirth) return "Legal first name, legal last name, and date of birth are required.";
  const insuranceError = insuranceValidationMessage(patient);
  if (insuranceError) return insuranceError;
  return "";
}

function localDateTimeValue(value = "") {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function consentSourceLabel(value) {
  return value === "new-patient-packet" ? "New-patient packet" : "Previsit form";
}

function communicationStatusLabel(status) {
  return ({ generated: "Generated", sent_recorded: "Recorded sent", opened: "Opened", submitted: "Submitted", expired: "Expired", revoked: "Revoked" })[status] || status || "Unknown";
}

function communicationChannelLabel(channel) {
  return ({ dialpad_sms: "Dialpad SMS", patient_portal: "Patient portal", email: "BHW email", phone: "Telephone", in_person: "In person", other_approved: "Other approved channel" })[channel] || channel || "";
}

function communicationTime(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : "";
}

async function renderEducationCommunication(bhwPatientId) {
  const panel = $("educationCommunicationPanel");
  if (!panel) return;
  try {
    const assignments = await client.contentAssignments(bhwPatientId, 100);
    if (selectedId !== bhwPatientId || !$("educationCommunicationPanel")) return;
    const rows = assignments.length ? assignments.map((item) => {
      const sent = item.sentAt ? `Recorded sent ${communicationTime(item.sentAt)} via ${communicationChannelLabel(item.sendChannel)}${item.destinationMasked ? ` to ${item.destinationMasked}` : ""}` : "Not recorded as sent";
      const activity = [item.openedAt ? `Opened ${communicationTime(item.openedAt)}` : "", item.submittedAt ? `Submitted ${communicationTime(item.submittedAt)}` : "", item.revokedAt ? `Revoked ${communicationTime(item.revokedAt)}` : ""].filter(Boolean).join(" · ");
      const badgeClass = ["submitted", "opened"].includes(item.status) ? "complete" : ["expired", "revoked"].includes(item.status) ? "needs-review" : "warning";
      return `<div class="communication-row"><div><b>${esc(item.title)}</b><div class="privacy" style="margin-top:4px">Created ${esc(communicationTime(item.createdAt) || "time unavailable")} · Expires ${esc(communicationTime(item.expiresAt) || "time unavailable")}</div><div class="privacy" style="margin-top:3px">${esc(sent)}</div>${activity ? `<div class="privacy" style="margin-top:3px">${esc(activity)}</div>` : ""}</div><span class="badge ${badgeClass}">${esc(communicationStatusLabel(item.status))}</span></div>`;
    }).join("") : '<div class="empty" style="padding:24px">No education or interactive communication assignments are recorded for this patient.</div>';
    panel.innerHTML = `<div class="card-head" style="padding:0 0 12px;border:0"><div><h3>Education &amp; Interactive Communication</h3><div class="privacy">Patient-specific care plans, education, interactive questions, and communication status.</div></div><a class="btn" href="/bhw-patient-materials.html?patient=${encodeURIComponent(bhwPatientId)}">Create assignment</a></div><div class="communication-list">${rows}</div><div class="privacy"><b>Proof standard:</b> Recorded sent means a staff member attested that the exact link was sent through the documented channel. Opened and submitted are system-recorded. Carrier delivery confirmation is not available until Dialpad is connected.</div>`;
  } catch (error) {
    if (selectedId === bhwPatientId && $("educationCommunicationPanel")) {
      $("educationCommunicationPanel").innerHTML = `<div class="notice"><b>Education &amp; Interactive Communication is unavailable.</b><br>${esc(error.message || "Try again after the Care Cloud connection is restored.")}</div>`;
    }
  }
}

async function renderRecordingConsent(bhwPatientId) {
  const panel = $("recordingConsentPanel");
  if (!panel) return;
  try {
    const result = await client.recordingConsent(bhwPatientId);
    if (selectedId !== bhwPatientId || !$("recordingConsentPanel")) return;
    const consent = result.consent || {};
    const source = CONSENT_SOURCES.includes(consent.sourceType) ? consent.sourceType : CONSENT_SOURCES[0];
    const statusClass = result.eligible ? "complete" : "warning";
    const statusText = result.eligible
      ? `Current · ${consentSourceLabel(source)} · signed ${new Date(consent.signedAt).toLocaleString()}`
      : consent.status === "revoked" ? "Revoked" : "Not yet verified";
    panel.innerHTML = `<div class="card-head" style="padding:0 0 12px;border:0"><div><h3>Visit recording &amp; AI-transcription consent</h3><div class="privacy">Use either the signed previsit form or signed new-patient packet. Do not paste the document or patient details here—record only its secure identifier or location.</div></div><span class="badge ${statusClass}">${esc(statusText)}</span></div><div class="formgrid">${field("dConsentSource", "Signed form source", source, "select", CONSENT_SOURCES)}${field("dConsentSignedAt", "Patient signed at", localDateTimeValue(consent.signedAt), "datetime-local")}${field("dConsentVersion", "Form version", consent.formVersion || "recording-ai-consent-v1")}${field("dConsentEvidence", "Signed form reference", consent.evidenceReference || "")}</div><label class="attestation"><input type="checkbox" id="dConsentReviewed"><span>I reviewed the signed form and confirmed that it specifically authorizes visit recording and AI-assisted transcription.</span></label><div class="actions"><button class="btn primary" id="verifyRecordingConsent">Verify signed consent</button>${consent.consentId && consent.status !== "revoked" ? '<button class="btn" id="revokeRecordingConsent">Mark consent revoked</button>' : ""}</div><div class="privacy">This verification controls access to real-patient recording. The patient and everyone else who may be heard must still agree again at the visit.</div>`;
    $("dConsentSource").value = source;
    $("verifyRecordingConsent").onclick = async () => {
      if (!$("dConsentReviewed").checked) { showToast("Review the signed form and check the verification statement first."); return; }
      if (!$("dConsentSignedAt").value || !$("dConsentEvidence").value.trim()) { showToast("Signed date/time and the secure form reference are required."); return; }
      try {
        const saved = await client.saveRecordingConsent(bhwPatientId, {
          sourceType: $("dConsentSource").value,
          signedAt: new Date($("dConsentSignedAt").value).toISOString(),
          formVersion: $("dConsentVersion").value.trim(),
          evidenceReference: $("dConsentEvidence").value.trim(),
          status: "current",
          verificationAttestation: true,
        });
        await renderRecordingConsent(bhwPatientId);
        showToast(`Signed consent verified from the ${consentSourceLabel(saved.consent.sourceType).toLowerCase()}.`);
      } catch (error) { showToast(error.message || "Signed consent could not be verified."); }
    };
    if ($("revokeRecordingConsent")) {
      $("revokeRecordingConsent").onclick = async () => {
        if (!confirm("Mark this recording and AI-transcription consent as revoked? Real-patient recording will be blocked immediately.")) return;
        try {
          await client.saveRecordingConsent(bhwPatientId, { status: "revoked" });
          await renderRecordingConsent(bhwPatientId);
          showToast("Consent marked revoked. Real-patient recording is blocked.");
        } catch (error) { showToast(error.message || "Consent could not be revoked."); }
      };
    }
  } catch (error) {
    if (selectedId === bhwPatientId && $("recordingConsentPanel")) {
      $("recordingConsentPanel").innerHTML = `<div class="notice"><b>Consent verification is unavailable.</b><br>${esc(error.message || "Try again after the protected registry reconnects.")}</div>`;
    }
  }
}

function checked(id, value) {
  return `<label class="attestation"><input type="checkbox" id="${id}" ${value ? "checked" : ""}><span>`;
}

async function renderPortalAccess(bhwPatientId) {
  const panel = $("portalAccessPanel");
  if (!panel) return;
  try {
    const result = isProofPreview
      ? {
        access: {
          consentStatus: "current",
          consentedAt: "2026-10-19T14:00:00.000Z",
          consentEvidenceReference: "SAMPLE-CHART-CONSENT-001",
        },
        invitationPreview: { message: "Synthetic BHW0000 preview. Invitations and consent proof storage are disabled." },
      }
      : await client.portalAccess(bhwPatientId);
    if (selectedId !== bhwPatientId || !$("portalAccessPanel")) return;
    const access = result.access || {};
    const previewOnly = isProofPreview;
    const status = PORTAL_ACCESS_STATUSES.includes(access.portalAccessStatus) ? access.portalAccessStatus : "not-invited";
    const pilotClass = !previewOnly && result.organizationPilotEnabled ? "complete" : "warning";
    const pilotLabel = previewOnly ? "Preview only" : result.organizationPilotEnabled ? "Organization access on" : "Organization access off";
    const evidenceReference = access.consentEvidenceReference || "";
    panel.innerHTML = `
      <div class="card-head" style="padding:0 0 12px;border:0">
        <div><h3>Care Connect pilot access</h3><div class="privacy">Adult Primary Care pilot · patient self-access only. Parent access for children under 18 is managed in its own panel below.</div></div>
        <span class="badge ${pilotClass}">${pilotLabel}</span>
      </div>
      <div class="formgrid">
        <div class="field">${field("dPortalStatus", "Portal access status", status, "select", PORTAL_ACCESS_STATUSES)}<div class="privacy">Patients can sign in to mybhw.com only when this is Invited or Active. Sending the questionnaire from Nutrition Plan Studio sets Invited for you.</div></div>
        ${field("dPortalChannel", "Verified invitation channel", access.preferredChannel || "email", "select", ["email", "sms"])}
        ${field("dPortalConsentStatus", "Portal consent", access.consentStatus || "", "select", ["", "current", "revoked"])}
        ${field("dPortalConsentedAt", "Original signed date and time", localDateTimeValue(access.consentedAt), "datetime-local")}
        <div class="field">
          <label for="dPortalConsentEvidence">Protected consent reference</label>
          <input id="dPortalConsentEvidence" value="${esc(evidenceReference)}" maxlength="500" autocomplete="off" aria-describedby="portalConsentReferenceHelp">
          <div class="privacy" id="portalConsentReferenceHelp">Use the protected chart document ID for consent already on file. Mark consent current only after confirming the signed form covers myBHW access. Enter the document ID only.</div>
          <details>
            <summary>Attach a consent file (optional)</summary>
            <label for="dPortalConsentFile">PDF, JPEG, or PNG up to 3 MB</label>
            <input id="dPortalConsentFile" type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png">
            <button class="btn" id="uploadPortalConsentEvidence" type="button">Attach and validate proof</button>
            <div class="privacy" id="portalConsentEvidenceStatus" role="status">An attached file fills in the protected reference above.</div>
          </details>
        </div>
        ${field("dPortalDisableReason", "Pause / revoke reason", access.disableReason || "")}
      </div>
      ${checked("dPortalAllowlisted", access.allowlisted === true)}Personally selected for the adult Primary Care pilot.</span></label>
      ${checked("dPortalContactVerified", false)}I verified the selected email or phone against the current Patient Registry record.</span></label>
      ${checked("dPortalInvitationConfirmed", false)}I confirm the patient invitation was delivered through the verified channel. This records the invitation; it does not send one.</span></label>
      <div class="notice"><b>Invitation preview · not sent</b><br>${esc(result.invitationPreview?.message || "BHW Medical secure patient portal invitation.")}</div>
      <div class="actions"><button class="btn primary" id="savePortalAccess">Save pilot access</button></div>
      <div class="privacy">Current status: ${esc(status)} · ${access.exactContactBound ? "exact contact verified" : "exact contact not verified"}${access.portalInvitedAt ? ` · invited ${esc(new Date(access.portalInvitedAt).toLocaleString())}` : ""}${access.lastAuthenticatedAt ? ` · last authenticated ${esc(new Date(access.lastAuthenticatedAt).toLocaleString())}` : ""}. Clinical details are never included in the invitation.</div>`;
    $("dPortalStatus").value = status;
    $("dPortalChannel").value = access.preferredChannel || "email";
    $("dPortalConsentStatus").value = access.consentStatus || "";
    if (previewOnly) {
      panel.querySelectorAll("input, select, button").forEach((control) => { control.disabled = true; });
      $("uploadPortalConsentEvidence").textContent = "Preview only — upload disabled";
      $("portalConsentEvidenceStatus").textContent = "BHW0000 shows how a sample consent reference on file appears.";
      $("savePortalAccess").textContent = "Preview only — save disabled";
      return;
    }
    $("uploadPortalConsentEvidence").onclick = async () => {
      const button = $("uploadPortalConsentEvidence");
      const file = $("dPortalConsentFile").files?.[0];
      button.disabled = true;
      button.textContent = "Validating…";
      try {
        const uploaded = await client.uploadVerificationEvidence(bhwPatientId, file, "patient-portal-consent");
        const evidence = uploaded.evidence || {};
        if (evidence.status !== "verified" || !evidence.evidenceReference) throw new Error("The protected proof did not return a verified reference.");
        $("dPortalConsentEvidence").value = evidence.evidenceReference;
        $("dPortalConsentFile").value = "";
        $("portalConsentEvidenceStatus").textContent = `Validated ${evidence.contentType || "file"} · ${Math.ceil(Number(evidence.byteLength || 0) / 1024)} KB · protected reference ${evidence.evidenceReference}.`;
        showToast("Consent proof file and protected storage were validated. Confirm the consent meaning, then save pilot access.");
      } catch (error) {
        $("portalConsentEvidenceStatus").textContent = error.message || "Consent proof could not be attached.";
        showToast(error.message || "Consent proof could not be attached.");
      } finally {
        button.disabled = false;
        button.textContent = "Attach and validate proof";
      }
    };
    $("savePortalAccess").onclick = async () => {
      const selectedStatus = $("dPortalStatus").value;
      if (selectedStatus === "active" && status !== "active") { showToast("Active status is created only after the patient's first verified sign-in."); return; }
      const consentReference = $("dPortalConsentEvidence").value.trim();
      if (!["not-invited", "paused", "revoked"].includes(selectedStatus) && !consentReference) {
        showToast("Enter the protected reference for the signed consent on file, or attach a consent file.");
        return;
      }
      try {
        const saved = await client.savePortalAccess(bhwPatientId, {
          portalAccessStatus: selectedStatus,
          preferredChannel: $("dPortalChannel").value,
          allowlisted: $("dPortalAllowlisted").checked,
          contactVerificationConfirmed: $("dPortalContactVerified").checked,
          consentStatus: $("dPortalConsentStatus").value,
          consentedAt: $("dPortalConsentedAt").value ? new Date($("dPortalConsentedAt").value).toISOString() : "",
          consentEvidenceReference: consentReference,
          invitationDeliveryConfirmed: $("dPortalInvitationConfirmed").checked,
          disableReason: $("dPortalDisableReason").value.trim(),
        });
        await renderPortalAccess(bhwPatientId);
        showToast(`Care Connect access saved as ${saved.access.portalAccessStatus}. No invitation was sent.`);
      } catch (error) { showToast(error.message || "Care Connect pilot access could not be saved."); }
    };
  } catch (error) {
    if (selectedId === bhwPatientId && $("portalAccessPanel")) {
      $("portalAccessPanel").innerHTML = `<div class="notice"><b>Care Connect pilot controls are unavailable.</b><br>${esc(error.message || "Try again after the protected services reconnect.")}</div>`;
    }
  }
}

const GUARDIAN_LINK_STATUSES = ["not-invited", "approved", "invited", "active", "paused", "revoked"];
const GUARDIAN_RELATIONSHIPS = ["parent", "legal-guardian", "authorized-caregiver"];

function patientAgeYears(dateOfBirth, now = new Date()) {
  const dob = new Date(`${dateOfBirth}T00:00:00Z`);
  if (!Number.isFinite(dob.getTime())) return null;
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const month = now.getUTCMonth() - dob.getUTCMonth();
  if (month < 0 || (month === 0 && now.getUTCDate() < dob.getUTCDate())) age -= 1;
  return age;
}

function guardianLinkForm(prefix, link = {}) {
  const status = GUARDIAN_LINK_STATUSES.includes(link.linkStatus) ? link.linkStatus : "not-invited";
  return `<div class="formgrid">${field(`${prefix}Name`, "Parent or guardian name", link.guardianName || "")}${field(`${prefix}Relationship`, "Relationship", link.relationship || "parent", "select", GUARDIAN_RELATIONSHIPS)}${field(`${prefix}Paperwork`, "Guardianship / custody paperwork reference", link.paperworkReference || "")}${field(`${prefix}Dob`, link.guardianDateOfBirthOnFile ? "Parent date of birth (on file; enter only to change)" : "Parent's own date of birth", "", "date")}${field(`${prefix}Status`, "Parent access status", status, "select", GUARDIAN_LINK_STATUSES)}${field(`${prefix}Channel`, "Parent's verified channel", link.preferredChannel || "email", "select", ["email", "sms"])}${field(`${prefix}Email`, "Parent's own email (to verify)", "")}${field(`${prefix}Phone`, "Parent's own mobile (to verify)", "")}${field(`${prefix}ConsentStatus`, "Parent access consent", link.consentStatus || "", "select", ["", "current", "revoked"])}${field(`${prefix}ConsentedAt`, "Consented at", localDateTimeValue(link.consentedAt), "datetime-local")}${field(`${prefix}ConsentEvidence`, "Protected consent reference", link.consentEvidenceReference || "")}${field(`${prefix}DisableReason`, "Pause / revoke reason", link.disableReason || "")}</div>${checked(`${prefix}ContactVerified`, false)}I verified this email or phone belongs to the parent, not the child.</span></label>${checked(`${prefix}InvitationConfirmed`, false)}I confirm the invitation was delivered to the parent through the verified channel. This records it; it does not send one.</span></label>`;
}

function guardianLinkInput(prefix) {
  const input = {
    linkStatus: $(`${prefix}Status`).value,
    guardianName: $(`${prefix}Name`).value.trim(),
    relationship: $(`${prefix}Relationship`).value,
    paperworkReference: $(`${prefix}Paperwork`).value.trim(),
    preferredChannel: $(`${prefix}Channel`).value,
    contactVerificationConfirmed: $(`${prefix}ContactVerified`).checked,
    consentStatus: $(`${prefix}ConsentStatus`).value,
    consentedAt: $(`${prefix}ConsentedAt`).value ? new Date($(`${prefix}ConsentedAt`).value).toISOString() : "",
    consentEvidenceReference: $(`${prefix}ConsentEvidence`).value.trim(),
    invitationDeliveryConfirmed: $(`${prefix}InvitationConfirmed`).checked,
    disableReason: $(`${prefix}DisableReason`).value.trim(),
  };
  if ($(`${prefix}Dob`).value) input.guardianDateOfBirth = $(`${prefix}Dob`).value;
  if (input.contactVerificationConfirmed) {
    if (input.preferredChannel === "email") input.guardianEmail = $(`${prefix}Email`).value.trim();
    else input.guardianPhone = $(`${prefix}Phone`).value.trim();
  }
  return input;
}

async function renderGuardianAccess(patient) {
  const panel = $("guardianAccessPanel");
  const bhwPatientId = patient.bhwPatientId;
  if (!panel) return;
  const age = patientAgeYears(patient.dateOfBirth || "");
  if (age === null || age >= 18) {
    panel.innerHTML = `<div class="privacy">Parent access applies only to patients under 18.</div>`;
    return;
  }
  try {
    const result = await client.guardianLinks(bhwPatientId);
    if (selectedId !== bhwPatientId || !$("guardianAccessPanel")) return;
    const links = Array.isArray(result.links) ? result.links : [];
    const teen = age >= 13;
    const switchClass = result.organizationProxyEnabled ? "complete" : "warning";
    const existing = links.map((link, index) => `<div class="consent-panel" data-link="${esc(link.linkId)}"><div class="privacy"><b>${esc(link.guardianName || "Parent")}</b> · ${esc(link.relationship || "")} · ${esc(link.linkStatus || "not-invited")} · ${link.exactContactBound ? `verified ${esc(link.contactHint || "contact")}` : "contact not verified"}${link.lastAuthenticatedAt ? ` · last signed in ${esc(new Date(link.lastAuthenticatedAt).toLocaleString())}` : ""} · ends ${esc(link.endsAt ? new Date(link.endsAt).toLocaleDateString() : "at 18")}</div>${guardianLinkForm(`gl${index}`, link)}<div class="actions"><button class="btn" id="gl${index}Save">Save parent access</button></div></div>`).join("");
    panel.innerHTML = `<div class="card-head" style="padding:0 0 12px;border:0"><div><h3>Parent access for My BHW</h3><div class="privacy">The parent signs in with their own email or phone and their own date of birth, then switches to this child's record. ${teen ? "This patient is 13 to 17: the parent gets the limited view. Care marked confidential or minor-consent, lab reports, messages and the teen's own contact details stay hidden; the care plan and visit summaries show only when the provider marks them OK to share with a parent. Access ends on the 18th birthday." : "Children under 13: full parent view of the dashboard. At 13 it narrows to the limited teen view. Access ends on the child's 18th birthday."}</div></div><span class="badge ${switchClass}">${result.organizationProxyEnabled ? "Parent access on" : "Parent access off"}</span></div>${existing || '<div class="privacy">No parent is linked yet.</div>'}<div class="consent-panel"><div class="privacy"><b>Link a parent or guardian</b></div>${guardianLinkForm("glNew")}<div class="actions"><button class="btn primary" id="glNewSave">Add parent link</button></div></div><div class="privacy">Use only the parent's own contact, never the child's. A legal guardian or caregiver needs paperwork on file. Nothing is sent from here.</div>`;
    links.forEach((link, index) => {
      $(`gl${index}Status`).value = GUARDIAN_LINK_STATUSES.includes(link.linkStatus) ? link.linkStatus : "not-invited";
      $(`gl${index}Relationship`).value = link.relationship || "parent";
      $(`gl${index}Channel`).value = link.preferredChannel || "email";
      $(`gl${index}ConsentStatus`).value = link.consentStatus || "";
      $(`gl${index}Save`).onclick = () => saveGuardian(patient, link.linkId, `gl${index}`, link.linkStatus);
    });
    $("glNewSave").onclick = () => saveGuardian(patient, "", "glNew", "");
  } catch (error) {
    if (selectedId === bhwPatientId && $("guardianAccessPanel")) {
      $("guardianAccessPanel").innerHTML = `<div class="notice"><b>Parent access controls are unavailable.</b><br>${esc(error.message || "Try again after the protected services reconnect.")}</div>`;
    }
  }
}

async function saveGuardian(patient, linkId, prefix, currentStatus) {
  const input = guardianLinkInput(prefix);
  if (input.linkStatus === "active" && currentStatus !== "active") { showToast("Active status is created only after the parent's first verified sign-in."); return; }
  try {
    const saved = await client.saveGuardianLink(patient.bhwPatientId, linkId, input);
    await renderGuardianAccess(patient);
    showToast(`Parent access saved as ${saved.link.linkStatus}. No invitation was sent.`);
  } catch (error) { showToast(error.message || "Parent access could not be saved."); }
}

function visiblePatients() {
  const query = $("search").value.trim().toLowerCase();
  const filter = $("statusFilter").value;
  return patients.filter((patient) => {
    const coverageRecords = Object.values(coverageSlotsForPatient(patient)).filter(hasCoverageIdentity);
    const matchesStatus = filter === "all" || (filter === "needs-review" ? patient.coverageStatus === "needs-review" || insuranceReviewFlags(patient).length > 0 : patient.patientStatus === filter);
    const haystack = [patient.bhwPatientId, patient.legalFirstName, patient.legalLastName, patient.nameSuffix, patient.preferredName, patient.phone, ...coverageRecords.flatMap((coverage) => [coverage.payerName, coverage.planName, coverage.memberId])].join(" ").toLowerCase();
    return matchesStatus && (!query || haystack.includes(query));
  });
}

function renderKpis() {
  const active = patients.filter((patient) => patient.patientStatus === "active").length;
  const prospective = patients.filter((patient) => patient.patientStatus === "prospective").length;
  const coverageReview = patients.filter((patient) => ["pending", "needs-review", "unknown"].includes(patient.coverageStatus) || insuranceReviewFlags(patient).length > 0).length;
  $("kpis").innerHTML = [[patients.length, "Master records"], [active, "Active patients"], [prospective, "Prospective / referrals"], [coverageReview, "Coverage follow-up"]]
    .map(([value, label]) => `<div class="kpi"><div class="v">${value}</div><div class="l">${label}</div></div>`).join("");
}

function renderRows() {
  const visible = visiblePatients();
  $("patientRows").innerHTML = visible.length ? visible.map((patient) => {
    const name = `${patient.legalLastName}${patient.nameSuffix ? ` ${patient.nameSuffix}` : ""}, ${patient.preferredName || patient.legalFirstName}`;
    const slots = coverageSlotsForPatient(patient);
    const reviewFlags = insuranceReviewFlags(patient);
    const coverageClass = patient.coverageStatus === "verified" && !reviewFlags.length ? "complete" : "warning";
    const secondary = hasCoverageIdentity(slots.secondary) ? (slots.secondary.payerName || slots.secondary.planName || INSURANCE_TYPE_LABELS[slots.secondary.insuranceType]) : "";
    const mbiStatus = Object.values(slots).some((coverage) => ["original-medicare", "medicare-advantage"].includes(coverage.insuranceType))
      ? (medicareMbiForPatient(patient) ? "MBI on file" : "MBI missing")
      : "";
    const primaryName = slots.primary.payerName || patient.primaryPayer || "Insurance name missing";
    const primaryClass = INSURANCE_TYPE_LABELS[slots.primary.insuranceType] || "Not classified";
    return `<tr data-id="${esc(patient.bhwPatientId)}" class="${patient.bhwPatientId === selectedId ? "on" : ""}"><td><b>${esc(patient.bhwPatientId)}</b></td><td>${esc(name)}</td><td>${esc(patient.dateOfBirth)}</td><td>${esc(patient.phone || "—")}</td><td>${esc(primaryName)}<div class="coverage-summary">Classification: ${esc(primaryClass)}</div>${secondary ? `<div class="coverage-summary">Secondary: ${esc(secondary)}</div>` : ""}${mbiStatus ? `<div class="coverage-summary">${esc(mbiStatus)}</div>` : ""}<span class="badge ${coverageClass}">${esc(reviewFlags.length ? "needs review" : patient.coverageStatus)}</span></td><td>${esc(patient.patientStatus)}</td></tr>`;
  }).join("") : '<tr><td colspan="6"><div class="empty">No patient records match this view.</div></td></tr>';
  document.querySelectorAll("tr[data-id]").forEach((row) => { row.onclick = () => { selectedId = row.dataset.id; render(); }; });
}

function renderDetail() {
  const patient = patients.find((item) => item.bhwPatientId === selectedId);
  if (!patient) { $("detail").innerHTML = '<div class="empty">Select a patient to review the master record.</div>'; return; }
  if (isProofPreview) {
    $("detail").innerHTML = `<div class="card-head"><h3>${esc(patient.bhwPatientId)} · Synthetic patient</h3></div><div class="detail" id="portalAccessPanel"></div>`;
    void renderPortalAccess(patient.bhwPatientId);
    return;
  }
  const temporary = /^TMP-/.test(patient.bhwPatientId);
  const link = temporary ? `<div class="notice" style="margin-top:14px"><b>New patient with no BHW number yet.</b> Insurance can be checked now. The checks, PDFs and insurance move to the BHW number when you link it.<div class="actions" style="margin-top:9px"><label for="linkId" class="privacy" style="margin:0">BHW number</label><input id="linkId" class="search" placeholder="BHW####" maxlength="7" autocomplete="off"><button class="btn primary" id="linkNumber" type="button">Link this number</button></div></div>` : "";
  const displayedLastName = `${patient.legalLastName}${patient.nameSuffix ? ` ${patient.nameSuffix}` : ""}`;
  $("detail").innerHTML = `<div class="card-head"><div><h3>${esc(patient.bhwPatientId)} · ${esc(displayedLastName)}, ${esc(patient.preferredName || patient.legalFirstName)}</h3><div class="privacy">Last verified ${patient.lastVerifiedAt ? new Date(patient.lastVerifiedAt).toLocaleString() : "not recorded"}</div></div><span class="badge ${patient.coverageStatus === "verified" ? "complete" : "warning"}">${esc(patient.coverageStatus)}</span></div><div class="detail"><div class="formgrid" id="patientMasterFields">${patientFields(patient)}</div><div class="actions">${temporary ? "" : `<a class="btn" href="patient-360.html?patient=${encodeURIComponent(patient.bhwPatientId)}">Open Patient 360</a>`}<button class="btn primary" id="savePatient">Save verified changes</button><button class="btn" id="startEncounter" ${temporary ? "disabled" : ""}>Create encounter</button></div>${link}<div class="privacy">Patient-reported changes must be verified before they replace this authoritative record. This registry supports operations; CharmHealth remains the legal medical record.</div><div class="consent-panel" id="insuranceChecksPanel"></div><div class="consent-panel" id="paperworkPanel"></div><div class="consent-panel" id="portalAccessPanel"><div class="privacy">Loading Care Connect pilot access…</div></div><div class="consent-panel" id="guardianAccessPanel"><div class="privacy">Loading parent access…</div></div><div class="consent-panel" id="recordingConsentPanel"><div class="privacy">Loading signed consent status…</div></div><div class="communication-panel" id="educationCommunicationPanel"><div class="privacy">Loading education and interactive communication history…</div></div></div>`;
  registryFormDirty = false;
  paperworkTicked = false;
  document.querySelectorAll("#patientMasterFields input, #patientMasterFields select").forEach((control) => {
    control.addEventListener("input", () => { registryFormDirty = true; });
    control.addEventListener("change", () => { registryFormDirty = true; });
  });
  wireInsuranceDirectory("d");
  $("savePatient").onclick = async () => {
    const existingInsuranceError = insuranceEditorLimitMessage(patient);
    if (existingInsuranceError) { showToast(existingInsuranceError); return; }
    const next = readPatient("d", patient.bhwPatientId);
    const error = validationMessage(next);
    if (error) { showToast(error); return; }
    const button = $("savePatient");
    button.disabled = true;
    button.textContent = "Saving…";
    try {
      await client.savePatient(next, patient.updatedAt || "");
      await refreshPatients({ force: true, selectId: patient.bhwPatientId });
      const current = patients.find((item) => item.bhwPatientId === patient.bhwPatientId);
      const fields = ["legalFirstName", "legalLastName", "nameSuffix", "preferredName", "dateOfBirth", "phone", "email", "patientStatus", "primaryPayer", "memberId", "coverageStatus", "referralSource", "responsibleStaff"];
      if (!current || fields.some((key) => String(current[key] || "") !== String(next[key] || ""))) {
        throw new Error("The patient update could not be verified in the current Cloud registry.");
      }
      const savedInsurance = insuranceStorageForPatient(current);
      const intendedInsurance = insuranceStorageForPatient(next);
      if (savedInsurance.medicareMbi !== intendedInsurance.medicareMbi || JSON.stringify(savedInsurance.coverageRecords) !== JSON.stringify(intendedInsurance.coverageRecords)) {
        throw new Error("The primary, secondary, additional, or Medicare insurance details were not retained by the current Cloud registry.");
      }
      const providerFields = ["crewStaffId", "clinicalStaffProfileId", "name", "credential"];
      if (providerFields.some((key) => String(current.primaryCareProvider?.[key] || "") !== String(next.primaryCareProvider?.[key] || ""))) {
        throw new Error("The main PCP assignment could not be verified in the current Cloud registry.");
      }
      if (next.primaryCareProvider?.crewStaffId && current.primaryCareProvider?.verificationStatus !== "verified") {
        throw new Error("The main PCP assignment was saved without verified identity status.");
      }
      registryFormDirty = false;
      showToast(`Saved to BHW Cloud at ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      button.disabled = false;
      button.textContent = "Save verified changes";
      showToast(error.message || "The patient record could not be saved.");
    }
  };
  $("startEncounter").onclick = () => {
    sessionStorage.setItem(PENDING_PATIENT_KEY, patient.bhwPatientId);
    location.href = "workflow.html";
  };
  void showInsuranceChecks($("insuranceChecksPanel"), patient);
  void showPaperwork($("paperworkPanel"), patient, {
    busy: (ticked) => { paperworkTicked = ticked; }, portal: (values) => client.paperworkPortal(values),
    // The two consent panels below read the same records the form just changed.
    consentsChanged: () => { if (selectedId !== patient.bhwPatientId || temporary) return; void renderRecordingConsent(patient.bhwPatientId); void renderPortalAccess(patient.bhwPatientId); },
  });
  if (temporary) {
    ["portalAccessPanel", "guardianAccessPanel", "recordingConsentPanel", "educationCommunicationPanel"].forEach((id) => { $(id).hidden = true; });
    $("linkNumber").onclick = async () => {
      const number = $("linkId").value.trim().toUpperCase();
      if (!/^BHW\d{4}$/.test(number) || number === "BHW0000") { showToast("Enter the BHW number as BHW####."); return; }
      if (registryFormDirty) { showToast("Save the changes on this record first."); return; }
      const button = $("linkNumber");
      button.disabled = true;
      try {
        await client.linkNumber(patient.bhwPatientId, number);
        await refreshPatients({ force: true, selectId: number });
        showToast(`Linked to ${number}. Insurance checks moved with it.`);
      } catch (error) {
        button.disabled = false;
        showToast(error.message || "The number could not be linked.");
      }
    };
    return;
  }
  void renderRecordingConsent(patient.bhwPatientId);
  void renderEducationCommunication(patient.bhwPatientId);
  void renderPortalAccess(patient.bhwPatientId);
  void renderGuardianAccess(patient);
}

function render() { renderKpis(); renderRows(); renderDetail(); }

function clearInsuranceImport() {
  insuranceImportPlan = null;
  $("insuranceReportFiles").value = "";
  $("insuranceFileSummary").textContent = "Files stay in this browser until an approved Registry update is applied.";
  $("insuranceImportBadge").className = "badge warning";
  $("insuranceImportBadge").textContent = "Dry run required";
  $("previewInsuranceImport").disabled = true;
  $("clearInsuranceImport").disabled = true;
  $("insuranceImportReview").innerHTML = '<div class="notice"><b>No Registry changes have been prepared.</b><br>Only exact BHW#### matches with a specific, classified payer can be applied. Legacy IDs, ambiguous payers, generic Medicaid, conflicting rows, and unverified Medicare information remain in review.</div>';
}

function syncInsuranceFileControls() {
  const files = [...$("insuranceReportFiles").files];
  const orders = files.map((file) => coverageOrderFromFilename(file.name));
  // One, two or three reports can be reconciled; each kind (primary, secondary, other) at most once.
  // Coverage kinds without a selected report are left exactly as they are in the Registry.
  const complete = files.length >= 1 && files.length <= COVERAGE_ORDERS.length
    && orders.every(Boolean)
    && COVERAGE_ORDERS.every((order) => orders.filter((item) => item === order).length <= 1);
  $("insuranceFileSummary").textContent = files.length ? files.map((file) => file.name).join(" · ") : "Files stay in this browser until an approved Registry update is applied.";
  $("previewInsuranceImport").disabled = !complete || !registryLoaded;
  $("clearInsuranceImport").disabled = !files.length;
  $("insuranceImportBadge").className = "badge warning";
  $("insuranceImportBadge").textContent = complete && !registryLoaded ? "Refreshing current Registry" : complete ? "Ready for dry run" : files.length ? "Name each file Primary, Secondary or Other, once each" : "Select one or more reports";
}

function renderInsuranceImportPlan(plan) {
  const { summary } = plan;
  const previewRows = plan.updates.slice(0, 30).map((update) => `<tr><td><b>${esc(update.bhwPatientId)}</b></td><td>${esc(update.coverageOrders.join(", "))}</td><td>${esc(update.payerNames.join(" · "))}</td><td>${update.importsMbi ? "Validated MBI" : "No new MBI"}</td></tr>`).join("");
  const reviewRows = plan.review.slice(0, 12).map((row) => `<li>${esc(row.sourcePatientId || `Source row ${row.sourceRow || ""}`)} · ${esc(row.reason)}</li>`).join("");
  $("insuranceImportBadge").className = `badge ${summary.updatePatients ? "warning" : "complete"}`;
  $("insuranceImportBadge").textContent = summary.updatePatients ? "Dry run ready" : "No changes found";
  $("insuranceImportReview").innerHTML = `
    <div class="notice safe-note"><b>Protected dry run complete.</b><br>No Registry record has changed. The apply step updates insurance fields only for exact BHW#### matches and reads each save response back before counting it complete.</div>
    <div class="import-kpis">
      <div><b>${summary.updatePatients}</b><span>Patients to update</span></div>
      <div><b>${summary.updateCoverageRows}</b><span>Coverage rows</span></div>
      <div><b>${summary.reviewRows}</b><span>Rows kept in review</span></div>
      <div><b>${summary.importedMbiPatients}</b><span>Validated MBIs</span></div>
    </div>
    ${previewRows ? `<div class="import-preview"><table><thead><tr><th>BHW ID</th><th>Coverage</th><th>Payer</th><th>Medicare</th></tr></thead><tbody>${previewRows}</tbody></table></div><div class="privacy">Showing the first ${Math.min(30, summary.updatePatients)} of ${summary.updatePatients} planned patient updates.</div>` : ""}
    ${reviewRows ? `<details style="margin-top:10px"><summary><b>Why some rows remain in review</b></summary><ul class="privacy" style="font-size:10px">${reviewRows}</ul></details>` : ""}
    ${summary.updatePatients ? `<label class="attestation"><input type="checkbox" id="insuranceImportAttest"><span>I reviewed this dry run and authorize updates only for the exact-matched insurance records shown here. Unresolved rows must remain unchanged.</span></label><div class="import-progress" aria-label="Insurance import progress"><span id="insuranceImportProgress"></span></div><div class="actions"><button class="btn primary" id="applyInsuranceImport" disabled>Apply ${summary.updatePatients} exact-matched updates</button><span class="privacy" id="insuranceImportApplyStatus" style="margin:0">Nothing has been written.</span></div>` : ""}`;
  if ($("insuranceImportAttest")) {
    $("insuranceImportAttest").onchange = () => { $("applyInsuranceImport").disabled = !$("insuranceImportAttest").checked || insuranceImportRunning; };
    $("applyInsuranceImport").onclick = () => { void applyInsuranceImport(); };
  }
}

async function previewInsuranceImport() {
  if (!registryLoaded) {
    showToast("Wait for the current BHW Cloud Registry to finish loading before running the insurance dry run.");
    return;
  }
  const files = [...$("insuranceReportFiles").files];
  const orders = files.map((file) => coverageOrderFromFilename(file.name));
  const byOrder = new Map(files.map((file, index) => [orders[index], file]));
  if (!files.length || orders.some((order) => !order) || byOrder.size !== files.length) {
    showToast("Select one to three insurance report CSVs, with Primary, Secondary or Other in each file name and no type repeated.");
    return;
  }
  const button = $("previewInsuranceImport");
  button.disabled = true;
  button.textContent = "Preparing dry run…";
  try {
    const reportRows = (await Promise.all(COVERAGE_ORDERS.filter((order) => byOrder.has(order)).map(async (order) => parseInsuranceReport(await byOrder.get(order).text(), order)))).flat();
    insuranceImportPlan = prepareInsuranceUpdates(reportRows, patients);
    renderInsuranceImportPlan(insuranceImportPlan);
  } catch (error) {
    insuranceImportPlan = null;
    $("insuranceImportReview").innerHTML = `<div class="notice"><b>The insurance dry run could not be prepared.</b><br>${esc(error.message || "Check the selected CSV files.")}</div>`;
    showToast(error.message || "The insurance reports could not be prepared.");
  } finally {
    button.disabled = false;
    button.textContent = "Run insurance dry run";
  }
}

async function applyInsuranceImport() {
  if (!insuranceImportPlan?.updates.length || insuranceImportRunning || !$("insuranceImportAttest")?.checked) return;
  if (registryFormDirty) {
    showToast("Save or discard the open patient changes before applying the insurance reconciliation.");
    return;
  }
  insuranceImportRunning = true;
  const button = $("applyInsuranceImport");
  const status = $("insuranceImportApplyStatus");
  const progress = $("insuranceImportProgress");
  button.disabled = true;
  button.textContent = "Applying verified updates…";
  const failures = [];
  let cursor = 0;
  let completed = 0;
  const updates = insuranceImportPlan.updates;
  const worker = async () => {
    while (cursor < updates.length) {
      const update = updates[cursor];
      cursor += 1;
      try {
        const result = await client.savePatient(update.patient, update.expectedUpdatedAt);
        if (!result.patient || !insuranceUpdateMatches(result.patient, update.patient)) throw new Error("Cloud read-back did not match the intended insurance update");
      } catch (error) {
        failures.push({ bhwPatientId: update.bhwPatientId, message: error.message || "Save failed" });
      }
      completed += 1;
      progress.style.width = `${Math.round((completed / updates.length) * 100)}%`;
      status.textContent = `${completed} of ${updates.length} processed${failures.length ? ` · ${failures.length} need retry` : ""}`;
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(4, updates.length) }, worker));
    await refreshPatients({ force: true, announce: false });
    const currentIndex = new Map(patients.map((patient) => [patient.bhwPatientId, patient]));
    const unverified = updates.filter((update) => !insuranceUpdateMatches(currentIndex.get(update.bhwPatientId) || {}, update.patient));
    for (const update of unverified) {
      if (!failures.some((failure) => failure.bhwPatientId === update.bhwPatientId)) failures.push({ bhwPatientId: update.bhwPatientId, message: "Final Registry read-back did not match" });
    }
    if (failures.length) {
      insuranceImportPlan = { ...insuranceImportPlan, updates: updates.filter((update) => failures.some((failure) => failure.bhwPatientId === update.bhwPatientId)) };
      $("insuranceImportBadge").className = "badge warning";
      $("insuranceImportBadge").textContent = "Partial update";
      status.textContent = `${updates.length - failures.length} verified in BHW Cloud · ${failures.length} remain for retry`;
      button.disabled = false;
      button.textContent = `Retry ${failures.length} unresolved updates`;
      showToast(`${updates.length - failures.length} insurance records were verified in BHW Cloud. ${failures.length} remain unchanged or need retry.`);
    } else {
      $("insuranceImportBadge").className = "badge complete";
      $("insuranceImportBadge").textContent = "Cloud update verified";
      status.textContent = `${updates.length} patient insurance updates verified in BHW Cloud at ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
      button.textContent = "Updates complete";
      showToast(`${updates.length} patient insurance records updated and verified in BHW Cloud.`);
    }
  } finally {
    insuranceImportRunning = false;
  }
}

async function refreshPatients({ force = false, selectId = selectedId, announce = false } = {}) {
  if (!client) return false;
  if ((registryFormDirty || paperworkTicked) && !force) {
    if (announce) showToast("Save or discard the patient changes before refreshing the registry list.");
    return false;
  }
  if (registryRefreshPromise) {
    await registryRefreshPromise;
    if (force) return refreshPatients({ force, selectId, announce });
    return true;
  }
  registryRefreshPromise = (async () => {
    registryLoaded = false;
    syncInsuranceFileControls();
    const button = $("refreshPatients");
    if (button) { button.disabled = true; button.textContent = "Refreshing…"; }
    try {
      const current = await client.listPatients();
      patients = current;
      registryLoaded = true;
      selectedId = current.some((patient) => patient.bhwPatientId === selectId) ? selectId : (current[0]?.bhwPatientId || "");
      registryFormDirty = false;
      $("cloudStatus").className = "badge complete";
      $("cloudStatus").textContent = "Google Cloud synced";
      $("lastRegistrySync").textContent = `Current as of ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
      render();
      syncInsuranceFileControls();
      if (announce) showToast(`Patient Registry refreshed from BHW Cloud · ${current.length} current records.`);
      return true;
    } catch (error) {
      registryLoaded = false;
      syncInsuranceFileControls();
      $("cloudStatus").className = "badge warning";
      $("cloudStatus").textContent = "Refresh interrupted";
      if (announce) showToast(error.message || "The Patient Registry could not refresh.");
      return false;
    } finally {
      if (button) { button.disabled = false; button.textContent = "Refresh current list"; }
      registryRefreshPromise = null;
    }
  })();
  return registryRefreshPromise;
}

$("search").oninput = renderRows;
$("statusFilter").onchange = renderRows;
$("refreshPatients").onclick = () => { void refreshPatients({ announce: true }); void refreshInsuranceToConfirm(); };
$("insuranceReportFiles").onchange = () => {
  insuranceImportPlan = null;
  syncInsuranceFileControls();
};
$("previewInsuranceImport").onclick = () => { void previewInsuranceImport(); };
$("clearInsuranceImport").onclick = clearInsuranceImport;
$("theme").onclick = () => {
  const dark = document.documentElement.dataset.theme === "dark";
  document.documentElement.dataset.theme = dark ? "light" : "dark";
  localStorage.setItem(THEME_KEY, dark ? "light" : "dark");
};
if (localStorage.getItem(THEME_KEY) === "dark") document.documentElement.dataset.theme = "dark";

$("newPatient").onclick = () => { $("newPatientFields").innerHTML = patientFields({}, "n", true); wireInsuranceDirectory("n"); $("modal").classList.add("on"); $("nId").focus(); };
$("cancel").onclick = () => $("modal").classList.remove("on");
$("create").onclick = async () => {
  const patient = readPatient("n");
  const error = validationMessage(patient);
  if (error) { showToast(error); return; }
  if (patients.some((item) => item.bhwPatientId === patient.bhwPatientId)) { showToast("That BHW Patient ID already exists. Open the existing record instead."); return; }
  try {
    const response = await client.savePatient(patient);
    selectedId = response.patient.bhwPatientId;
    $("modal").classList.remove("on");
    await refreshPatients({ force: true, selectId: selectedId });
    showToast(`${selectedId} created. Saved to BHW Cloud at ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
  } catch (error) { showToast(error.message || "The patient record could not be created."); }
};

async function initialize() {
  try {
    client = await createPatientRegistryClient();
    // A link from another page (such as the questionnaire send) can open one record.
    const linked = String(new URLSearchParams(location.search).get("patient") || "").trim().toUpperCase();
    const refreshed = await refreshPatients({ force: true, ...(/^BHW\d{4}$/.test(linked) ? { selectId: linked } : {}) });
    if (!refreshed) throw new Error("The protected Patient Registry could not be refreshed.");
    $("newPatient").disabled = false;
    void refreshInsuranceToConfirm();
  } catch (error) {
    $("cloudStatus").className = "badge warning";
    $("cloudStatus").textContent = "Cloud unavailable";
    $("detail").innerHTML = `<div class="empty"><b>The protected Patient Registry is unavailable.</b><br>${esc(error.message || "Try again after the Google Cloud connection is restored.")}</div>`;
    showToast(error.message || "The Patient Registry could not connect.");
  }
}

function initializeProofPreview() {
  patients = [PROOF_PREVIEW_PATIENT];
  selectedId = PROOF_PREVIEW_PATIENT.bhwPatientId;
  $("search").value = "";
  $("statusFilter").value = "all";
  $("insuranceImportCard").hidden = true;
  $("kpis").hidden = true;
  document.querySelector(".hero p").textContent = "Review the consent-proof controls using the synthetic BHW0000 record.";
  document.querySelector(".hero .actions").hidden = true;
  $("lastRegistrySync").hidden = true;
  $("cloudStatus").textContent = "Synthetic preview";
  renderRows();
  renderDetail();
}

if (isProofPreview) {
  initializeProofPreview();
} else {
  void initialize();
  window.addEventListener("focus", () => { void refreshPatients(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshPatients();
  });
  setInterval(() => { void refreshPatients(); }, 60000);
}
