import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { mock } from "node:test";
import { hideCrewToast, showCrewToast, toastDuration } from "../shared/crew-toast.mjs";

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

function fakeToast() {
  const classes = new Set();
  const styles = [];
  const ownerDocument = {
    getElementById: (id) => styles.find((style) => style.id === id) || null,
    createElement: () => ({}),
    head: { append: (style) => styles.push(style) },
  };
  return {
    ownerDocument, styles, textContent: "",
    classList: { add: (...names) => names.forEach((name) => classes.add(name)), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) },
  };
}

test("messages stay up long enough to read, and longer when they are longer", () => {
  assert.equal(toastDuration("Saved."), 12000);
  assert.equal(toastDuration("x".repeat(200)), 24000);
  assert.equal(toastDuration("x".repeat(9000)), 30000);
  assert.equal(toastDuration("Saved.", 15000), 15000);
});

test("a message closes on tap, and a newer message is not closed by the older timer", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const toast = fakeToast();
    showCrewToast(toast, "First");
    assert.equal(toast.textContent, "First");
    assert.ok(toast.classList.contains("on"));
    toast.onclick();
    assert.ok(!toast.classList.contains("on"));
    showCrewToast(toast, "Second");
    mock.timers.tick(8000);
    showCrewToast(toast, "Third");
    mock.timers.tick(8000);
    assert.ok(toast.classList.contains("on"));
    mock.timers.tick(4000);
    assert.ok(!toast.classList.contains("on"));
    assert.equal(toast.styles.length, 1);
    hideCrewToast(toast);
  } finally { mock.timers.reset(); }
});

test("CrewHQ pages share one message helper", async () => {
  for (const app of ["patient-registry", "transcription", "workflow"]) {
    const source = await read(`provider/${app}-app.mjs`);
    assert.match(source, /import \{ showCrewToast \} from "\.\.\/shared\/crew-toast\.mjs"/, app);
    assert.doesNotMatch(source, /toastTimer/, app);
  }
});

test("the phone button folds Back, CrewHQ and Staff Chat on small CrewHQ screens only", async () => {
  const [dock, launcher] = await Promise.all([read("crew-phone-dock.js"), read("staff-chat-launcher.js")]);
  assert.match(launcher, /if \(localCrew && [^\n]+crew-phone-dock\.js/);
  assert.match(launcher, /toggleAttribute\("data-open", opened\)/);
  assert.match(launcher, /toggleAttribute\("data-unread"/);
  assert.match(dock, /@media screen and \(max-width:640px\)/);
  assert.match(dock, /\.bhw-system-navigation-fallback,#bhw-staff-chat-launcher/);
  assert.match(dock, /Show Back, CrewHQ and Staff Chat/);
  assert.doesNotMatch(dock, /crewos_token|fetch\(/);
});
