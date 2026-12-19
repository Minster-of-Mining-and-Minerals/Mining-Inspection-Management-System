/** Who may see and do what with an inspection (task). Shared by the inspection and file controllers. */
const { validate: isUuid } = require("uuid");
const { Inspection, InspectionSchedule, InspectionRound } = require("../../models");
const { membershipsOf, isTaskHidden } = require("../../services/roundService");
const { findInScope } = require("../../services/sectorScope");
const { openFor } = require("../../services/sectionOpeningService");

const can = (req, action) => req.user.permissions.includes(`inspections:${action}`);

/** The signed-in user's teams, one per round (cached on the request). */
const myMemberships = async (req) => {
  if (!req._memberships) req._memberships = await membershipsOf(req.user.user_id);
  return req._memberships;
};

/** The round of an inspection (its schedule's). */
const roundOf = async (task) =>
  task.schedule_id
    ? ((await InspectionSchedule.findByPk(task.schedule_id, { attributes: ["schedule_id"], include: [{ model: InspectionRound, as: "round", attributes: ["round_id", "name", "status"] }] }))?.round ?? null)
    : null;

/**
 * Load a task the user may see; also says what they may do with it.
 * Seen by: inspections:read_all (within their sector), or members of the task's team (unless the round's
 * finished inspections are hidden: services/roundService.js).
 * Closed round: nothing can be filled in, submitted, returned or given to another team; sections opened for
 * update can still be changed.
 * A task of another sector is "not found".
 */
const loadTask = async (req, id) => {
  if (!isUuid(id)) throw Object.assign(new Error("Invalid inspection id."), { status: 400 });
  const task = await findInScope(Inspection, id, req);
  if (!task) throw Object.assign(new Error("Inspection not found."), { status: 404 });
  const mine = task.team_id ? (await myMemberships(req)).find((m) => m.team_id === task.team_id) : null;
  const inTeam = !!mine;
  if (!can(req, "read_all") && !inTeam) throw Object.assign(new Error("This inspection belongs to another team."), { status: 403 });
  // Sections a reviewer opened for update after submitting (any device, no location)
  const open = task.status === "submitted" ? await openFor(task.inspection_id) : null;
  if (!can(req, "read_all") && isTaskHidden(mine.round, task, !!open))
    throw Object.assign(new Error(`Finished inspections of ${mine.round.name} are no longer shown to its teams.`), { status: 403 });
  const round = mine?.round ?? (await roundOf(task));
  const roundOpen = round?.status !== "closed";
  return {
    open,
    task,
    round,
    rights: {
      fill: inTeam && can(req, "conduct") && roundOpen && task.status !== "submitted",
      // Open sections (see services/sectionOpeningService.js): the team may change only those, then taps "Done updating"
      update: inTeam && can(req, "conduct") && !!open,
      update_sections: inTeam && can(req, "conduct") && open ? open.section_keys : [],
      open_sections: can(req, "review") && task.status === "submitted",
      return: can(req, "review") && roundOpen && task.status === "submitted",
      reassign: can(req, "assign") && roundOpen && task.status !== "submitted",
    },
  };
};

/** A clear answer when the round was closed meanwhile. */
const assertRoundOpen = (round) => {
  if (round?.status === "closed") throw Object.assign(new Error(`${round.name} is closed. Its inspections can't be filled in or submitted any more.`), { status: 409, extra: { round_closed: true } });
};

module.exports = { can, myMemberships, loadTask, assertRoundOpen };
