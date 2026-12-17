// Guards for creating a new encounter packet in CrewHQ.
//
// 1. The Patient Registry list is a convenience (name lookup, coverage
//    prefill). Google Cloud already refuses a create for a BHW Patient ID
//    that is not in the registry, so a slow or failed list call should not
//    block a real-patient create.
// 2. The creation key makes a retry of the same visit return the same
//    Encounter ID. It must change when the patient or visit time changes,
//    or a second visit reuses the first visit's number.

const BHW_PATIENT_ID = /^BHW\d{4}$/;

export function newCreationKey() {
  return globalThis.crypto?.randomUUID?.() || `encounter-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function creationFingerprint(draft = {}) {
  return `${String(draft.bhwPatientId || "").trim().toUpperCase()}|${String(draft.completedAt || "").trim()}`;
}

// Returns the key to send with this create attempt. A retry of the identical
// draft keeps the key, so a create that succeeded slowly is not made twice.
// Any change to the patient or visit time gets a new key.
export function creationKeyFor(state, draft, makeKey = newCreationKey) {
  const fingerprint = creationFingerprint(draft);
  if (!state.key || state.fingerprint !== fingerprint) {
    state.key = makeKey();
    state.fingerprint = fingerprint;
  }
  return state.key;
}

export function resetCreationKey(state) {
  state.key = "";
  state.fingerprint = "";
}

// Decide whether the create can go ahead, given what the page knows.
export function createPermission({ bhwPatientId, cloudReady, registryReady, patients = [] }) {
  const id = String(bhwPatientId || "").trim().toUpperCase();
  if (!BHW_PATIENT_ID.test(id)) {
    return { ok: false, message: "Enter a BHW Patient ID in the BHW#### format." };
  }
  if (id === "BHW0000") return { ok: true, verifiedBy: "synthetic" };
  if (registryReady) {
    if (patients.some((patient) => patient.bhwPatientId === id)) return { ok: true, verifiedBy: "registry-list" };
    return { ok: false, message: "That BHW Patient ID is not in the Patient Registry list. Check the ID or pick the patient from the list." };
  }
  if (cloudReady) {
    // The list did not load, but Google Cloud checks the ID on create and
    // refuses an ID that is not in the registry.
    return { ok: true, verifiedBy: "cloud-on-create" };
  }
  return { ok: false, message: "The Patient Registry is not connected. Refresh or sign in again before creating a real-patient encounter." };
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("Patient Registry list timed out"), { status: 504 })), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// The registry list can take 20+ seconds and sometimes fails. Try it a
// couple of times with a time limit instead of giving up after one miss.
export async function listPatientsWithRetry(client, { attempts = 2, timeoutMs = 30000, delayMs = 1500, wait } = {}) {
  const pause = wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const patients = await withTimeout(client.listPatients(), timeoutMs);
      return Array.isArray(patients) ? patients : [];
    } catch (error) {
      lastError = error;
      // A signed-out session will not fix itself on retry.
      if (error?.status === 401 || error?.status === 403) break;
      if (attempt < attempts) await pause(delayMs * attempt);
    }
  }
  throw lastError || new Error("Patient Registry list is unavailable");
}
