// Rules for staff hours, schedules and running totals (/bhw-hours.html).
// Each person reads and writes only their own rows. The practice owner reviews, approves and sets schedules.
// Times are clock times in Baltimore, stored as "HH:MM". The pay week runs Sunday to Saturday.

const ZONE = "America/New_York";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const TOTAL_FIELDS = ["gross", "net", "federal", "ss", "medicare", "maryland", "famli", "retirementPretax", "retirementRoth", "retirementMatch"];
const LEAVE_YEAR_MINUTES = 40 * 60; // Maryland Labor and Employment 3-1304: up to 40 hours earned a year, at 1 hour for each 30 worked.

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const text = (value, max) => String(value ?? "").trim().slice(0, max);
const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

function addDays(date, count) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}
function checkDate(date) {
  if (!DAY.test(String(date)) || addDays(String(date), 0) !== date) fail(400, "Choose a valid date.");
  return date;
}
const weekOf = (date) => addDays(date, -new Date(`${date}T12:00:00Z`).getUTCDay());
function baltimore(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(now)).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function checkLunch(lunch, length) {
  const value = Number(lunch || 0);
  // 29 CFR 785.18 counts breaks of about 5 to 20 minutes as time worked; 785.19 treats 30 minutes off duty as an unpaid meal.
  if (!Number.isInteger(value) || value < 0 || (value > 0 && value < 30) || value > 180) fail(400, "Lunch can be none, or 30 minutes to 3 hours. Shorter breaks count as time worked.");
  if (length !== null && value >= length) fail(400, "Lunch is longer than the shift.");
  return value;
}
function checkShifts(input, { allowOpen = true, max = 4 } = {}) {
  if (!Array.isArray(input) || input.length > max) fail(400, `Add up to ${max} shifts for one day.`);
  const shifts = input.map((shift) => {
    const start = String(shift?.start || ""), end = String(shift?.end || "");
    if (!TIME.test(start)) fail(400, "Add a start time for each shift.");
    if (!end && allowOpen) return { start, end: "", lunch: checkLunch(shift.lunch, null) };
    if (!TIME.test(end)) fail(400, "Add a finish time for each shift.");
    const length = toMinutes(end) - toMinutes(start);
    if (length <= 0) fail(400, "The finish time needs to be later than the start time.");
    return { start, end, lunch: checkLunch(shift.lunch, length) };
  }).sort((a, b) => a.start.localeCompare(b.start));
  shifts.forEach((shift, index) => {
    const next = shifts[index + 1];
    if (next && (!shift.end || shift.end > next.start)) fail(400, "Two shifts on this day overlap. Check the times.");
  });
  return shifts;
}
const workedMinutes = (shifts) => shifts.reduce((sum, shift) => sum + (shift.end ? toMinutes(shift.end) - toMinutes(shift.start) - shift.lunch : 0), 0);
const sameShifts = (a, b) => JSON.stringify((a || []).map(({ start, end, lunch }) => [start, end, lunch])) === JSON.stringify((b || []).map(({ start, end, lunch }) => [start, end, lunch]));

function checkPattern(days) {
  if (!Array.isArray(days) || days.length !== 7) fail(400, "A schedule needs all 7 days.");
  return days.map((shift) => (shift ? checkShifts([shift], { allowOpen: false, max: 1 })[0] : null));
}
function scheduleFor(date, patterns, changes) {
  const change = changes.find((row) => row.date === date);
  if (change) return { date, shift: change.shift || null, note: change.note || "", changed: true };
  const pattern = patterns.filter((row) => row.from <= date).at(-1);
  return { date, shift: pattern?.days?.[new Date(`${date}T12:00:00Z`).getUTCDay()] || null, note: "", changed: false };
}
const scheduleRange = (from, count, patterns, changes) => Array.from({ length: count }, (_, index) => scheduleFor(addDays(from, index), patterns, changes));

