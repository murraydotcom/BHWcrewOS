(function () {
  const NOTE_PATTERNS = [/progress\s*note/i, /clinical\s*note/i, /visit\s*note/i, /physician\s*note/i, /soap\s*note/i, /encounter\s*note/i, /^note$/i];
  const CODE_PATTERNS = [/cpt/i, /hcpcs/i, /procedure\s*code/i, /billing\s*code/i];
  const DX_PATTERNS = [/icd/i, /diagnosis\s*code/i, /dx\s*code/i, /^diagnosis$/i];
  const PATIENT_SEARCH_PATTERNS = [/patient.*(?:name|id|record)/i, /search.*patient/i, /name\s*\/\s*(?:record\s*)?id/i, /record\s*id/i, /\bmrn\b/i];
  const ACTION_SELECTOR = "button,input[type=button],input[type=submit],[role=button]";
  const FIELD_SELECTOR = "textarea,input:not([type]),input[type=text],input[type=search],[contenteditable=true]";
  const ROW_SELECTOR = "tr,[role=row],li,[role=option],.search-result,.patient-result,.patient-row,.encounter,.encounter-row,.visit,.appointment,.card";
  const SAFE_DRAFT_SAVE = /^(?:save|save\s+(?:as\s+)?draft)$/i;
  const UNSAFE_ACTION = /\b(?:sign|submit|approve|prescribe|transmit|send|release|file\s+for\s+review|close|finish|claim)\b/i;
  const REVIEW_PANEL_ID = "bhw-charm-guided-review";
  let guidedRunning = false;
  let lastGuidedAction = "";

  function clean(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function html(value) {
    return clean(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[character]);
  }

  function visible(element) {
    if (!element || element.disabled || element.readOnly) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  }

  function labelText(element) {
    const parts = [element.name, element.id, element.placeholder, element.getAttribute("aria-label"), element.getAttribute("title")];
    if (element.id) {
      const label = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
      if (label) parts.push(label.textContent);
    }
    const wrappingLabel = element.closest("label");
    if (wrappingLabel) parts.push(wrappingLabel.textContent);
    const container = element.closest("[role=group],.form-group,.field,.form-field,td,div");
    if (container) parts.push((container.querySelector("label,.label,.field-label,th") || {}).textContent);
    return clean(parts.filter(Boolean).join(" "));
  }

  function candidates() {
    return Array.from(document.querySelectorAll(FIELD_SELECTOR))
      .filter(visible)
      .map((element) => ({ element, label: labelText(element) }));
  }

  function best(patterns) {
    const ranked = candidates().map((candidate) => ({
      ...candidate,
      score: patterns.reduce((score, pattern) => score + (pattern.test(candidate.label) ? 1 : 0), 0),
    })).filter((candidate) => candidate.score > 0).sort((left, right) => right.score - left.score);
    if (!ranked.length || (ranked[1] && ranked[1].score === ranked[0].score && ranked[1].label === ranked[0].label)) return null;
    return ranked[0];
  }

  function describe(candidate) {
    return candidate ? { found: true, label: candidate.label || candidate.element.tagName.toLowerCase() } : { found: false, label: null };
  }

  function actionText(element) {
    return [element?.textContent, element?.value, element?.getAttribute?.("aria-label"), element?.getAttribute?.("title")]
      .map(clean)
      .find(Boolean) || "";
  }

  function visibleActions(container = document) {
    return Array.from(container?.querySelectorAll?.(ACTION_SELECTOR) || [])
      .filter(visible)
      .map((element) => ({ element, label: actionText(element) }))
      .filter((candidate) => candidate.label);
  }

  function encounterActionGroup(element) {
    let container = element?.parentElement;
    for (let depth = 0; container && depth < 6; depth += 1, container = container.parentElement) {
      const actions = visibleActions(container);
      const labels = actions.map((candidate) => candidate.label);
      const hasSign = labels.some((label) => /^sign$/i.test(label));
      const hasReviewControl = labels.some((label) => /^(?:preview|print)$/i.test(label));
      if (hasSign && hasReviewControl) return { container, actions };
    }
    return null;
  }

  function draftSaveCandidate() {
    const buttons = visibleActions(document)
      .filter((candidate) => SAFE_DRAFT_SAVE.test(candidate.label) && !UNSAFE_ACTION.test(candidate.label));
    const safe = buttons.filter((candidate) => {
      if (/^save\s+(?:as\s+)?draft$/i.test(candidate.label)) return true;
      return Boolean(encounterActionGroup(candidate.element));
    });
    if (safe.length === 1) return { candidate: safe[0], error: "" };
    if (safe.length > 1) return { candidate: null, error: "More than one safe draft-save control was detected. Nothing was saved." };
    return { candidate: null, error: "The encounter-level Save control was not safely identified. Nothing was saved." };
  }

  function fieldValue(candidate) {
    if (!candidate?.element) return "";
    return clean(candidate.element.isContentEditable ? candidate.element.textContent : candidate.element.value);
  }

  function setField(candidate, value) {
    const next = String(value ?? "").trim();
    if (!candidate || !next) return false;
    const element = candidate.element;
    if (element.isContentEditable) {
      element.textContent = next;
    } else {
      const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(element, next); else element.value = next;
    }
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: null }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.style.outline = "3px solid #b07a55";
    element.setAttribute("data-bhw-draft-filled", "true");
    return fieldValue(candidate) === clean(next);
  }

  function normalizeCode(value) {
    return clean(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  function fieldContainsCodes(candidate, codes) {
    const haystack = normalizeCode(fieldValue(candidate));
    return [].concat(codes || []).every((code) => haystack.includes(normalizeCode(code)));
  }

  function escapePattern(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function exactToken(text, value) {
    const token = clean(value);
    if (!token) return false;
    return new RegExp(`(?:^|[^A-Z0-9])${escapePattern(token)}(?:$|[^A-Z0-9])`, "i").test(clean(text));
  }

  function dateVariants(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean(value).slice(0, 10));
    if (!match) return [];
    const [, year, month, day] = match;
    const date = new Date(`${year}-${month}-${day}T12:00:00Z`);
    return Array.from(new Set([
      `${year}-${month}-${day}`,
      `${month}/${day}/${year}`,
      `${Number(month)}/${Number(day)}/${year}`,
      date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }),
      date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }),
    ].map(clean)));
  }

  function pageText() {
    return clean(document.body?.innerText || document.body?.textContent || "");
  }

  function identityEvidence(packet) {
    const text = pageText();
    const match = packet?.match || packet || {};
    const patientId = clean(match.charmPatientId || packet?.charmPatientId);
    const encounterId = clean(match.encounterId || packet?.encounterId);
    const provider = clean(match.provider || packet?.provider);
    const dates = dateVariants(match.dateOfService || packet?.dateOfService);
    return {
      patientId,
      encounterId,
      provider,
      dateOfService: clean(match.dateOfService || packet?.dateOfService),
      patientMatched: exactToken(text, patientId),
      encounterMatched: exactToken(text, encounterId),
      providerMatched: exactToken(text, provider),
      dateMatched: dates.some((value) => text.toLowerCase().includes(value.toLowerCase())),
    };
  }

  function exactEncounterMatched(evidence) {
    return Boolean(evidence.patientMatched && (evidence.encounterMatched || (evidence.dateMatched && evidence.providerMatched)));
  }

  function validatePacket(packet, guided = false) {
    if (!packet || !["bhw-charm-draft/v1", "bhw-charm-draft/v2"].includes(packet.schema)) return "This is not a BHW Charm draft packet.";
    if (packet.approved !== true) return "Provider approval is missing.";
    if (!clean(packet.note)) return "The approved note is empty.";
    if (guided && packet.schema !== "bhw-charm-draft/v2") return "Guided handoff requires a version 0.3 or later packet.";
    if (guided && (!clean(packet.charmPatientId) || !clean(packet.dateOfService) || !clean(packet.provider))) {
      return "Exact Charm Patient Record ID, date of service, and provider are required.";
    }
    return "";
  }

  function scan() {
    const draftSave = draftSaveCandidate();
    return {
      note: describe(best(NOTE_PATTERNS)),
      codes: describe(best(CODE_PATTERNS)),
      diagnoses: describe(best(DX_PATTERNS)),
      draftSave: draftSave.candidate
        ? { found: true, label: draftSave.candidate.label }
        : { found: false, label: null, error: draftSave.error },
    };
  }

  function fill(packet, requireAll = false) {
    const error = validatePacket(packet, requireAll);
    if (error) return { ok: false, error };
    if (requireAll && !exactEncounterMatched(identityEvidence(packet))) {
      return { ok: false, error: "The open Charm page does not show the exact Patient Record ID plus encounter ID or date/provider match." };
    }
    const note = best(NOTE_PATTERNS);
    if (!note) return { ok: false, error: "A safe note field could not be identified. Nothing was entered." };
    const existingNote = fieldValue(note);
    if (existingNote && existingNote !== clean(packet.note)) {
      return { ok: false, error: "The detected note field already contains different text. Nothing was overwritten." };
    }
    const codes = best(CODE_PATTERNS);
    const diagnoses = best(DX_PATTERNS);
    if (requireAll && packet.codes?.length && !codes) return { ok: false, error: "The approved CPT/HCPCS field was not safely identified. Nothing was entered." };
    if (requireAll && packet.diagnoses?.length && !diagnoses) return { ok: false, error: "The approved ICD-10-CM field was not safely identified. Nothing was entered." };
    if (codes && fieldValue(codes) && !fieldContainsCodes(codes, packet.codes)) {
      return { ok: false, error: "The detected CPT/HCPCS field already contains different codes. Nothing was overwritten." };
    }
    if (diagnoses && fieldValue(diagnoses) && !fieldContainsCodes(diagnoses, packet.diagnoses)) {
      return { ok: false, error: "The detected ICD-10-CM field already contains different codes. Nothing was overwritten." };
    }
    const changes = [];
    if (!existingNote && setField(note, packet.note)) changes.push(`Note → ${note.label || "detected note field"}`);
    else if (existingNote) changes.push(`Note already matched → ${note.label || "detected note field"}`);
    if (codes && packet.codes?.length) {
      if (!fieldValue(codes) && setField(codes, packet.codes.join(", "))) changes.push(`CPT/HCPCS → ${codes.label}`);
      else if (fieldContainsCodes(codes, packet.codes)) changes.push(`CPT/HCPCS already matched → ${codes.label}`);
    }
    if (diagnoses && packet.diagnoses?.length) {
      if (!fieldValue(diagnoses) && setField(diagnoses, packet.diagnoses.join(", "))) changes.push(`ICD-10-CM → ${diagnoses.label}`);
      else if (fieldContainsCodes(diagnoses, packet.diagnoses)) changes.push(`ICD-10-CM already matched → ${diagnoses.label}`);
    }
    const verified = fieldValue(note) === clean(packet.note)
      && (!packet.codes?.length || fieldContainsCodes(codes, packet.codes))
      && (!packet.diagnoses?.length || fieldContainsCodes(diagnoses, packet.diagnoses));
    return verified ? { ok: true, changes } : { ok: false, error: "Charm did not retain every approved field value. Nothing is ready to save." };
  }

  function saveDraft() {
    const result = draftSaveCandidate();
    if (!result.candidate) return { ok: false, error: result.error };
    result.candidate.element.click();
    return {
      ok: true,
      action: result.candidate.label,
      message: "Charm's encounter Save control was clicked. Confirm the chart appears as Unsigned before completing the BHW handoff.",
    };
  }

  function smallestExactRows(predicate) {
    const matches = Array.from(document.querySelectorAll(ROW_SELECTOR)).filter((element) => visible(element) && predicate(clean(element.innerText || element.textContent)));
    return matches.filter((element) => !matches.some((other) => other !== element && element.contains(other)));
  }

  function clickableFor(element) {
    if (element.matches?.("a,button,[role=button],[role=option]")) return element;
    const preferred = Array.from(element.querySelectorAll?.("a,button,[role=button],[role=option]") || []).filter(visible);
    return preferred.length === 1 ? preferred[0] : null;
  }

  function patientResult(packet) {
    const rows = smallestExactRows((text) => exactToken(text, packet.charmPatientId));
    if (rows.length !== 1) return { element: null, count: rows.length };
    return { element: clickableFor(rows[0]), count: 1 };
  }

  function encounterResult(packet) {
    const dates = dateVariants(packet.dateOfService);
    const rows = smallestExactRows((text) => exactToken(text, packet.encounterId)
      || (dates.some((date) => text.toLowerCase().includes(date.toLowerCase())) && exactToken(text, packet.provider)));
    if (rows.length !== 1) return { element: null, count: rows.length };
    return { element: clickableFor(rows[0]), count: 1 };
  }

  function uniqueAction(patterns, container = document) {
    const actions = visibleActions(container).filter((candidate) => patterns.some((pattern) => pattern.test(candidate.label)));
    return actions.length === 1 ? actions[0] : null;
  }

  function waitFor(check, timeoutMs = 2500, intervalMs = 125) {
    return new Promise((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const value = check();
        if (value || Date.now() - started >= timeoutMs) {
          clearInterval(timer);
          resolve(value || null);
        }
      }, intervalMs);
    });
  }

  function runtimeMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        const error = chrome.runtime.lastError?.message;
        if (error) reject(new Error(error));
        else resolve(response || {});
      });
    });
  }

  async function reportStatus(session, phase, message) {
    try {
      await runtimeMessage({ type: "BHW_CHARM_STATUS", handoffId: session.handoffId, phase, message });
    } catch {
      // The visible review panel remains the provider-facing source of truth.
    }
  }

  function panelStyle() {
    return "position:fixed;right:18px;bottom:18px;z-index:2147483647;width:360px;max-height:80vh;overflow:auto;background:#f7f5f2;color:#26383f;border:2px solid #5f8b9d;border-radius:12px;box-shadow:0 12px 38px rgba(0,0,0,.28);padding:14px;font:13px/1.4 Arial,sans-serif";
  }

  function installReviewPanel(session, packet, fillResult) {
    document.getElementById(REVIEW_PANEL_ID)?.remove();
    const panel = document.createElement("section");
    panel.id = REVIEW_PANEL_ID;
    panel.setAttribute("style", panelStyle());
    panel.innerHTML = `<div style="font-weight:800;font-size:15px;margin-bottom:8px">BHW exact-match review</div>
      <div><b>Patient Record ID:</b> ${html(packet.charmPatientId)}</div>
      <div><b>Date of service:</b> ${html(packet.dateOfService)}</div>
      <div><b>Provider:</b> ${html(packet.provider)}</div>
      <div><b>CPT/HCPCS:</b> ${html([].concat(packet.codes || []).join(", ") || "None")}</div>
      <div><b>ICD-10-CM:</b> ${html([].concat(packet.diagnoses || []).join(", ") || "None")}</div>
      <div style="margin:9px 0;padding:8px;background:#fff;border-radius:8px">${fillResult.changes.map((change) => html(change)).join("<br>")}</div>
      <div data-bhw-status style="margin:8px 0;color:#5c6a70">Review the highlighted Charm fields. The button below is the final confirmation and saves only an unsigned draft.</div>
      <button data-bhw-save style="width:100%;border:0;border-radius:8px;background:#5f8b9d;color:white;padding:10px;font-weight:800;cursor:pointer">Confirm exact match & save unsigned draft</button>`;
    document.body.appendChild(panel);
    panel.querySelector("[data-bhw-save]").addEventListener("click", () => guidedSave(session, packet, panel));
  }

  function installStopPanel(message) {
    document.getElementById(REVIEW_PANEL_ID)?.remove();
    const panel = document.createElement("section");
    panel.id = REVIEW_PANEL_ID;
    panel.setAttribute("style", `${panelStyle()};border-color:#b07a55`);
    panel.innerHTML = `<div style="font-weight:800;font-size:15px;margin-bottom:8px">BHW bridge stopped safely</div><div>${html(message)}</div><div style="margin-top:8px;color:#5c6a70">Nothing was signed or submitted. BHW was not advanced.</div>`;
    document.body.appendChild(panel);
  }

  function fieldReview(packet) {
    const note = best(NOTE_PATTERNS);
    const codes = best(CODE_PATTERNS);
    const diagnoses = best(DX_PATTERNS);
    return Boolean(note && fieldValue(note) === clean(packet.note)
      && (!packet.codes?.length || fieldContainsCodes(codes, packet.codes))
      && (!packet.diagnoses?.length || fieldContainsCodes(diagnoses, packet.diagnoses)));
  }

  function visibleSaveEvidence() {
    const candidates = Array.from(document.querySelectorAll("[role=alert],[role=status],.toast,.alert,.notification,.success,.message"))
      .filter(visible)
      .map((element) => clean(element.innerText || element.textContent))
      .filter((text) => /\b(?:saved|successfully saved|save successful|changes saved)\b/i.test(text) && !/\b(?:failed|error|not saved)\b/i.test(text));
    return Array.from(new Set(candidates));
  }

  async function guidedSave(session, packet, panel) {
    const button = panel.querySelector("[data-bhw-save]");
    const status = panel.querySelector("[data-bhw-status]");
    button.disabled = true;
    if (!exactEncounterMatched(identityEvidence(packet)) || !fieldReview(packet)) {
      status.textContent = "The exact encounter or approved field values changed. Nothing was saved.";
      button.disabled = false;
      return;
    }
    const save = draftSaveCandidate();
    if (!save.candidate) {
      status.textContent = save.error;
      button.disabled = false;
      return;
    }
    const before = new Set(visibleSaveEvidence());
    status.textContent = `Using Charm’s ${save.candidate.label} control…`;
    save.candidate.element.click();
    const savedEvidence = await waitFor(() => visibleSaveEvidence().find((text) => !before.has(text)), 12000, 200);
    const unsignedEvidence = /\bunsigned\b/i.test(pageText()) || visibleActions(document).some((action) => /^sign$/i.test(action.label));
    if (!savedEvidence || !unsignedEvidence) {
      status.textContent = "Charm did not provide new visible saved/unsigned confirmation. Verify the chart manually; BHW was not advanced.";
      button.disabled = false;
      return;
    }
    const response = await runtimeMessage({
      type: "BHW_CHARM_UNSIGNED_SAVE_VERIFIED",
      handoffId: session.handoffId,
      proof: { verified: true, savedEvidence: clean(savedEvidence), unsignedEvidence: true },
    });
    if (!response.ok) {
      status.textContent = response.error || "BHW could not verify the completed handoff.";
      button.disabled = false;
      return;
    }
    status.textContent = "Unsigned draft saved and BHW advanced to the next workflow owner.";
    button.textContent = "Unsigned draft verified";
  }

  function scheduleResume(delay = 1200) {
    setTimeout(() => { resumeCurrentSession().catch(() => {}); }, delay);
  }

  async function guidedResume(session) {
    const packet = session.packet;
    const packetError = validatePacket(packet, true);
    if (packetError) throw new Error(packetError);
    const evidence = identityEvidence(packet);
    if (exactEncounterMatched(evidence) && best(NOTE_PATTERNS)) {
      const result = fill(packet, true);
      if (!result.ok) throw new Error(result.error);
      installReviewPanel(session, packet, result);
      await reportStatus(session, "ready_for_final_review", "Exact encounter matched and every approved field is ready for review.");
      return;
    }
    if (evidence.patientMatched) {
      const encounter = encounterResult(packet);
      if (encounter.count > 1) throw new Error("More than one Charm encounter matched the date/provider criteria.");
      if (encounter.element) {
        const action = `encounter:${packet.encounterId}:${packet.dateOfService}`;
        if (lastGuidedAction === action) throw new Error("Charm did not open the selected encounter. Choose the exact encounter manually and the bridge will resume.");
        lastGuidedAction = action;
        await reportStatus(session, "opening_exact_encounter", "Opening the one exact date/provider encounter match.");
        encounter.element.click();
        scheduleResume();
        return;
      }
      const encounters = uniqueAction([/^encounters?$/i, /^chart\s*notes?$/i]);
      if (encounters) {
        const action = "open:encounters";
        if (lastGuidedAction === action) throw new Error("The exact encounter was not visible in Charm’s encounter list.");
        lastGuidedAction = action;
        await reportStatus(session, "opening_encounter_list", "Opening the patient encounter list.");
        encounters.element.click();
        scheduleResume();
        return;
      }
    }
    const result = patientResult(packet);
    if (result.count > 1) throw new Error("More than one Charm patient result contained the same Patient Record ID.");
    if (result.element) {
      const action = `patient:${packet.charmPatientId}`;
      if (lastGuidedAction === action) throw new Error("Charm did not open the exact patient result.");
      lastGuidedAction = action;
      await reportStatus(session, "opening_exact_patient", "Opening the one exact Patient Record ID match.");
      result.element.click();
      scheduleResume();
      return;
    }
    const searchCandidates = candidates().filter((candidate) => PATIENT_SEARCH_PATTERNS.some((pattern) => pattern.test(candidate.label)));
    if (searchCandidates.length > 1) throw new Error("More than one patient-search field was detected. Nothing was entered.");
    if (searchCandidates.length === 1) {
      const search = searchCandidates[0];
      const action = `search:${packet.charmPatientId}`;
      if (lastGuidedAction === action) throw new Error("No exact Patient Record ID result appeared after the Charm search.");
      lastGuidedAction = action;
      if (!setField(search, packet.charmPatientId)) throw new Error("Charm did not retain the Patient Record ID in its search field.");
      await reportStatus(session, "patient_search_entered", "Exact Patient Record ID entered in Charm search.");
      const liveResult = await waitFor(() => patientResult(packet).element, 2500, 150);
      if (liveResult) {
        liveResult.click();
        scheduleResume();
        return;
      }
      const container = search.element.closest("form,[role=search],.search,.search-box") || document;
      const searchAction = uniqueAction([/^search$/i], container);
      if (searchAction) {
        searchAction.element.click();
        scheduleResume();
        return;
      }
      if (search.element.form?.requestSubmit) {
        search.element.form.requestSubmit();
        scheduleResume();
        return;
      }
      throw new Error("The Patient Record ID was entered, but Charm’s search action was not uniquely identifiable.");
    }
    throw new Error("Open Charm’s patient search or the exact patient encounter. The bridge could not identify a safe next action on this page.");
  }

  async function resumeCurrentSession() {
    if (guidedRunning || !chrome.runtime?.sendMessage) return;
    guidedRunning = true;
    try {
      const response = await runtimeMessage({ type: "BHW_CHARM_SESSION_GET", includePacket: true });
      const session = response?.session;
      if (!session?.packet || session.phase === "complete") return;
      await guidedResume(session);
    } catch (error) {
      installStopPanel(error.message || "The guided handoff stopped safely.");
      try {
        const response = await runtimeMessage({ type: "BHW_CHARM_SESSION_GET", includePacket: true });
        if (response?.session) await reportStatus(response.session, "stopped", error.message || "The guided handoff stopped safely.");
      } catch { /* no active session */ }
    } finally {
      guidedRunning = false;
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "BHW_CHARM_SCAN") sendResponse(scan());
    if (message?.type === "BHW_CHARM_FILL") sendResponse(fill(message.packet));
    if (message?.type === "BHW_CHARM_GUIDED_FILL") sendResponse(fill(message.packet, true));
    if (message?.type === "BHW_CHARM_SAVE_DRAFT") sendResponse(saveDraft());
    if (message?.type === "BHW_CHARM_VERIFY_MATCH") sendResponse(identityEvidence(message.packet));
    if (message?.type === "BHW_CHARM_RESUME") {
      resumeCurrentSession().then(() => sendResponse({ ok: true })).catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    return undefined;
  });

  if (chrome.runtime?.sendMessage) resumeCurrentSession().catch(() => {});
})();
