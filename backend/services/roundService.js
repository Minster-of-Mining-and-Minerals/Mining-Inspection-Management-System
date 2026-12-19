"use strict";
/**
 * Inspection rounds of a sector.
 *
 *   Round → its teams (people + licenses) → its schedules → inspections
 *
 *   - Several rounds can be open at once. A person is in one team per round, and sees the tasks of all
 *     their teams; teammates of one round don't see each other's tasks of another round.
 *   - The current round is the newest one that has inspections; older ones are previous, newer ones
 *     have not started. Nothing is stored for this: it follows from the inspections.
 *   - Current round: the team always sees what it submitted.
 *     Previous round: only while show_finished is on. Off: submitted inspections (and, once the round is
 *     closed, the unfinished ones) are hidden from the team. Work still to do, and submitted inspections
 *     with sections opened for update, stay visible until done.
 *   - Closed round: no filling in or submitting, no new tasks, no reminders, its schedules are ended.
 *     Sections of submitted inspections can still be opened for update. It can be reopened.
 *   - People with inspections:read_all see everything, whatever the round.
 */
const { QueryTypes, Op } = require("sequelize");
const { sequelize, InspectionRound, InspectionSchedule, Team, TeamMember, TeamLicense, User } = require("../models");
const { addUserToTeam } = require("./teamMembershipService");
const { localToday } = require("../utils/scheduleDates");
const { openUpdateSql, overdueSql } = require("../utils/roundSql");

const httpError = (status, message) => Object.assign(new Error(message), { status });

/* ---------- which round is current ---------- */

