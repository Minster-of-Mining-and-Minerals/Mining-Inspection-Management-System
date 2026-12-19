"use strict";
/** Inspection rounds (see services/roundService.js): list, add (copying teams), rename, close, reopen, delete. */
const { validate: isUuid } = require("uuid");
const { sequelize, InspectionRound, InspectionSchedule, Team, SectorNode } = require("../../models");
const { scopeSql, findInScope, sectorForCreate } = require("../../services/sectorScope");
const rounds = require("../../services/roundService");

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const httpError = (status, message) => Object.assign(new Error(message), { status });
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const sendError = (res, error, fallback) => {
  if (error.status) return fail(res, error.status, error.message);
  if (error.name === "SequelizeUniqueConstraintError") return fail(res, 409, "A round with this name already exists.");
  console.error(fallback, error);
  return fail(res, 500, fallback);
};

/** The round in the address, in the user's sector, locked for the change. */
const loadRound = async (req, id, transaction) => {
  if (!isUuid(String(id || ""))) throw httpError(400, "Invalid round id.");
  const round = await findInScope(InspectionRound, id, req, { transaction, ...(transaction && { lock: transaction.LOCK.UPDATE }) });
  if (!round) throw httpError(404, "Round not found.");
  return round;
};

const one = async (id) => (await rounds.listRounds("r.round_id = :id", { id }))[0];

/** Copying teams makes teams and puts people in them. */
const assertMayCopy = (req) => {
  for (const p of ["teams:create", "teams:manage_members"])
    if (!req.user.permissions.includes(p)) throw httpError(403, "You don't have permission to copy teams. Start the round without teams.");
};

const copyMessage = (c) =>
  `${plural(c.teams, "team")} copied with ${plural(c.members, "member")}${c.licenses ? ` and ${plural(c.licenses, "license")}` : ""}.${c.skipped.length ? ` ${c.skipped.join(" ")}` : ""}`;

const getRounds = async (req, res) => {
  try {
    return res.status(200).json({ success: true, data: await rounds.listRounds(scopeSql(req, "r")) });
  } catch (error) {
    return sendError(res, error, "Failed to fetch the rounds.");
  }
};

/** { name?, copy: none | members | members_licenses, copy_from? } */
const createRound = async (req, res) => {
  try {
    const { copy, copy_from } = req.body;
    if (copy !== "none") assertMayCopy(req);
    const { round, copied } = await sequelize.transaction(async (transaction) => {
      const from = copy === "none" ? null : await loadRound(req, copy_from, transaction);
      const sector = from?.sector_node_id ?? (await sectorForCreate(req));
      // One at a time per sector, so two people can't make the same number
      await SectorNode.findByPk(sector, { attributes: ["sector_node_id"], transaction, lock: transaction.LOCK.UPDATE });
      const number = ((await InspectionRound.max("number", { where: { sector_node_id: sector }, transaction })) || 0) + 1;
      const created = await InspectionRound.create(
        { sector_node_id: sector, number, name: req.body.name?.replace(/\s+/g, " ") || `Round ${number}`, created_by: req.user.user_id },
        { transaction },
      );
      const done = from ? await rounds.copyTeams({ from, to: created, withLicenses: copy === "members_licenses", userId: req.user.user_id, transaction }) : null;
      return { round: created, copied: done };
    });
    return res.status(201).json({ success: true, message: `${round.name} added. ${copied ? copyMessage(copied) : "It has no teams yet."}`, data: await one(round.round_id) });
  } catch (error) {
    return sendError(res, error, "Failed to add the round.");
  }
};

/** { name?, show_finished? } */
const updateRound = async (req, res) => {
  try {
    const round = await loadRound(req, req.params.id);
    await round.update({
      ...(req.body.name !== undefined && { name: req.body.name.replace(/\s+/g, " ") }),
      ...(req.body.show_finished !== undefined && { show_finished: req.body.show_finished }),
    });
    const message =
      req.body.show_finished === undefined
        ? "Round saved."
        : req.body.show_finished
          ? `Inspectors can see their finished inspections of ${round.name} again.`
          : `Finished inspections of ${round.name} are hidden from inspectors.`;
    return res.status(200).json({ success: true, message, data: await one(round.round_id) });
  } catch (error) {
    return sendError(res, error, "Failed to save the round.");
  }
};

const closeRound = async (req, res) => {
  try {
    const round = await sequelize.transaction(async (transaction) => {
      const r = await loadRound(req, req.params.id, transaction);
      await rounds.closeRound(r, req.user.user_id, transaction);
      return r;
    });
    return res.status(200).json({ success: true, message: `${round.name} is closed.`, data: await one(round.round_id) });
  } catch (error) {
    return sendError(res, error, "Failed to close the round.");
  }
};

const reopenRound = async (req, res) => {
  try {
    const round = await sequelize.transaction(async (transaction) => {
      const r = await loadRound(req, req.params.id, transaction);
      await rounds.reopenRound(r, transaction);
      return r;
    });
    return res.status(200).json({ success: true, message: `${round.name} is open again: teams can fill in and submit. Its schedules stay ended until you restart them.`, data: await one(round.round_id) });
  } catch (error) {
    return sendError(res, error, "Failed to reopen the round.");
  }
};

/** { copy_from, licenses } — into a round that already exists */
const copyTeams = async (req, res) => {
  try {
    assertMayCopy(req);
    const { round, copied } = await sequelize.transaction(async (transaction) => {
      const to = await loadRound(req, req.params.id, transaction);
      const from = await loadRound(req, req.body.copy_from, transaction);
      return { round: to, copied: await rounds.copyTeams({ from, to, withLicenses: req.body.licenses, userId: req.user.user_id, transaction }) };
    });
    return res.status(200).json({ success: true, message: copyMessage(copied), data: await one(round.round_id) });
  } catch (error) {
    return sendError(res, error, "Failed to copy the teams.");
  }
};

/** Only a round that has no inspections: its teams and schedules go with it. */
const deleteRound = async (req, res) => {
  try {
    const name = await sequelize.transaction(async (transaction) => {
      const round = await loadRound(req, req.params.id, transaction);
      const [[{ n }]] = await sequelize.query(
        `SELECT COUNT(*)::int AS n FROM inspections i
          WHERE i.schedule_id IN (SELECT schedule_id FROM inspection_schedules WHERE round_id = :id) OR i.team_id IN (SELECT team_id FROM teams WHERE round_id = :id)`,
        { replacements: { id: round.round_id }, transaction },
      );
      if (n) throw httpError(409, `${round.name} has ${plural(n, "inspection")}, so it can't be deleted. Close it instead.`);
      if ((await InspectionRound.count({ where: { sector_node_id: round.sector_node_id }, transaction })) < 2) throw httpError(409, "This is the only round, so it can't be deleted.");
      await InspectionSchedule.destroy({ where: { round_id: round.round_id }, transaction });
      await Team.destroy({ where: { round_id: round.round_id }, transaction });
      await round.destroy({ transaction });
      return round.name;
    });
    return res.status(200).json({ success: true, message: `${name} deleted.` });
  } catch (error) {
    return sendError(res, error, "Failed to delete the round.");
  }
};

module.exports = { getRounds, createRound, updateRound, closeRound, reopenRound, copyTeams, deleteRound };
