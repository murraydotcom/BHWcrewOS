import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../provider/workflow-app.mjs", import.meta.url), "utf8");

test("draft actions confirm only the currently reviewed transcription", async () => {
  const start = source.indexOf('  $("generateNote").onclick = ');
  const end = source.indexOf('  $("pasteFreed").onclick = ', start);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(source, /id="nbTranscriptReviewed"/);
  assert.match(source, /aria-describedby="nbTranscriptAttestation"/);
  assert.match(source, /If a source transcription is present/);
  assert.match(source, /Confirm review and generate draft \+ audit/);
  const elements = {
    generateNote: {}, rebuildNote: {}, dTranscript: { value: "", focus() {} },
  };
  const row = { id: "synthetic", noteBuilderInput: { transcriptReviewed: false } };
  let composed = 0;
  let organized = 0;
  let editDuringDraft = false;
  const noop = () => {};
  const ctx = {
    row, $: (id) => elements[id], structuringId: "", analyzingId: "", cloudClient: null,
    processingErrors: new Map(), notePlanFromDetail: () => ({ primaryTemplate: "x" }),
    builderInputFromDetail: () => ({ ...row.noteBuilderInput }),
    showToast: noop, log: noop, render: noop, persist: noop, queueEncounterSave: noop,
    runEncounterAnalysis: noop, PRIMARY_NOTE_TEMPLATES: { x: { label: "Test" } },
    composeReviewedNote: () => { composed++; return { missing: [] }; },
  };
  runInNewContext(source.slice(start, end), ctx);
  assert.equal(row.noteBuilderInput.transcriptReviewed, false);
  await elements.generateNote.onclick();
  assert.equal(row.noteBuilderInput.transcriptReviewed, false);
  elements.dTranscript.value = "Fictional source";
  await elements.generateNote.onclick();
  assert.equal(row.noteBuilderInput.transcriptReviewed, false);
  ctx.cloudClient = {
    async structureNote(packet) {
      organized++;
      assert.equal(packet.noteBuilderInput.transcriptReviewed, true);
      if (editDuringDraft) {
        packet.sourceTranscript = "Revised fictional source";
        packet.noteBuilderInput.transcriptReviewed = false;
      }
      return {};
    },
  };
  await elements.generateNote.onclick();
  assert.equal(organized, 1);
  assert.equal(composed, 1);
  editDuringDraft = true;
  await elements.generateNote.onclick();
  assert.equal(organized, 2);
  assert.equal(composed, 1);
  assert.equal(row.noteBuilderInput.transcriptReviewed, false);
  await elements.rebuildNote.onclick();
  assert.equal(row.noteBuilderInput.transcriptReviewed, true);
  elements.dTranscript.value = "";
  await elements.rebuildNote.onclick();
  assert.equal(row.noteBuilderInput.transcriptReviewed, false);
  assert.equal(composed, 3);
});
