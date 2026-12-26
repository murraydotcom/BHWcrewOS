// Runs against an in-memory store. Set CREW_HOURS_TEST_DB to a scratch Postgres URL to run the same checks through the real SQL.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import rules from "../netlify/functions/lib/crew-hours.js";
import storage from "../netlify/functions/lib/crew-hours-store.js";
import { crewHoursHandler } from "../netlify/functions/crew-hours.mjs";
import access from "../netlify/functions/lib/staff-access.js";

const OWNER = { staffId: "owner", name: "Owner" }, ANA = { staffId: "ana", name: "Ana" }, BEN = { staffId: "ben", name: "Ben" };
const STAFF = [{ id: "owner", name: "Owner", active: true }, { id: "ana", name: "Ana", active: true }, { id: "ben", name: "Ben", active: true }, { id: "gone", name: "Gone", active: false }];
const at = (value) => () => Date.parse(value);
const MONDAY = at("2026-12-28T17:00:00Z"); // Monday, December 28, noon in Baltimore
const WEEK = "2026-12-20";

function memory() {
  const t = { days: [], weeks: [], log: [], patterns: [], changes: [], leave: [], totals: [] };
  const mine = (id) => (row) => id === null || row.staffId === id, copy = (value) => structuredClone(value);
  const put = (list, same, row) => { const i = list.findIndex(same); if (i < 0) list.push(copy(row)); else list[i] = copy(row); };
  const store = {
    lock: async () => {},
    days: async (id, from, to) => copy(t.days.filter((r) => mine(id)(r) && r.date >= from && r.date <= to).sort((a, b) => a.date.localeCompare(b.date))),
    putDay: async (row) => put(t.days, (r) => r.staffId === row.staffId && r.date === row.date, row),
    weeks: async (id, from, to) => copy(t.weeks.filter((r) => mine(id)(r) && r.week >= from && r.week <= to)),
    putWeek: async (row) => put(t.weeks, (r) => r.staffId === row.staffId && r.week === row.week, row),
    log: async (id, week) => copy(t.log.filter((r) => r.staffId === id && r.week === week)),
    addLog: async (row) => t.log.push(copy({ ...row, at: "2026-12-28T17:00:00Z" })),
    patterns: async (id) => copy(t.patterns.filter(mine(id)).sort((a, b) => a.from.localeCompare(b.from))),
    putPattern: async (row) => put(t.patterns, (r) => r.staffId === row.staffId && r.from === row.from, row),
    changes: async (id, from, to) => copy(t.changes.filter((r) => mine(id)(r) && r.date >= from && r.date <= to)),
    putChange: async (row) => put(t.changes, (r) => r.staffId === row.staffId && r.date === row.date, row),
    dropChange: async (id, date) => { t.changes = t.changes.filter((r) => r.staffId !== id || r.date !== date); },
    leave: async (id) => copy(t.leave.filter(mine(id))), addLeave: async (row) => t.leave.push(copy(row)),
    approvedByYear: async (id) => { const out = {}; for (const d of t.days.filter(mine(id))) if (t.weeks.some((w) => w.staffId === d.staffId && w.week === rules.weekOf(d.date) && w.status === "approved")) { const k = d.staffId + d.date.slice(0, 4); out[k] ||= { staffId: d.staffId, year: +d.date.slice(0, 4), minutes: 0 }; out[k].minutes += d.minutes; } return Object.values(out); },
    totals: async (id) => copy(t.totals.filter(mine(id)).sort((a, b) => b.year - a.year).slice(0, 1)),
    putTotals: async (row) => put(t.totals, (r) => r.staffId === row.staffId && r.year === row.year, row),
  };
  return { read: (work) => work(store), async write(work) { const before = copy(t); try { return await work(store); } catch (error) { Object.assign(t, before); throw error; } } };
}
let pool;
async function database() {
  if (!process.env.CREW_HOURS_TEST_DB) return memory();
  if (!pool) { const { default: pg } = await import("pg"); pool = new pg.Pool({ connectionString: process.env.CREW_HOURS_TEST_DB }); }
  await pool.query("DROP TABLE IF EXISTS crew_hours_days, crew_hours_weeks, crew_hours_log, crew_hours_patterns, crew_hours_schedule_changes, crew_hours_leave, crew_hours_totals");
  await pool.query(fs.readFileSync(new URL("../netlify/database/migrations/20261226190000_create_crew_hours.sql", import.meta.url), "utf8"));
  return storage.crewHoursDatabase(async () => pool);
}
test.after(() => pool?.end());
async function setup(now = MONDAY) {
  const clock = { now }, app = rules.createCrewHours({ database: await database(), staff: async () => STAFF, isOwner: (s) => s?.staffId === "owner", now: () => clock.now() });
  return { app, clock, day: (who, date, start, end, lunch = 0, extra = {}) => app.post(who, { action: "save-day", date, shifts: [{ start, end, lunch }], ...extra }), mine: async (who, week = WEEK) => (await app.get(who, { week })).mine, team: async (week = WEEK) => (await app.get(OWNER, { week })).team };
}
const refuses = (promise, status, words) => assert.rejects(promise, (error) => error.status === status && words.test(error.message));

