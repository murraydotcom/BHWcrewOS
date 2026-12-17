import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const contentScript = readFileSync(new URL("../extensions/bhw-charm-bridge/content.js", import.meta.url), "utf8");

function button(label) {
  return {
    textContent: label,
    value: "",
    disabled: false,
    readOnly: false,
    tagName: "BUTTON",
    parentElement: null,
    style: {},
    clicks: 0,
    click() { this.clicks += 1; },
    closest() { return null; },
    getAttribute() { return null; },
    getClientRects() { return [{}]; },
    querySelectorAll() { return []; },
  };
}

function toolbar(...actions) {
  const container = {
    parentElement: null,
    querySelectorAll() { return actions; },
  };
  actions.forEach((action) => { action.parentElement = container; });
  return actions;
}

function field(label, value = "") {
  return {
    name: label,
    id: "",
    placeholder: "",
    value,
    textContent: "",
    disabled: false,
    readOnly: false,
    isContentEditable: false,
    tagName: "INPUT",
    style: {},
    closest() { return null; },
    dispatchEvent() {},
    getAttribute() { return null; },
    getClientRects() { return [{}]; },
    setAttribute() {},
  };
}

function bridge(actions, options = {}) {
  let listener = null;
  const fields = options.fields || [];
  const context = {
    chrome: { runtime: { onMessage: { addListener(value) { listener = value; } } } },
    document: {
      body: { innerText: options.pageText || "", textContent: options.pageText || "" },
      querySelector() { return null; },
      querySelectorAll(selector) {
        if (selector.startsWith("textarea")) return fields;
        return selector.includes("button") ? actions : [];
      },
    },
    getComputedStyle() { return { display: "block", visibility: "visible" }; },
    CSS: { escape(value) { return value; } },
    Event: class Event {},
    InputEvent: class InputEvent {},
    HTMLInputElement: class HTMLInputElement {},
    HTMLTextAreaElement: class HTMLTextAreaElement {},
  };
  vm.runInNewContext(contentScript, context);
  assert.equal(typeof listener, "function");
  return {
    send(type, packet) {
      let response;
      listener({ type, packet }, {}, (value) => { response = value; });
      return response;
    },
  };
}

test("Charm bridge saves through one encounter-level Save control", () => {
  const save = button("Save");
  const actions = toolbar(save, button("Preview"), button("Sign"), button("Print"));
  const result = bridge(actions).send("BHW_CHARM_SAVE_DRAFT");

  assert.equal(result.ok, true);
  assert.equal(result.action, "Save");
  assert.equal(save.clicks, 1);
  assert.equal(actions.find((item) => item.textContent === "Sign").clicks, 0);
});

test("Charm bridge refuses a generic section-level Save control", () => {
  const save = button("Save");
  const actions = toolbar(save, button("Add"), button("Cancel"));
  const result = bridge(actions).send("BHW_CHARM_SAVE_DRAFT");

  assert.equal(result.ok, false);
  assert.match(result.error, /not safely identified/i);
  assert.equal(save.clicks, 0);
});

test("Charm bridge refuses ambiguous encounter save controls", () => {
  const first = toolbar(button("Save"), button("Preview"), button("Sign"), button("Print"));
  const second = toolbar(button("Save"), button("Preview"), button("Sign"), button("Print"));
  const result = bridge([...first, ...second]).send("BHW_CHARM_SAVE_DRAFT");

  assert.equal(result.ok, false);
  assert.match(result.error, /more than one/i);
  assert.equal(first[0].clicks, 0);
  assert.equal(second[0].clicks, 0);
});

test("Charm bridge accepts an explicit Save as Draft control without a Sign peer", () => {
  const save = button("Save as Draft");
  const result = bridge(toolbar(save)).send("BHW_CHARM_SAVE_DRAFT");

  assert.equal(result.ok, true);
  assert.equal(save.clicks, 1);
});

test("guided bridge fills only after the exact patient and encounter evidence is visible", () => {
  const note = field("Clinical Note");
  const cpt = field("CPT/HCPCS codes");
  const diagnoses = field("ICD-10 diagnosis codes");
  const packet = {
    schema: "bhw-charm-draft/v2",
    approved: true,
    encounterId: "ENC-3",
    charmPatientId: "CHARM-101",
    dateOfService: "2026-08-04",
    provider: "Amaris",
    note: "Approved note",
    codes: ["99214"],
    diagnoses: ["I10"],
  };
  const result = bridge([], {
    fields: [note, cpt, diagnoses],
    pageText: "Patient Record ID CHARM-101 Encounter ENC-3 Date 08/04/2026 Provider Amaris",
  }).send("BHW_CHARM_GUIDED_FILL", packet);

  assert.equal(result.ok, true);
  assert.equal(note.value, "Approved note");
  assert.equal(cpt.value, "99214");
  assert.equal(diagnoses.value, "I10");
});

test("guided bridge does not enter anything when the exact Charm patient ID is absent", () => {
  const note = field("Clinical Note");
  const cpt = field("CPT/HCPCS codes");
  const diagnoses = field("ICD-10 diagnosis codes");
  const packet = {
    schema: "bhw-charm-draft/v2",
    approved: true,
    encounterId: "ENC-3",
    charmPatientId: "CHARM-101",
    dateOfService: "2026-08-04",
    provider: "Amaris",
    note: "Approved note",
    codes: ["99214"],
    diagnoses: ["I10"],
  };
  const result = bridge([], {
    fields: [note, cpt, diagnoses],
    pageText: "Patient Record ID DIFFERENT Encounter ENC-3 Date 08/04/2026 Provider Amaris",
  }).send("BHW_CHARM_GUIDED_FILL", packet);

  assert.equal(result.ok, false);
  assert.match(result.error, /does not show the exact Patient Record ID/i);
  assert.equal(note.value, "");
  assert.equal(cpt.value, "");
  assert.equal(diagnoses.value, "");
});