function leaveBalance(years, entries) {
  const earned = years.reduce((sum, row) => sum + Math.min(LEAVE_YEAR_MINUTES, Math.floor(row.minutes / 30)), 0);
  return { earned, adjusted: entries.reduce((sum, row) => sum + row.minutes, 0), minutes: earned + entries.reduce((sum, row) => sum + row.minutes, 0) };
}
// Changes whenever any day in the week changes, so an approval applies only to what was on screen.
const stampOf = (days) => days.map((row) => `${row.date}:${row.version}`).join("|");

function weekView(week, days, row, today) {
  const list = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(week, index), saved = days.find((entry) => entry.date === date);
    return { date, shifts: saved?.shifts || [], note: saved?.note || "", minutes: saved?.minutes || 0, version: saved?.version || 0 };
  });
  const minutes = list.reduce((sum, entry) => sum + entry.minutes, 0);
  return {
    week, end: addDays(week, 6), today, days: list, minutes, overtime: Math.max(0, minutes - 2400),
    status: row?.status || "open", message: row?.message || "", sentAt: row?.sentAt || null, approvedAt: row?.approvedAt || null,
    exportedAt: row?.exportedAt || null, unfinished: list.filter((entry) => entry.shifts.some((shift) => !shift.end)).map((entry) => entry.date),
    stamp: stampOf(days),
  };
}

