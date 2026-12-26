// SQL for staff hours. Rules live in crew-hours.js; this file only reads and writes rows.
const day = "YYYY-MM-DD";
const json = (value) => JSON.stringify(value ?? null);

function crewHoursStore(client) {
  const rows = async (sql, values) => (await client.query(sql, values)).rows;
  return {
    // One writer per person at a time, so two devices cannot overwrite each other.
    lock: (staffId) => rows("SELECT pg_advisory_xact_lock(hashtextextended($1, 20261226))", [`crew-hours:${staffId}`]),
    days: (staffId, from, to) => rows(
      `SELECT staff_id AS "staffId", to_char(work_date, '${day}') AS date, shifts, note, minutes, version
       FROM crew_hours_days WHERE ($1::text IS NULL OR staff_id = $1) AND work_date BETWEEN $2 AND $3 ORDER BY work_date`, [staffId, from, to]),
    putDay: (row) => rows(
      `INSERT INTO crew_hours_days (staff_id, work_date, shifts, note, minutes, version) VALUES ($1, $2, $3::jsonb, $4, $5, $6)
       ON CONFLICT (staff_id, work_date) DO UPDATE SET shifts = EXCLUDED.shifts, note = EXCLUDED.note,
         minutes = EXCLUDED.minutes, version = EXCLUDED.version, updated_at = NOW()`,
      [row.staffId, row.date, json(row.shifts), row.note, row.minutes, row.version]),
    weeks: (staffId, from, to) => rows(
      `SELECT staff_id AS "staffId", to_char(week_start, '${day}') AS week, status, minutes, message,
         sent_at AS "sentAt", approved_at AS "approvedAt", approved_by AS "approvedBy", exported_at AS "exportedAt"
       FROM crew_hours_weeks WHERE ($1::text IS NULL OR staff_id = $1) AND week_start BETWEEN $2 AND $3 ORDER BY week_start`, [staffId, from, to]),
    putWeek: (row) => rows(
      `INSERT INTO crew_hours_weeks (staff_id, week_start, status, minutes, message, sent_at, approved_at, approved_by, exported_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (staff_id, week_start) DO UPDATE SET status = EXCLUDED.status, minutes = EXCLUDED.minutes, message = EXCLUDED.message,
         sent_at = EXCLUDED.sent_at, approved_at = EXCLUDED.approved_at, approved_by = EXCLUDED.approved_by,
         exported_at = EXCLUDED.exported_at, updated_at = NOW()`,
      [row.staffId, row.week, row.status, row.minutes || 0, row.message || "", row.sentAt || null, row.approvedAt || null, row.approvedBy || null, row.exportedAt || null]),
    log: (staffId, week) => rows(
      `SELECT to_char(work_date, '${day}') AS date, action, actor_id AS "actorId", actor_name AS "actorName",
         before_value AS before, after_value AS after, reason, created_at AS at
       FROM crew_hours_log WHERE staff_id = $1 AND week_start = $2 ORDER BY id`, [staffId, week]),
    addLog: (row) => rows(
      `INSERT INTO crew_hours_log (staff_id, week_start, work_date, action, actor_id, actor_name, before_value, after_value, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)`,
      [row.staffId, row.week, row.date || null, row.action, row.actorId, row.actorName, json(row.before), json(row.after), row.reason || ""]),
    patterns: (staffId) => rows(
      `SELECT staff_id AS "staffId", to_char(from_date, '${day}') AS "from", days
       FROM crew_hours_patterns WHERE ($1::text IS NULL OR staff_id = $1) ORDER BY from_date`, [staffId]),
    putPattern: (row) => rows(
      `INSERT INTO crew_hours_patterns (staff_id, from_date, days, updated_by) VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (staff_id, from_date) DO UPDATE SET days = EXCLUDED.days, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [row.staffId, row.from, json(row.days), row.by]),
    changes: (staffId, from, to) => rows(
      `SELECT staff_id AS "staffId", to_char(work_date, '${day}') AS date, shift, note
       FROM crew_hours_schedule_changes WHERE ($1::text IS NULL OR staff_id = $1) AND work_date BETWEEN $2 AND $3`, [staffId, from, to]),
    putChange: (row) => rows(
      `INSERT INTO crew_hours_schedule_changes (staff_id, work_date, shift, note, updated_by) VALUES ($1, $2, $3::jsonb, $4, $5)
       ON CONFLICT (staff_id, work_date) DO UPDATE SET shift = EXCLUDED.shift, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [row.staffId, row.date, json(row.shift), row.note || "", row.by]),
    dropChange: (staffId, date) => rows("DELETE FROM crew_hours_schedule_changes WHERE staff_id = $1 AND work_date = $2", [staffId, date]),
    leave: (staffId) => rows(
      `SELECT staff_id AS "staffId", to_char(leave_date, '${day}') AS date, minutes, note
       FROM crew_hours_leave WHERE ($1::text IS NULL OR staff_id = $1) ORDER BY leave_date, id`, [staffId]),
    addLeave: (row) => rows("INSERT INTO crew_hours_leave (staff_id, leave_date, minutes, note, created_by) VALUES ($1, $2, $3, $4, $5)",
      [row.staffId, row.date, row.minutes, row.note || "", row.by]),
    // Minutes in approved weeks, by the calendar year of the day worked.
    approvedByYear: (staffId) => rows(
      `SELECT d.staff_id AS "staffId", EXTRACT(YEAR FROM d.work_date)::int AS year, SUM(d.minutes)::int AS minutes
       FROM crew_hours_days d JOIN crew_hours_weeks w ON w.staff_id = d.staff_id AND w.status = 'approved'
         AND w.week_start = d.work_date - EXTRACT(DOW FROM d.work_date)::int
       WHERE ($1::text IS NULL OR d.staff_id = $1) GROUP BY 1, 2`, [staffId]),
    totals: (staffId) => rows(
      `SELECT staff_id AS "staffId", year, totals, updated_at AS "updatedAt" FROM crew_hours_totals WHERE staff_id = $1 ORDER BY year DESC LIMIT 1`, [staffId]),
    putTotals: (row) => rows(
      `INSERT INTO crew_hours_totals (staff_id, year, totals, updated_by) VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (staff_id, year) DO UPDATE SET totals = EXCLUDED.totals, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [row.staffId, row.year, json(row.totals), row.by]),
  };
}

function crewHoursDatabase(getPool) {
  return {
    async read(work) { return work(crewHoursStore(await getPool())); },
    async write(work) {
      const client = await (await getPool()).connect();
      try {
        await client.query("BEGIN");
        const result = await work(crewHoursStore(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

module.exports = { crewHoursStore, crewHoursDatabase };
