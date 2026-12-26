-- Staff hours, schedules and running totals for /bhw-hours.html.
-- No pay rates, tax IDs, bank details or patient information belong here.
CREATE TABLE IF NOT EXISTS crew_hours_days (
  staff_id TEXT NOT NULL,
  work_date DATE NOT NULL,
  shifts JSONB NOT NULL DEFAULT '[]'::jsonb,
  note TEXT NOT NULL DEFAULT '',
  minutes INTEGER NOT NULL DEFAULT 0 CHECK (minutes BETWEEN 0 AND 1440),
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (staff_id, work_date)
);
CREATE INDEX IF NOT EXISTS crew_hours_days_date_idx ON crew_hours_days (work_date);

CREATE TABLE IF NOT EXISTS crew_hours_weeks (
  staff_id TEXT NOT NULL,
  week_start DATE NOT NULL CHECK (EXTRACT(DOW FROM week_start) = 0),
  status TEXT NOT NULL CHECK (status IN ('open', 'sent', 'approved')),
  minutes INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  sent_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  approved_by TEXT,
  exported_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (staff_id, week_start)
);

-- Append-only: one row for each change, with what it was before and after.
CREATE TABLE IF NOT EXISTS crew_hours_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id TEXT NOT NULL,
  week_start DATE NOT NULL,
  work_date DATE,
  action TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  before_value JSONB,
  after_value JSONB,
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS crew_hours_log_week_idx ON crew_hours_log (staff_id, week_start, id);

CREATE TABLE IF NOT EXISTS crew_hours_patterns (
  staff_id TEXT NOT NULL,
  from_date DATE NOT NULL,
  days JSONB NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (staff_id, from_date)
);

CREATE TABLE IF NOT EXISTS crew_hours_schedule_changes (
  staff_id TEXT NOT NULL,
  work_date DATE NOT NULL,
  shift JSONB,
  note TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (staff_id, work_date)
);

CREATE TABLE IF NOT EXISTS crew_hours_leave (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id TEXT NOT NULL,
  leave_date DATE NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes <> 0 AND minutes BETWEEN -6000 AND 6000),
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS crew_hours_leave_staff_idx ON crew_hours_leave (staff_id, leave_date);

-- Year totals that the practice owner chooses to show each person.
CREATE TABLE IF NOT EXISTS crew_hours_totals (
  staff_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  totals JSONB NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (staff_id, year)
);
