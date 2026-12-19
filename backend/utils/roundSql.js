"use strict";
/**
 * SQL conditions about inspection rounds, for an inspections table alias ("i", or '"Inspection"').
 * An inspection belongs to the round of its schedule.
 */

/** The inspection's round is closed: what wasn't submitted stays "Not submitted" and is no longer overdue. */
const closedRoundSql = (i) =>
  `EXISTS (SELECT 1 FROM inspection_schedules xs JOIN inspection_rounds xr ON xr.round_id = xs.round_id WHERE xs.schedule_id = ${i}.schedule_id AND xr.status = 'closed')`;

/** Not submitted, past its due time, and its round still open. */
const overdueSql = (i) => `(${i}.status <> 'submitted' AND ${i}.due_at < NOW() AND NOT ${closedRoundSql(i)})`;

/** Belongs to this round (`round`: SQL for the id, already escaped, or a :replacement). */
const inRoundSql = (i, round) => `${i}.schedule_id IN (SELECT xs.schedule_id FROM inspection_schedules xs WHERE xs.round_id = ${round})`;

/** Submitted, with sections a reviewer opened for update that the team hasn't finished. */
const openUpdateSql = (i) =>
  `EXISTS (SELECT 1 FROM section_opening_items xi JOIN section_openings xo ON xo.opening_id = xi.opening_id
            WHERE xi.inspection_id = ${i}.inspection_id AND xi.status = 'waiting' AND xo.closed_at IS NULL AND (xo.until IS NULL OR xo.until > NOW()))`;

module.exports = { closedRoundSql, overdueSql, inRoundSql, openUpdateSql };
