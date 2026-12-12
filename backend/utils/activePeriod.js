"use strict";

/**
 * "Open during the period": the one rule behind the dashboard's workload numbers (status chart,
 * Completed / Overdue / In progress, teams, sectors) and the inspection lists they link to
 * (date_field=active). A long round counts in every period it runs through, not only the one it
 * started in: its round started by the end of the period, and it is due in the period or later,
 * still not submitted, or was submitted in the period.
 *
 * `table`: SQL name of the inspections table; `from` / `to`: SQL for the days (a quoted
 * YYYY-MM-DD the caller has validated, or a :replacement), or null for an open end.
 */
const activePeriodSql = (table, from, to) => {
  const day = (expr) => `(${expr} AT TIME ZONE 'Africa/Addis_Ababa')::date`;
  const out = [];
  if (to) out.push(`${table}.occurrence_date <= ${to}`);
  // due_at is the midnight that ends the last day, so one second earlier is the last day itself
  if (from)
    out.push(
      `(${table}.status <> 'submitted' OR ${day(`(${table}.due_at - INTERVAL '1 second')`)} >= ${from} OR ${day(`${table}.submitted_at`)} >= ${from})`,
    );
  return out;
};

module.exports = { activePeriodSql };