/** Map(sector id → number of its current round: the newest one with inspections). */
const currentNumbers = async (sectorIds, transaction) => {
  const ids = [...new Set(sectorIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await sequelize.query(
    `SELECT r.sector_node_id, MAX(r.number)::int AS number FROM inspection_rounds r
      WHERE r.sector_node_id IN (:ids)
        AND EXISTS (SELECT 1 FROM inspection_schedules s JOIN inspections i ON i.schedule_id = s.schedule_id WHERE s.round_id = r.round_id)
      GROUP BY 1`,
    { replacements: { ids }, type: QueryTypes.SELECT, transaction },
  );
  return new Map(rows.map((r) => [r.sector_node_id, r.number]));
};

/** What a round is now: state closed | current | previous | not_started; hides_finished: see above. */
const describeRound = (round, currentNumber) => {
  const previous = currentNumber != null && round.number < currentNumber;
  return {
    is_current: round.number === currentNumber,
    is_previous: previous,
    state: round.status === "closed" ? "closed" : round.number === currentNumber ? "current" : previous ? "previous" : "not_started",
    hides_finished: previous && !round.show_finished,
  };
};

/* ---------- a person's teams ---------- */

/**
 * The teams a person is in, one per round; the one they mostly need first (their current round's team,
 * else the newest). Each: { team_member_id, team_id, role, joined_on, team, round }.
 */
const membershipsOf = async (userId, transaction) => {
  const rows = await TeamMember.findAll({
    where: { user_id: userId, left_on: null },
    attributes: ["team_member_id", "team_id", "role", "joined_on"],
    include: [
      {
        model: Team,
        as: "team",
        required: true,
        attributes: ["team_id", "name", "code", "is_active", "sector_node_id"],
        include: [{ model: InspectionRound, as: "round", attributes: ["round_id", "name", "number", "status", "show_finished", "sector_node_id"] }],
      },
    ],
    transaction,
  });
  const current = await currentNumbers(rows.map((m) => m.team.sector_node_id), transaction);
  return rows
    .map((m) => {
      const { round, sector_node_id, ...team } = m.team.get({ plain: true });
      return { team_member_id: m.team_member_id, team_id: m.team_id, role: m.role, joined_on: m.joined_on, team, round: { ...round, ...describeRound(round, current.get(sector_node_id)) } };
    })
    .sort((a, b) => Number(b.round.state === "current") - Number(a.round.state === "current") || b.round.number - a.round.number);
};

/** A closed round whose finished inspections are hidden has nothing left to show its team. */
const isShown = (membership) => !(membership.round.status === "closed" && membership.round.hides_finished);

/** SQL: the inspections (alias `i`) these memberships may see. */
const visibleTasksSql = (memberships, i) => {
  const parts = memberships.map(({ team_id, round }) => {
    const team = `${i}.team_id = ${sequelize.escape(team_id)}`;
    if (!round.hides_finished) return team;
    const updating = `(${i}.status = 'submitted' AND ${openUpdateSql(i)})`;
    return round.status === "closed" ? `(${team} AND ${updating})` : `(${team} AND (${i}.status <> 'submitted' OR ${updating}))`;
  });
  return parts.length ? `(${parts.join(" OR ")})` : "FALSE";
};

/** The same rule for one inspection that has been loaded. openUpdate: sections are open for update on it. */
const isTaskHidden = (round, task, openUpdate) =>
  !!round?.hides_finished && !openUpdate && (task.status === "submitted" || round.status === "closed");

/* ---------- rounds of a sector ---------- */

const assertOpen = (round) => {
  if (round.status === "closed") throw httpError(409, `${round.name} is closed. Reopen it to make changes.`);
};

/** Where a team or schedule goes when no round is chosen: the current round if open, else the newest open one. */
const defaultRound = async (sectorId, transaction) => {
  const rounds = await InspectionRound.findAll({ where: { sector_node_id: sectorId }, order: [["number", "DESC"]], transaction });
  if (!rounds.length) return InspectionRound.firstOf(sectorId, transaction);
  const current = (await currentNumbers([sectorId], transaction)).get(sectorId);
  const open = rounds.filter((r) => r.status === "open");
  if (!open.length) throw httpError(409, "Every round is closed. Add a new round first, or reopen one.");
  return open.find((r) => r.number === current) ?? open[0];
};

/** Rounds (newest first) with their teams, schedules and progress. `where`: SQL on "r", built by the caller. */
const listRounds = async (where, replacements = {}) => {
  const rows = await sequelize.query(
    `SELECT r.round_id, r.sector_node_id, r.number, r.name, r.status, r.show_finished, r.closed_at, r.created_at,
            s.name AS sector_name, s.name_am AS sector_name_am, u.full_name AS closed_by_name,
            t.teams, t.people, t.licenses, sc.schedules, sc.active_schedules,
            i.total, i.todo, i.in_progress, i.submitted, i.overdue, i.to_update
       FROM inspection_rounds r
       JOIN sector_nodes s ON s.sector_node_id = r.sector_node_id
       LEFT JOIN users u ON u.user_id = r.closed_by
       CROSS JOIN LATERAL (
         SELECT (SELECT COUNT(*)::int FROM teams x WHERE x.round_id = r.round_id AND x.is_active) AS teams,
                (SELECT COUNT(*)::int FROM team_members m JOIN teams x ON x.team_id = m.team_id AND x.is_active WHERE m.round_id = r.round_id AND m.left_on IS NULL) AS people,
                (SELECT COUNT(DISTINCT l.license_id)::int FROM team_licenses l JOIN teams x ON x.team_id = l.team_id AND x.is_active WHERE x.round_id = r.round_id) AS licenses) t
       CROSS JOIN LATERAL (
         SELECT COUNT(*)::int AS schedules, COUNT(*) FILTER (WHERE x.status <> 'ended')::int AS active_schedules
           FROM inspection_schedules x WHERE x.round_id = r.round_id) sc
       CROSS JOIN LATERAL (
         SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE x.status = 'todo')::int AS todo,
                COUNT(*) FILTER (WHERE x.status = 'in_progress')::int AS in_progress,
                COUNT(*) FILTER (WHERE x.status = 'submitted')::int AS submitted,
                COUNT(*) FILTER (WHERE ${overdueSql("x")})::int AS overdue,
                COUNT(*) FILTER (WHERE x.status = 'submitted' AND ${openUpdateSql("x")})::int AS to_update
           FROM inspections x JOIN inspection_schedules xs2 ON xs2.schedule_id = x.schedule_id AND xs2.round_id = r.round_id) i
      WHERE ${where}
      ORDER BY s.name, r.number DESC`,
    { replacements, type: QueryTypes.SELECT },
  );
  const current = await currentNumbers(rows.map((r) => r.sector_node_id));
  return rows.map((r) => ({ ...r, ...describeRound(r, current.get(r.sector_node_id)) }));
};

/**
 * Copy the active teams of one round into another round of the same sector: names, people and, when
 * asked, licenses. The teams copied from don't change. Left out: people whose account is inactive or who are
 * already in a team of the new round, and teams whose name or code is taken there.
 * @returns {{ teams, members, licenses, skipped: string[] }}
 */
const copyTeams = async ({ from, to, withLicenses, userId, transaction }) => {
  if (from.round_id === to.round_id) throw httpError(400, "Choose another round to copy the teams from.");
  if (from.sector_node_id !== to.sector_node_id) throw httpError(404, "Round not found.");
  assertOpen(to);
  const out = { teams: 0, members: 0, licenses: 0, skipped: [] };
  const [source, existing] = await Promise.all([
    Team.findAll({ where: { round_id: from.round_id, is_active: true }, order: [["created_at", "ASC"], ["name", "ASC"]], transaction }),
    Team.findAll({ where: { round_id: to.round_id }, attributes: ["name", "code"], transaction }),
  ]);
  const names = new Set(existing.map((t) => t.name.toLowerCase()));
  const codes = new Set(existing.map((t) => t.code?.toLowerCase()).filter(Boolean));
  for (const team of source) {
    if (names.has(team.name.toLowerCase()) || (team.code && codes.has(team.code.toLowerCase()))) {
      out.skipped.push(`${team.name} is already in ${to.name}.`);
      continue;
    }
    const copy = await Team.create(
      { name: team.name, code: team.code, description: team.description, sector_node_id: to.sector_node_id, round_id: to.round_id, created_by: userId },
      { transaction },
    );
    out.teams++;
    const members = await TeamMember.findAll({
      where: { team_id: team.team_id, left_on: null },
      include: [{ model: User, as: "user", attributes: ["full_name"] }],
      order: [["joined_on", "ASC"]],
      transaction,
    });
    for (const m of members) {
      try {
        await addUserToTeam({ teamId: copy.team_id, userId: m.user_id, role: m.role, createdBy: userId, transaction });
        out.members++;
      } catch (error) {
        if (!error.status) throw error;
        out.skipped.push(`${m.user?.full_name ?? "Someone"} was not added to ${copy.name}: ${error.message}`);
      }
    }
    if (withLicenses) {
      const links = await TeamLicense.findAll({ where: { team_id: team.team_id }, attributes: ["license_id"], transaction });
      await TeamLicense.bulkCreate(links.map((l) => ({ team_id: copy.team_id, license_id: l.license_id, created_by: userId })), { transaction });
      out.licenses += links.length;
    }
  }
  return out;
};

/** Close a round: its schedules end; nothing can be filled in or submitted until it is reopened. */
const closeRound = async (round, userId, transaction) => {
  if (round.status === "closed") throw httpError(409, `${round.name} is already closed.`);
  const today = localToday();
  const schedules = await InspectionSchedule.findAll({ where: { round_id: round.round_id, status: { [Op.ne]: "ended" } }, transaction });
  for (const s of schedules) {
    const endsEarlier = s.end_date && String(s.end_date).slice(0, 10) < today;
    await s.update({ status: "ended", ...(s.frequency === "once" || endsEarlier ? {} : { end_date: today }) }, { transaction });
  }
  await round.update({ status: "closed", closed_at: new Date(), closed_by: userId }, { transaction });
  return schedules.length;
};

const reopenRound = async (round, transaction) => {
  if (round.status === "open") throw httpError(409, `${round.name} is already open.`);
  await round.update({ status: "open", closed_at: null, closed_by: null }, { transaction });
};

module.exports = {
  currentNumbers,
  describeRound,
  membershipsOf,
  isShown,
  visibleTasksSql,
  isTaskHidden,
  assertOpen,
  defaultRound,
  listRounds,
  copyTeams,
  closeRound,
  reopenRound,
};