function createCrewHours({ database, staff, isOwner, now = Date.now }) {
  // Includes people who have left, so their last hours can still be approved and paid.
  const people = async () => (await staff()).filter((person) => !isOwner({ staffId: person.id }))
    .map(({ id, name, active }) => ({ id, name, active: Boolean(active) })).sort((a, b) => a.name.localeCompare(b.name));
  const needOwner = (session) => { if (!isOwner(session)) fail(403, "Only the practice owner can do this."); };
  const needPerson = async (staffId) => (await people()).find((person) => person.id === staffId) || fail(404, "That person isn't on the staff list.");
  const actor = (session) => ({ actorId: session.staffId, actorName: text(session.name, 120) || "Staff" });

  async function loadWeek(store, staffId, week) {
    const [days, rows] = [await store.days(staffId, week, addDays(week, 6)), await store.weeks(staffId, week, week)];
    return { days, row: rows[0] || null, view: weekView(week, days, rows[0], baltimore(now()).date) };
  }
  async function saveDay(store, session, staffId, { date, shifts, note, version, reason }) {
    checkDate(date);
    const { date: today } = baltimore(now());
    if (date > today) fail(400, "Hours can be added once the day comes.");
    if (date < addDays(today, -400)) fail(400, "That day is too far back to change here.");
    const week = weekOf(date), own = session.staffId === staffId;
    const { days, row } = await loadWeek(store, staffId, week);
    const status = row?.status || "open";
    if (status === "approved") fail(409, own ? "This week is approved. Ask Amaris to reopen it." : "Reopen this week before changing it.");
    if (status === "sent" && own) fail(409, "This week was sent. Take it back first, then make your change.");
    const before = days.find((entry) => entry.date === date);
    if (version !== undefined && Number(version) !== (before?.version || 0)) fail(409, "This day was changed somewhere else. Refresh to see the newest hours.");
    const clean = checkShifts(shifts);
    const saved = { staffId, date, shifts: clean, note: note === undefined ? before?.note || "" : text(note, 300), minutes: workedMinutes(clean), version: (before?.version || 0) + 1 };
    if (before && sameShifts(before.shifts, saved.shifts) && before.note === saved.note) return;
    await store.putDay(saved);
    await store.addLog({ staffId, week, date, action: before ? "changed" : "added", ...actor(session), before: before ? { shifts: before.shifts, note: before.note } : null, after: { shifts: saved.shifts, note: saved.note }, reason });
    if (row) await store.putWeek({ ...row, minutes: 0 });
  }

  // ---- what each person sees: only their own rows ----
  async function mine(session, week) {
    const staffId = session.staffId;
    return database.read(async (store) => {
      const { date: today } = baltimore(now());
      const [{ view }, patterns, changes, log, years, leave, totals] = await Promise.all([
        loadWeek(store, staffId, week), store.patterns(staffId), store.changes(staffId, week < weekOf(today) ? week : weekOf(today), addDays(week > today ? week : today, 41)),
        store.log(staffId, week), store.approvedByYear(staffId), store.leave(staffId), store.totals(staffId)]);
      return {
        week: { ...view, days: view.days.map((entry) => ({ ...entry, scheduled: scheduleFor(entry.date, patterns, changes) })) },
        schedule: scheduleRange(weekOf(today), 28, patterns, changes),
        changedByOthers: log.filter((row) => row.actorId !== staffId).map(({ date, action, actorName, before, after, reason, at }) => ({ date, action, by: actorName, before, after, reason, at })),
        totals: { approvedThisYear: years.find((row) => row.year === Number(today.slice(0, 4)))?.minutes || 0, leave: leaveBalance(years, leave), leaveLog: leave.map(({ date, minutes, note }) => ({ date, minutes, note })), pay: totals[0] ? { year: totals[0].year, ...totals[0].totals, updatedAt: totals[0].updatedAt } : null },
      };
    });
  }

  // ---- what the owner sees ----
  async function team(session, week) {
    needOwner(session);
    const everyone = await people();
    return database.read(async (store) => {
      const end = addDays(week, 6), today = baltimore(now()).date;
      const [days, weeks, patterns, changes, years, leave, waiting] = await Promise.all([
        store.days(null, week, end), store.weeks(null, week, week), store.patterns(null), store.changes(null, week, addDays(week, 13)), store.approvedByYear(null), store.leave(null), store.weeks(null, addDays(today, -400), today)]);
      const list = everyone.filter((person) => person.active || days.some((row) => row.staffId === person.id));
      const logs = await Promise.all(list.map((person) => store.log(person.id, week)));
      return {
        week, end, today,
        waiting: waiting.filter((row) => row.status === "sent").map((row) => ({ week: row.week, name: everyone.find((person) => person.id === row.staffId)?.name })).filter((row) => row.name),
        people: list.map((person, index) => {
          const own = (rows) => rows.filter((row) => row.staffId === person.id);
          const view = weekView(week, own(days), own(weeks)[0], today), plan = own(patterns), swaps = own(changes);
          return {
            ...person, ...view,
            days: view.days.map((entry) => ({ ...entry, scheduled: scheduleFor(entry.date, plan, swaps) })),
            scheduledMinutes: scheduleRange(week, 7, plan, swaps).reduce((sum, entry) => sum + (entry.shift ? workedMinutes([entry.shift]) : 0), 0),
            pattern: plan.filter((row) => row.from <= end).at(-1) || null, nextPattern: plan.find((row) => row.from > end) || null,
            leave: leaveBalance(own(years), own(leave)),
            log: logs[index].map(({ date, action, actorName, before, after, reason, at }) => ({ date, action, by: actorName, before, after, reason, at })),
          };
        }),
      };
    });
  }

  const actions = {
    "save-day": (session, body) => database.write(async (store) => {
      await store.lock(session.staffId);
      await saveDay(store, session, session.staffId, body);
    }),
    // One tap at the start and end of the day. The server's clock decides the time.
    clock: (session, body) => database.write(async (store) => {
      await store.lock(session.staffId);
      const { date, time } = baltimore(now()), day = (await store.days(session.staffId, date, date))[0], shifts = (day?.shifts || []).map((shift) => ({ ...shift }));
      const open = shifts.find((shift) => !shift.end);
      if (body.direction === "in") {
        if (open) fail(409, "You already started. Tap Finish now when you're done.");
        shifts.push({ start: time, end: "", lunch: 0 });
      } else if (body.direction === "out") {
        if (!open) fail(409, "There isn't a started shift for today. Add the times on the day instead.");
        open.end = time; open.lunch = body.lunch || 0;
      } else fail(400, "Choose start or finish.");
      await saveDay(store, session, session.staffId, { date, shifts, version: day?.version || 0 });
    }),
    "send-week": (session, body) => database.write(async (store) => {
      await store.lock(session.staffId);
      const week = weekOf(checkDate(body.week)), { days, row, view } = await loadWeek(store, session.staffId, week);
      if (view.status !== "open") fail(409, "This week was already sent.");
      if (view.unfinished.length) fail(400, "Add a finish time to each shift before you send the week.");
      if (!view.minutes) fail(400, "Add your hours before you send the week.");
      if (stampOf(days) !== body.stamp) fail(409, "These hours were changed somewhere else. Refresh, check them, then send.");
      await store.putWeek({ ...(row || {}), staffId: session.staffId, week, status: "sent", minutes: view.minutes, message: "", sentAt: new Date(now()), approvedAt: null, approvedBy: null });
      await store.addLog({ staffId: session.staffId, week, action: "sent", ...actor(session), after: { minutes: view.minutes } });
    }),
    "take-back": (session, body) => database.write(async (store) => {
      await store.lock(session.staffId);
      const week = weekOf(checkDate(body.week)), { row, view } = await loadWeek(store, session.staffId, week);
      if (view.status !== "sent") fail(409, view.status === "approved" ? "This week is approved. Ask Amaris to reopen it." : "This week hasn't been sent.");
      await store.putWeek({ ...row, status: "open", sentAt: null });
      await store.addLog({ staffId: session.staffId, week, action: "taken back", ...actor(session) });
    }),

    "team-save-day": async (session, body) => {
      needOwner(session); await needPerson(body.staffId);
      const reason = text(body.reason, 300); if (!reason) fail(400, "Add a short reason. The person can see it.");
      return database.write(async (store) => { await store.lock(body.staffId); await saveDay(store, session, body.staffId, { ...body, reason }); });
    },
    approve: async (session, body) => {
      needOwner(session); await needPerson(body.staffId);
      return database.write(async (store) => {
        await store.lock(body.staffId);
        const week = weekOf(checkDate(body.week)), { days, row, view } = await loadWeek(store, body.staffId, week);
        if (view.status === "approved") fail(409, "This week is already approved.");
        if (addDays(week, 6) >= baltimore(now()).date) fail(400, "A week can be approved once it's over.");
        if (view.unfinished.length) fail(400, "A shift is missing its finish time.");
        if (!view.minutes) fail(400, "There are no hours to approve.");
        if (stampOf(days) !== body.stamp) fail(409, "These hours changed after you opened them. Refresh and check them again.");
        await store.putWeek({ ...(row || {}), staffId: body.staffId, week, status: "approved", minutes: view.minutes, message: "", approvedAt: new Date(now()), approvedBy: session.staffId, exportedAt: null });
        await store.addLog({ staffId: body.staffId, week, action: "approved", ...actor(session), after: { minutes: view.minutes } });
      });
    },
    // Sends a week back, or reopens one that was approved.
    "open-week": async (session, body) => {
      needOwner(session); await needPerson(body.staffId);
      const message = text(body.message, 300); if (!message) fail(400, "Say what needs a look. The person can see it.");
      return database.write(async (store) => {
        await store.lock(body.staffId);
        const week = weekOf(checkDate(body.week)), { row, view } = await loadWeek(store, body.staffId, week);
        if (view.status === "open") fail(409, "This week is already open.");
        await store.putWeek({ ...row, status: "open", message, sentAt: null, approvedAt: null, approvedBy: null, exportedAt: null });
        await store.addLog({ staffId: body.staffId, week, action: view.status === "approved" ? "reopened" : "sent back", ...actor(session), reason: message });
      });
    },
    "set-schedule": async (session, body) => {
      needOwner(session); await needPerson(body.staffId);
      const from = checkDate(body.from), days = checkPattern(body.days);
      return database.write(async (store) => { await store.lock(body.staffId); await store.putPattern({ staffId: body.staffId, from, days, by: session.staffId }); });
    },
    "set-schedule-day": async (session, body) => {
      needOwner(session); await needPerson(body.staffId);
      const date = checkDate(body.date), shift = body.shift ? checkShifts([body.shift], { allowOpen: false, max: 1 })[0] : null;
      return database.write(async (store) => {
        await store.lock(body.staffId);
        if (body.usual) return store.dropChange(body.staffId, date);
        return store.putChange({ staffId: body.staffId, date, shift, note: text(body.note, 200), by: session.staffId });
      });
    },
    "add-leave": async (session, body) => {
      needOwner(session); await needPerson(body.staffId);
      const minutes = Math.round(Number(body.hours) * 60), date = checkDate(body.date);
      if (!Number.isFinite(minutes) || !minutes || Math.abs(minutes) > 6000) fail(400, "Enter the hours to add or take away.");
      return database.write((store) => store.addLeave({ staffId: body.staffId, date, minutes, note: text(body.note, 200), by: session.staffId }));
    },
    // Approved hours for the private payroll page. No pay is included.
    export: async (session, body) => {
      needOwner(session);
      const week = weekOf(checkDate(body.week)), list = await people();
      return database.write(async (store) => {
        const rows = (await store.weeks(null, week, week)).filter((row) => row.status === "approved" && list.some((person) => person.id === row.staffId));
        if (!rows.length) fail(400, "Approve at least one person's week first.");
        for (const row of rows) await store.putWeek({ ...row, exportedAt: new Date(now()) });
        return { hours: { kind: "bhw-hours", version: 1, week: { start: week, end: addDays(week, 6) }, made: new Date(now()).toISOString(), people: rows.map((row) => ({ id: row.staffId, name: list.find((person) => person.id === row.staffId).name, minutes: row.minutes })) },
          left: list.filter((person) => person.active && !rows.some((row) => row.staffId === person.id)).map((person) => person.name) };
      });
    },
    // Year totals the owner brings back from the payroll page, so each person can see their own.
    "save-totals": async (session, body) => {
      needOwner(session);
      const data = body.totals, list = await people();
      if (data?.kind !== "bhw-totals" || data.version !== 1 || !Array.isArray(data.people) || data.people.length > 100) fail(400, "That isn't a totals code from the payroll page.");
      const year = Number(data.year); if (!Number.isInteger(year) || year < 2026 || year > 2100) fail(400, "The totals code has no valid year.");
      const rows = data.people.filter((row) => list.some((person) => person.id === row.id)).map((row) => {
        const totals = {};
        for (const field of TOTAL_FIELDS) { const value = Number(row[field] ?? 0); if (!Number.isFinite(value) || value < 0 || value > 10000000) fail(400, "The totals code has a number that doesn't look right."); totals[field] = Math.round(value * 100) / 100; }
        totals.through = checkDate(row.through);
        return { staffId: row.id, year, totals, by: session.staffId };
      });
      if (!rows.length) fail(400, "Nobody in that code matches the staff list.");
      return database.write(async (store) => { for (const row of rows) await store.putTotals(row); return { saved: rows.map((row) => list.find((person) => person.id === row.staffId).name) }; });
    },
  };

  return {
    async get(session, { week, view }) {
      const owner = isOwner(session), today = baltimore(now()).date;
      // The owner opens on last week, because that's the one ready to approve.
      const start = weekOf(week ? checkDate(week) : owner && view !== "mine" ? addDays(today, -7) : today);
      return { me: { id: session.staffId, name: session.name, owner }, ...(owner && view !== "mine" ? { team: await team(session, start) } : { mine: await mine(session, start) }) };
    },
    async post(session, body) {
      const action = Object.hasOwn(actions, body?.action) ? actions[body.action] : fail(400, "Unknown request.");
      return (await action(session, body)) || {};
    },
  };
}

module.exports = { createCrewHours, checkShifts, workedMinutes, scheduleFor, leaveBalance, baltimore, weekOf, addDays };