test("lunch comes out of worked time, and short breaks count as work", async () => {
  const { day, mine } = await setup();
  await day(ANA, "2026-12-21", "09:30", "16:00", 30);
  const { week } = await mine(ANA);
  assert.equal(week.minutes, 360);
  await refuses(day(ANA, "2026-12-22", "09:30", "16:00", 15), 400, /count as time worked/);
  await refuses(day(ANA, "2026-12-22", "16:00", "09:30"), 400, /later than the start/);
  await refuses(day(ANA, "2026-12-22", "09:30", "10:00", 30), 400, /longer than the shift/);
});
test("overlapping shifts, future days and invalid dates are refused", async () => {
  const { app, day } = await setup();
  await refuses(app.post(ANA, { action: "save-day", date: "2026-12-21", shifts: [{ start: "09:00", end: "12:00" }, { start: "11:00", end: "13:00" }] }), 400, /overlap/);
  await refuses(day(ANA, "2026-12-29", "09:00", "10:00"), 400, /once the day comes/);
  await refuses(day(ANA, "2026-02-30", "09:00", "10:00"), 400, /valid date/);
});
test("each person sees only their own rows, and only the owner sees the team", async () => {
  const { app, day, mine } = await setup();
  await day(ANA, "2026-12-21", "09:00", "17:00", 60);
  assert.equal((await mine(BEN)).week.minutes, 0);
  const own = JSON.stringify(await app.get(BEN, { week: WEEK, view: "team" }));
  assert.ok(!/ana/i.test(own.replace(/"name":"Ben"/, "")));
  for (const action of ["approve", "open-week", "team-save-day", "set-schedule", "set-schedule-day", "add-leave", "export", "save-totals"])
    await refuses(app.post(BEN, { action, staffId: "ana", week: WEEK, date: "2026-12-21", reason: "x", message: "x" }), 403, /owner/);
  await refuses(app.post(ANA, { action: "constructor" }), 400, /Unknown/);
  // A staff ID sent by the browser never changes whose day is saved.
  await app.post(BEN, { action: "save-day", staffId: "ana", date: "2026-12-21", shifts: [] });
  assert.equal((await mine(ANA)).week.minutes, 420);
});
test("hours wait for approval, and an approval covers only what was on screen", async () => {
  const { app, day, mine, team } = await setup();
  for (const date of ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]) await day(ANA, date, "08:00", "17:00", 30);
  await refuses(app.post(OWNER, { action: "export", week: WEEK }), 400, /Approve at least one/);
  await app.post(ANA, { action: "send-week", week: WEEK, stamp: (await mine(ANA)).week.stamp });
  await refuses(day(ANA, "2026-12-21", "08:00", "18:00"), 409, /Take it back/);
  const seen = (await team()).people.find((p) => p.id === "ana");
  assert.equal(seen.minutes, 2550); assert.equal(seen.overtime, 150); assert.equal(seen.status, "sent");
  await app.post(ANA, { action: "take-back", week: WEEK });
  await day(ANA, "2026-12-25", "08:00", "16:00", 30);
  await refuses(app.post(OWNER, { action: "approve", staffId: "ana", week: WEEK, stamp: seen.stamp }), 409, /changed after you opened/);
  await app.post(OWNER, { action: "approve", staffId: "ana", week: WEEK, stamp: (await team()).people[0].stamp });
  await refuses(day(ANA, "2026-12-21", "08:00", "18:00"), 409, /approved/);
  const { hours, left } = await app.post(OWNER, { action: "export", week: WEEK });
  assert.deepEqual(hours.people, [{ id: "ana", name: "Ana", minutes: 2490 }]); assert.deepEqual(left, ["Ben"]);
  assert.deepEqual(hours.week, { start: "2026-12-20", end: "2026-12-26" });
  assert.equal((await mine(ANA)).totals.approvedThisYear, 2490);
});
test("a week still under way can't be approved, and an unfinished shift can't be sent", async () => {
  const { app, clock, mine, team } = await setup(at("2026-12-23T14:30:00Z"));
  await app.post(ANA, { action: "clock", direction: "in" });
  await refuses(app.post(ANA, { action: "clock", direction: "in" }), 409, /already started/);
  await refuses(app.post(ANA, { action: "send-week", week: WEEK, stamp: (await mine(ANA)).week.stamp }), 400, /finish time/);
  clock.now = at("2026-12-23T21:00:00Z");
  await app.post(ANA, { action: "clock", direction: "out", lunch: 30 });
  const { week } = await mine(ANA);
  assert.deepEqual(week.days[3].shifts, [{ start: "09:30", end: "16:00", lunch: 30 }]);
  await refuses(app.post(OWNER, { action: "approve", staffId: "ana", week: WEEK, stamp: (await team()).people[0].stamp }), 400, /once it's over/);
});
test("the owner's edits need a reason, and the person sees what changed", async () => {
  const { app, day, mine } = await setup();
  await day(ANA, "2026-12-21", "09:00", "17:00");
  const edit = { action: "team-save-day", staffId: "ana", date: "2026-12-21", shifts: [{ start: "09:00", end: "17:00", lunch: 30 }], version: 1 };
  await refuses(app.post(OWNER, edit), 400, /reason/);
  await app.post(OWNER, { ...edit, reason: "Lunch was missing" });
  const [change] = (await mine(ANA)).changedByOthers;
  assert.equal(change.by, "Owner"); assert.equal(change.reason, "Lunch was missing");
  assert.equal(change.before.shifts[0].lunch, 0); assert.equal(change.after.shifts[0].lunch, 30);
  await refuses(day(ANA, "2026-12-21", "09:00", "18:00", 0, { version: 1 }), 409, /changed somewhere else/);
});
test("a week can be sent back or reopened, and leaves the approved totals", async () => {
  const { app, day, mine, team } = await setup();
  await day(ANA, "2026-12-21", "09:00", "17:00");
  await app.post(OWNER, { action: "approve", staffId: "ana", week: WEEK, stamp: (await team()).people[0].stamp });
  await refuses(app.post(OWNER, { action: "open-week", staffId: "ana", week: WEEK }), 400, /what needs a look/);
  await app.post(OWNER, { action: "open-week", staffId: "ana", week: WEEK, message: "Check Monday" });
  const own = await mine(ANA);
  assert.equal(own.week.status, "open"); assert.equal(own.week.message, "Check Monday"); assert.equal(own.totals.approvedThisYear, 0);
  assert.deepEqual((await team()).people[0].log.map((row) => row.action), ["added", "approved", "reopened"]);
});
test("schedules repeat from their start date, and one day can differ", async () => {
  const { app, mine, team } = await setup();
  const shift = { start: "09:30", end: "16:00", lunch: 30 }, days = [null, shift, shift, shift, shift, shift, null];
  await app.post(OWNER, { action: "set-schedule", staffId: "ana", from: "2026-12-27", days });
  await app.post(OWNER, { action: "set-schedule-day", staffId: "ana", date: "2027-01-01", shift: null, note: "Office closed" });
  let own = await mine(ANA, "2026-12-27");
  assert.deepEqual(own.schedule[1].shift, shift); assert.equal(own.schedule[5].shift, null); assert.equal(own.schedule[5].note, "Office closed");
  assert.equal((await mine(ANA)).week.days[1].scheduled.shift, null);
  assert.equal((await team("2026-12-27")).people[0].scheduledMinutes, 4 * 360);
  assert.equal(own.week.minutes, 0); // A schedule never becomes hours worked.
  await app.post(OWNER, { action: "set-schedule-day", staffId: "ana", date: "2027-01-01", usual: true });
  own = await mine(ANA, "2026-12-27"); assert.deepEqual(own.schedule[5].shift, shift);
  assert.ok((await mine(BEN)).schedule.every((row) => !row.shift));
});
test("sick and safe leave follows approved hours, up to 40 a year", () => {
  assert.equal(rules.leaveBalance([{ year: 2026, minutes: 30 * 60 }], []).minutes, 60);
  assert.equal(rules.leaveBalance([{ year: 2026, minutes: 2000 * 60 }, { year: 2027, minutes: 60 * 60 }], [{ minutes: -390 }]).minutes, 2400 + 120 - 390);
});
test("pay totals reach only the person they belong to", async () => {
  const { app, mine } = await setup();
  const totals = { kind: "bhw-totals", version: 1, year: 2026, people: [{ id: "ana", through: "2026-12-25", gross: 1000.005, famli: 0, net: 800 }, { id: "stranger", through: "2026-12-25", gross: 5 }] };
  assert.deepEqual((await app.post(OWNER, { action: "save-totals", totals })).saved, ["Ana"]);
  assert.equal((await mine(ANA)).totals.pay.gross, 1000.01); assert.equal((await mine(BEN)).totals.pay, null);
  assert.ok(!JSON.stringify(await app.get(OWNER, { week: WEEK })).includes("1000"));
  await refuses(app.post(OWNER, { action: "save-totals", totals: { ...totals, people: [{ id: "ana", through: "2026-12-25", gross: -1 }] } }), 400, /doesn't look right/);
});
test("someone who left can still be paid for their last week", async () => {
  const { app, day, team } = await setup();
  await day({ staffId: "gone", name: "Gone" }, "2026-12-21", "09:00", "12:00");
  const row = (await team()).people.find((p) => p.id === "gone");
  await app.post(OWNER, { action: "approve", staffId: "gone", week: WEEK, stamp: row.stamp });
  assert.ok(!(await team("2026-12-27")).people.some((p) => p.id === "gone"));
});
test("Baltimore time holds on both sides of a clock change", () => {
  assert.deepEqual(rules.baltimore(Date.parse("2027-03-14T06:59:00Z")), { date: "2027-03-14", time: "01:59" });
  assert.deepEqual(rules.baltimore(Date.parse("2027-03-14T07:00:00Z")), { date: "2027-03-14", time: "03:00" });
  assert.deepEqual(rules.baltimore(Date.parse("2026-12-27T03:00:00Z")), { date: "2026-12-26", time: "22:00" });
});
test("the endpoint needs a session and hides internal errors", async () => {
  const handler = (session, crewHours) => crewHoursHandler({ getSession: () => session, crewHours });
  const request = new Request("https://crew.test/.netlify/functions/crew-hours");
  assert.equal((await handler(null, {})(request)).status, 401);
  const failed = await handler(ANA, { get: async () => { throw new Error("connection string"); } })(request);
  assert.equal(failed.status, 500); assert.ok(!(await failed.text()).includes("connection"));
  assert.equal(access.canManageCrewHours({ staffId: "39358075-8d30-81a2-9d5a-d2fbca3cf4b5" }), true);
  assert.equal(access.canManageCrewHours({ staffId: "39358075-8d30-8125-93b0-d54f9e1fb69b", access: "Admin" }), false);
});
test("the page is behind the CrewHQ sign-in and listed on the home page", () => {
  const read = (name) => fs.readFileSync(new URL("../" + name, import.meta.url), "utf8");
  assert.match(read("bhw-hours.html"), /crew-provider-gate\.js/);
  assert.match(read("hq-home.mjs"), /\/bhw-hours\.html/);
  assert.ok(!/\$\d{2}(\.\d{2})?\s*(an hour|\/h)/i.test(read("bhw-hours.html") + read("bhw-hours.mjs")));
});
