// CrewHQ → Charm guided handoff. Synthetic patient BHW0000 only.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { inflateRawSync } from "node:zlib";
import { buildEncounterPacket } from "../engine/encounter-workflow.mjs";
import { CHARM_PACKET_SCHEMA, buildCharmPacket } from "../engine/encounter-pilot.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const NOW = new Date("2026-12-13T16:00:00Z");

function approvedSyntheticEncounter({ charmPatientId = "", ...extra } = {}) {
  const encounter = buildEncounterPacket({
    id: "ENC-BHW0000-1",
    bhwPatientId: "BHW0000",
    provider: "Amaris Murray",
    completedAt: "2026-12-12T15:00:00Z",
    note: "Synthetic approved note for the BHW0000 training patient.",
    codes: ["99214"],
    diagnoses: ["I10"],
    ...extra,
  });
  encounter.providerApproved = true;
  // The workflow page adds this right before sending (guidedCharmInput).
  if (charmPatientId) encounter.charmPatientId = charmPatientId;
  encounter.clinicalAudit = { status: "resolved", rawReport: "Audit complete", findings: [] };
  return encounter;
}

test("guided Charm packet for BHW0000 carries the exact-match fields the bridge requires", () => {
  const encounter = approvedSyntheticEncounter({ charmPatientId: "BHW0000" });
  const result = buildCharmPacket(encounter, NOW);
  assert.equal(result.ok, true, result.reasons.join(" "));
  const packet = result.packet;
  assert.equal(packet.schema, CHARM_PACKET_SCHEMA);
  assert.equal(packet.schema, "bhw-charm-draft/v2");
  assert.equal(packet.approved, true);
  assert.equal(packet.handoffMode, "guided_exact_match");
  assert.equal(packet.charmPatientId, "BHW0000");
  assert.equal(packet.dateOfService, "2026-12-12");
  assert.equal(packet.provider, "Amaris Murray");
  assert.deepEqual(packet.codes, ["99214"]);
  assert.deepEqual(packet.diagnoses, ["I10"]);
  assert.equal(packet.match.charmPatientId, "BHW0000");
  assert.equal(packet.match.encounterId, "ENC-BHW0000-1");
  assert.equal("signed" in packet, false);
});

test("guided Charm packet stops without approval or without a Charm Patient Record ID", () => {
  const unapproved = approvedSyntheticEncounter({ charmPatientId: "BHW0000" });
  unapproved.providerApproved = false;
  assert.equal(buildCharmPacket(unapproved, NOW).ok, false);

  const noId = approvedSyntheticEncounter();
  const result = buildCharmPacket(noId, NOW);
  assert.equal(result.ok, false);
  assert.match(result.reasons.join(" "), /Charm Patient Record ID/);
});

test("the CrewHQ workflow page sends the packet to the bridge and falls back to the BHW patient ID", () => {
  const app = read("provider/workflow-app.mjs");
  assert.match(app, /const CHARM_PAGE_SOURCE = "bhw-crewhq";/);
  assert.match(app, /id="startCharm"/);
  assert.match(app, /type: "BHW_CHARM_HANDOFF_START"/);
  assert.match(app, /patient\?\.mrn \|\| encounter\.bhwPatientId/);
  assert.match(app, /\$\("startCharm"\)\.onclick/);
});

test("the bridge extension runs on the CrewHQ workflow page", () => {
  const manifest = JSON.parse(read("extensions/bhw-charm-bridge/manifest.json"));
  const bhwScript = manifest.content_scripts.find((entry) => entry.js.includes("bhw-content.js"));
  assert.ok(bhwScript.matches.includes("https://crewhq.bhwmedical.org/provider/workflow*"));
  assert.ok(manifest.host_permissions.includes("https://crewhq.bhwmedical.org/*"));
  const background = read("extensions/bhw-charm-bridge/background.js");
  assert.match(background, /"https:\/\/crewhq\.bhwmedical\.org\/provider\/workflow\*"/);
});

test("the bridge's page listener accepts CrewHQ's messages and ignores other sources", () => {
  const script = read("extensions/bhw-charm-bridge/bhw-content.js");
  const listeners = [];
  const sent = [];
  const window = {
    addEventListener(type, listener) { if (type === "message") listeners.push(listener); },
    postMessage() {},
  };
  const context = {
    window,
    location: { origin: "https://crewhq.bhwmedical.org" },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage(message, callback) { sent.push(message); callback?.({ ok: true }); },
        onMessage: { addListener() {} },
      },
    },
  };
  vm.runInNewContext(script, context);
  const pageReadyCount = sent.length;
  const deliver = (data) => listeners.forEach((listener) => listener({ source: window, origin: "https://crewhq.bhwmedical.org", data }));
  deliver({ source: "some-other-page", type: "BHW_CHARM_HANDOFF_START", packet: {} });
  assert.equal(sent.length, pageReadyCount);
  deliver({ source: "bhw-crewhq", type: "BHW_CHARM_HANDOFF_START", requestId: "r1", packet: { schema: "bhw-charm-draft/v2" } });
  assert.equal(sent.length, pageReadyCount + 1);
  assert.equal(sent.at(-1).type, "BHW_CHARM_HANDOFF_START");
});

function unzipEntries(buffer) {
  const entries = new Map();
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString("utf8", offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    const data = buffer.subarray(start, start + compressedSize);
    entries.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    offset = start + compressedSize;
  }
  return entries;
}

test("the Bridge setup download exists and matches the extension source", () => {
  const setup = read("provider/charm-bridge-setup.html");
  assert.match(setup, /href="\.\.\/downloads\/bhw-charm-bridge-pilot\.zip"/);
  const zip = unzipEntries(readFileSync(new URL("downloads/bhw-charm-bridge-pilot.zip", root)));
  const files = readdirSync(new URL("extensions/bhw-charm-bridge/", root)).sort();
  assert.deepEqual([...zip.keys()].sort(), files.map((file) => `bhw-charm-bridge/${file}`));
  for (const file of files) {
    assert.equal(zip.get(`bhw-charm-bridge/${file}`).toString("utf8"), read(`extensions/bhw-charm-bridge/${file}`), file);
  }
});
