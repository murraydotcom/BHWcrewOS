const CONFIG_URL = "/.netlify/functions/rcm-cloud-config";
const TOKEN_URL = "/.netlify/functions/rcm-cloud-token";
export const CREW_SESSION_EXPIRED = "CREWHQ_SESSION_EXPIRED";
const TCM_IMPORT_MAX_ROWS = 250;
const TCM_IMPORT_TARGET_BYTES = 512 * 1024;

function jsonByteLength(value) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

// The protected cloud API rejects request bodies above 2 MiB. CRISP exports
// can contain thousands of rows, so keep each request comfortably below that
// ceiling while retaining events sequentially and idempotently.
function tcmImportBatches(rows, metadata) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return [];
  const emptyBodyBytes = jsonByteLength({ ...metadata, rows: [] });
  const batches = [];
  let batch = [];
  let batchBytes = emptyBodyBytes;

  for (const row of list) {
    const rowBytes = jsonByteLength(row) + 1;
    if (emptyBodyBytes + rowBytes > TCM_IMPORT_TARGET_BYTES) {
      throw new Error("One CRISP event row is too large to retain safely");
    }
    if (batch.length && (batch.length >= TCM_IMPORT_MAX_ROWS || batchBytes + rowBytes > TCM_IMPORT_TARGET_BYTES)) {
      batches.push(batch);
      batch = [];
      batchBytes = emptyBodyBytes;
    }
    batch.push(row);
    batchBytes += rowBytes;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

function sessionError(message = "CrewHQ session expired. Sign in again in this tab.") {
  return Object.assign(new Error(message), { status: 401, code: CREW_SESSION_EXPIRED });
}

function clearCrewSession() {
  try { sessionStorage.removeItem("crewos_token"); } catch { /* storage unavailable */ }
}

export async function createEncounterCloudClient(fetchImpl = fetch) {
  const configResponse = await fetchImpl(CONFIG_URL, { credentials: "same-origin", cache: "no-store" });
  if (!configResponse.ok) return null;
  const config = await configResponse.json();
  if (!config.enabled || !config.apiBase) return null;

  let token = "";
  let tokenExpiresAt = 0;

  async function getToken(force = false) {
    if (!force && token && tokenExpiresAt > Date.now() + 30000) return token;
    let crewToken = "";
    try { crewToken = sessionStorage.getItem("crewos_token") || ""; } catch { /* storage unavailable */ }
    if (!crewToken) throw sessionError();
    const response = await fetchImpl(TOKEN_URL, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Authorization: `Bearer ${crewToken}` },
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      if (response.status === 401) {
        clearCrewSession();
        throw sessionError();
      }
      throw Object.assign(
        new Error(body.error || `CrewHQ cloud authorization failed (${response.status})`),
        { status: response.status },
      );
    }
    const body = await response.json();
    token = body.token;
    tokenExpiresAt = Date.now() + Number(body.expiresIn || 300) * 1000;
    return token;
  }

  async function request(path, options = {}, retry = true) {
    const bearer = await getToken();
    const response = await fetchImpl(`${config.apiBase}${path}`, {
      ...options,
      headers: {
        ...(options.body && !options.headers?.["Content-Type"] ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
        Authorization: `Bearer ${bearer}`,
      },
      cache: "no-store",
    });
    if (response.status === 401 && retry) {
      await getToken(true);
      return request(path, options, false);
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw Object.assign(new Error(body.error || `Google Cloud request failed (${response.status})`), { status: response.status });
    }
    return response.json();
  }

  return {
    async listLeaveRequests(bhwPatientId) {
      const body=await request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/leave-requests`);
      return Array.isArray(body.requests)?body.requests:[];
    },
    apiBase: config.apiBase,
    async list() {
      const body = await request("/v1/encounters");
      return Array.isArray(body.encounters) ? body.encounters : [];
    },
    async get(id) {
      const body = await request(`/v1/encounters/${encodeURIComponent(id)}`);
      return body.encounter || null;
    },
    async create(encounterDraft, creationKey) {
      const body = await request("/v1/encounters", {
        method: "POST",
        body: JSON.stringify({ ...encounterDraft, creationKey }),
      });
      return body.encounter;
    },
    async save(encounter, crewDocumentationAction = "") {
      const body = await request(`/v1/encounters/${encodeURIComponent(encounter.id)}`, {
        method: "PUT",
        body: JSON.stringify({ ...encounter, ...(crewDocumentationAction ? { crewDocumentationAction } : {}), expectedUpdatedAt: encounter.updatedAt || "" }),
      });
      return body.encounter;
    },
    async saveAndVerify(encounter, crewDocumentationAction = "") {
      const saved = await this.save(encounter, crewDocumentationAction);
      const current = await this.get(encounter.id);
      if (!current || String(current.note || "").trim() !== String(encounter.note || "").trim()) {
        throw new Error("The note write could not be verified in BHW Cloud. Your device copy is still available; refresh before trying again.");
      }
      if (saved?.updatedAt && current.updatedAt && saved.updatedAt !== current.updatedAt) {
        throw new Error("The note changed in another session before verification. Reload the current Cloud note before saving again.");
      }
      const eventKey = crewDocumentationAction === "confirm-review" ? "review"
        : crewDocumentationAction ? "generation" : "";
      if (eventKey && (!saved?.crewDocumentation?.[eventKey]?.actorId
        || JSON.stringify(current?.crewDocumentation?.[eventKey]) !== JSON.stringify(saved.crewDocumentation[eventKey]))) {
        throw new Error("BHW Cloud did not verify the recorded action. Refresh before trying again.");
      }
      return current;
    },
    async saveAll(encounters) {
      await Promise.all(encounters.map((encounter) => this.save(encounter)));
    },
    async analyze(encounter) {
      return request(`/v1/encounters/${encodeURIComponent(encounter.id)}/analyze`, {
        method: "POST",
        body: JSON.stringify(encounter),
      });
    },
    async structureNote(encounter) {
      return request(`/v1/encounters/${encodeURIComponent(encounter.id)}/structure-note`, {
        method: "POST",
        body: JSON.stringify(encounter),
      });
    },
    async transcribe(audioBlob, { bhwPatientId = "BHW0000", consentMode = "" } = {}) {
      return request("/v1/transcriptions", {
        method: "POST",
        headers: {
          "Content-Type": audioBlob.type || "audio/webm",
          "X-BHW-Patient-ID": bhwPatientId,
          "X-Recording-Consent": consentMode,
        },
        body: audioBlob,
      });
    },
    async transcriptionConfig() {
      return request("/v1/transcription-config");
    },
    async telehealthConfig() {
      return request("/v1/telehealth/config");
    },
    async createTelehealthSession(input) {
      const body = await request("/v1/telehealth/sessions", {
        method: "POST",
        body: JSON.stringify(input),
      });
      return body.session;
    },
    async telehealthSession(id) {
      const body = await request(`/v1/telehealth/sessions/${encodeURIComponent(id)}`);
      return body.session;
    },
    async importTelehealthTranscript(id, { sessionRecordingAgreement = false } = {}) {
      return request(`/v1/telehealth/sessions/${encodeURIComponent(id)}/import-transcript`, {
        method: "POST",
        body: JSON.stringify({ sessionRecordingAgreement }),
      });
    },
    async recordingConsent(bhwPatientId) {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/recording-consent`);
    },
    async saveRecordingConsent(bhwPatientId, consent) {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/recording-consent`, {
        method: "PUT",
        body: JSON.stringify(consent),
      });
    },
    // Signed forms and card pictures. The name and birth date go in the body, not the address.
    async patientPaperwork(patientId, body) {
      return request(`/v1/patients/${encodeURIComponent(patientId)}/paperwork`, { method: "POST", body: JSON.stringify(body) });
    },
    async remove(id) {
      return request(`/v1/encounters/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    async listPatients() {
      const body = await request("/v1/patients");
      return Array.isArray(body.patients) ? body.patients : [];
    },
    async healthRecord(bhwPatientId = "BHW0000") {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/health-record`);
    },
    async patientAtlas(bhwPatientId = "BHW0000") {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/atlas`);
    },
    async savePatientAtlas(bhwPatientId = "BHW0000", input = {}) {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/atlas`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
    },
    async patientClinicalEvents(bhwPatientId = "BHW0000") {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/clinical-events`);
    },
    async savePatientClinicalEvent(bhwPatientId = "BHW0000", input = {}) {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/clinical-events`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
    },
    async patientNutritionIntelligence(bhwPatientId = "BHW0000") {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/nutrition-intelligence`);
    },
    async savePatientNutritionIntelligence(bhwPatientId = "BHW0000", input = {}) {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/nutrition-intelligence`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
    },
    async patientMonitoringPlan(bhwPatientId = "BHW0000", program = "mind") {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/monitoring-plans/${encodeURIComponent(program)}`);
    },
    async savePatientMonitoringPlan(bhwPatientId = "BHW0000", program = "mind", monitoringPlan = {}) {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/monitoring-plans/${encodeURIComponent(program)}`, {
        method: "PUT",
        body: JSON.stringify(monitoringPlan),
      });
    },
    async patientVisitNotes(bhwPatientId = "BHW0000") {
      return request(`/v1/patients/${encodeURIComponent(bhwPatientId)}/visit-notes`);
    },
    async listTcmEvents(limit = 1000) {
      const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 1000));
      const body = await request(`/v1/tcm/events?limit=${safeLimit}`);
      return Array.isArray(body.rows) ? body.rows : [];
    },
    async importTcmEvents(rows, {
      source = "CrewHQ Population Health",
      sourceFile = "",
      manual = true,
      onProgress = null,
    } = {}) {
      const metadata = { source, sourceFile, manual };
      const batches = tcmImportBatches(rows, metadata);
      const totals = { retained: 0, created: 0, updated: 0 };
      let processed = 0;

      for (let index = 0; index < batches.length; index += 1) {
        const batch = batches[index];
        try {
          const saved = await request("/v1/tcm/events/import", {
            method: "POST",
            body: JSON.stringify({ ...metadata, rows: batch }),
          });
          totals.retained += Number(saved.retained) || 0;
          totals.created += Number(saved.created) || 0;
          totals.updated += Number(saved.updated) || 0;
          processed += batch.length;
          if (typeof onProgress === "function") {
            onProgress({
              processed,
              total: Array.isArray(rows) ? rows.length : 0,
              batch: index + 1,
              batches: batches.length,
              ...totals,
            });
          }
        } catch (error) {
          error.importProgress = {
            processed,
            total: Array.isArray(rows) ? rows.length : 0,
            batch: index + 1,
            batches: batches.length,
            ...totals,
          };
          throw error;
        }
      }
      return { ...totals, processed, total: Array.isArray(rows) ? rows.length : 0, batches: batches.length };
    },
    async savePatient(patient) {
      return request(`/v1/patients/${encodeURIComponent(patient.bhwPatientId)}`, {
        method: "PUT",
        body: JSON.stringify(patient),
      });
    },
    async listLegacyClaims() {
      const body = await request("/v1/legacy-claims");
      return body.snapshot && Array.isArray(body.snapshot.claims)
        ? body.snapshot
        : { version: 1, importedAt: "", claims: [] };
    },
    async saveLegacyClaims(claims, { mode = "replace" } = {}) {
      return request("/v1/legacy-claims", {
        method: "PUT",
        body: JSON.stringify({
          version: 1,
          importedAt: new Date().toISOString(),
          mode: mode === "merge" ? "merge" : "replace",
          claims,
        }),
      });
    },
    async listInsuranceRecords() { const body=await request("/v1/insurance-records"); return body.snapshot||{version:1,updatedAt:"",records:[]}; },
    async saveInsuranceRecords(records) { return request("/v1/insurance-records",{method:"PUT",body:JSON.stringify({records})}); },
  };
}
