import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { composeEncounterNote, PRIMARY_NOTE_TEMPLATES } from "../engine/note-composer.mjs";
import { buildEncounterPacket, canQueueCharmEntry, WORKFLOW_STATUS } from "../engine/encounter-workflow.mjs";
import { clinicalAuditSummary, parseClinicalAuditReport } from "../engine/clinical-audit.mjs";
import { serializeQueue, parseQueue, buildCharmPacket } from "../engine/encounter-pilot.mjs";

const source = readFileSync(new URL("../provider/workflow-app.mjs", import.meta.url), "utf8");
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const FIXED = "2026-12-20T14:00:00.000Z";

test("BHW0000: staff generate/audit, then a different provider confirms the final packet", async () => {
  assert.match(source, /"Generate draft \+ audit"/);
  assert.doesNotMatch(source, /nbTranscriptAttestation|Confirm review and generate/);
  const row = buildEncounterPacket({ id: "BHW0000-local", bhwPatientId: "BHW0000", completedAt: FIXED, codes: ["99213"] });
  const elems = { generateNote: {}, rebuildNote: {}, dTranscript: { value: "", focus() {} }, providerApproved: {} };
  const formats = [];
  let generationCalls = 0, auditCalls = 0, extractionCalls = 0, editSource = false, failReview = false;
  const noop = () => {};
  const ctx = {
    row, $: (id) => elems[id], structuringId: "", analyzingId: "", approvalPendingId: "", cloudClient: null,
    documentationProvider: false, processingErrors: new Map(), notePlanFromDetail: () => ({primaryTemplate:"established_office"}),
    builderInputFromDetail: () => ({ ...row.noteBuilderInput }), WORKFLOW_STATUS, canQueueCharmEntry, clinicalAuditSummary,
    showToast: (message) => formats.push(message), log: noop, render: noop, persist: noop, sync: noop, openSection: noop,
    PRIMARY_NOTE_TEMPLATES,
    async queueEncounterSave(packet, action) {
      if (!action) return packet;
      if (action === "generate") {
        generationCalls++;
        assert.equal(packet.noteBuilderInput.transcriptReviewed, false);
        packet.crewDocumentation = { generation: { actorId: "crew:staff", actorName: "Test Staff", at: FIXED }, review: null };
      } else {
        assert.equal(action, "confirm-review");
        if (failReview) throw new Error("Local test: conflicting revision");
        packet.noteBuilderInput.transcriptReviewed = Boolean(packet.sourceTranscript);
        packet.crewDocumentation.review = { actorId: "crew:clinician", actorName: "Test Clinician", at: "2026-12-20T14:05:00.000Z" };
      }
      return packet;
    },
    runEncounterAnalysis: async (packet) => {
      auditCalls++;
      assert.equal(packet.providerApproved, false);
      packet.clinicalAudit = parseClinicalAuditReport("CLOSURE VERDICT: Ready to close", packet);
    },
    composeReviewedNote: (packet) => {
      const result = composeEncounterNote({ ...packet, ...packet.noteBuilderInput, transcript: packet.sourceTranscript });
      packet.note = result.note;
      return result;
    },
  };
  runInNewContext(section('  $("generateNote").onclick', '  $("pasteFreed").onclick') +
    section('  $("providerApproved").onchange', '  $("copyApprovedNote").onclick'), ctx);
  await elems.generateNote.onclick();
  elems.dTranscript.value = "BHW0000 fictional source: home log reviewed; no in-person exam.";
  await elems.generateNote.onclick(); // disconnected
  assert.equal(generationCalls, 0);
  ctx.cloudClient = {
    async structureNote(packet) {
      extractionCalls++;
      assert.equal(packet.noteBuilderInput.transcriptReviewed, false);
      if (editSource) packet.sourceTranscript = "Changed while drafting.";
      return { noteBuilderInput: {chiefConcern:"Fictional follow-up", hpi: "Home log reviewed; no in-person exam performed.", assessment:"Fictional", plan:"Wait for the outside report."} };
    },
  };
  await elems.generateNote.onclick();
  assert.equal(generationCalls, 1);
  assert.equal(extractionCalls, 1);
  assert.equal(auditCalls, 1);
  assert.equal(row.providerApproved, false);
  assert.equal(buildCharmPacket(row).ok, false);
  assert.equal(row.crewDocumentation.review, null);
  elems.providerApproved.checked = true;
  await elems.providerApproved.onchange(); // staff cannot approve
  assert.equal(row.providerApproved, false);
  editSource = true;
  await elems.generateNote.onclick();
  assert.equal(extractionCalls, 2);
  assert.equal(auditCalls, 1);
  assert.match(formats.at(-1), /changed during drafting/);
  await elems.rebuildNote.onclick();
  assert.equal(row.noteBuilderInput.transcriptReviewed, false);
  ctx.documentationProvider = true;
  failReview = true;
  await elems.providerApproved.onchange();
  assert.equal(row.providerApproved, false);
  assert.equal(buildCharmPacket(row).ok, false);
  failReview = false;
  await elems.providerApproved.onchange();
  assert.equal(row.providerApproved, true);
  assert.equal(row.noteBuilderInput.transcriptReviewed, true);
  assert.equal(buildCharmPacket(row).ok, true); // construct only; never contact Charm
  const restored = parseQueue(serializeQueue([row]), { [row.id]: row })[0];
  assert.equal(restored.crewDocumentation.generation.actorId, "crew:staff");
  assert.equal(restored.crewDocumentation.review.actorId, "crew:clinician");
  assert.equal(restored.crewDocumentation.review.at, "2026-12-20T14:05:00.000Z");
  elems.providerApproved.checked = false;
  await elems.providerApproved.onchange();
  assert.equal(buildCharmPacket(row).ok, false);
});
