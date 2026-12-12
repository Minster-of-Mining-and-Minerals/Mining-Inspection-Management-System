"use strict";

/**
 * The one rule behind the dashboard's workload numbers (status chart, Completed / Overdue /
 * In progress, teams, sectors) and the inspection lists they link to (date_field=active):
 *   - completed: submitted in the period
 *   - not submitted yet: every one whose round started by the end of the period, however long ago
 * So a long round keeps showing what is left in every period, and "completed" is the period's own work.
 *
 * `table`: SQL name of the inspections table; `from` / `to`: SQL for the days (a quoted
 * YYYY-MM-DD the caller has validated, or a :replacement), or null for an open end.
 */
const activePeriodSql = (table, from, to) => {
  const submittedDay = `(${table}.submitted_at AT TIME ZONE 'Africa/Addis_Ababa')::date`;
  const out = [];
  if (to) out.push(`${table}.occurrence_date <= ${to}`);
  if (from) out.push(`(${table}.status <> 'submitted' OR ${submittedDay} >= ${from})`);
  if (to) out.push(`(${table}.status <> 'submitted' OR ${submittedDay} <= ${to})`);
  return out;
};

module.exports = { activePeriodSql };
