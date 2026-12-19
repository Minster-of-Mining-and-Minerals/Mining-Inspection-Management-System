const { Op, literal } = require("sequelize");
const { validate: isUuid } = require("uuid");
const { sequelize, Team, TeamMember, TeamLicense, User, Role, Company, CompanyLicense, SectorNode, Inspection, InspectionEvent, InspectionRound } = require("../../models");
const { scopeWhere, inScope, findInScope, sectorForCreate } = require("../../services/sectorScope");
const { licenseAreasInclude, licenseMineralsInclude, pageParams, pageMeta } = require("../../services/companyQueryService");
const { addUserToTeam, ensureRole } = require("../../services/teamMembershipService");
const { assertOpen, defaultRound, currentNumbers, describeRound } = require("../../services/roundService");
const { likeContains, escapeLike } = require("../../utils/search");
const { naturalOrderSql } = require("../../utils/naturalOrder");
const { inRoundSql } = require("../../utils/roundSql");

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const today = () => new Date().toISOString().slice(0, 10);

const handleError = (res, error, fallback) => {
  if (error.status) return fail(res, error.status, error.message);
  if (error.name === "SequelizeUniqueConstraintError") {
    const constraint = error.parent?.constraint || "";
    if (constraint.includes("one_active_team")) return fail(res, 409, "This person is already in a team. A person can be in only one team per round.");
    // Unique per round: the constraint lists round_id first
    const field = Object.keys(error.fields || {}).find((f) => f !== "round_id");
    return fail(res, 409, `A team with this ${field === "code" ? "code" : "name"} already exists in this round.`);
  }
  console.error(fallback, error);
  return fail(res, 500, fallback);
};

const USER_ATTRS = ["user_id", "full_name", "email", "phone_number", "is_active"];

const memberInclude = (where) => ({
  model: TeamMember,
  as: "members",
  required: false,
  ...(where && { where }),
  include: [{ model: User, as: "user", attributes: USER_ATTRS }],
});

const sectorInclude = { model: SectorNode, as: "sector", attributes: ["sector_node_id", "name", "name_am"] };
const roundInclude = { model: InspectionRound, as: "round", attributes: ["round_id", "name", "number", "status", "show_finished"] };

/** Teams as plain objects, each round with its state (current, previous …). */
const withRoundState = async (teams) => {
  const plain = teams.map((t) => (t.get ? t.get({ plain: true }) : t));
  const current = await currentNumbers(plain.map((t) => t.sector_node_id));
  return plain.map((t) => ({ ...t, round: t.round && { ...t.round, ...describeRound(t.round, current.get(t.sector_node_id)) } }));
};

/** A team to change, in the request's sector; its round must be open. */
const teamToChange = async (req, id, transaction) => {
  if (!isUuid(String(id || ""))) throw Object.assign(new Error("Invalid team id."), { status: 400 });
  const team = await findInScope(Team, id, req, { include: [roundInclude], transaction });
  if (!team) throw Object.assign(new Error("Team not found."), { status: 404 });
  assertOpen(team.round);
  return team;
};

const loadTeam = async (id, transaction) => {
  const team = await Team.findByPk(id, {
    include: [memberInclude(), sectorInclude, roundInclude],
    order: [
      [{ model: TeamMember, as: "members" }, "left_on", "DESC NULLS FIRST"],
      [{ model: TeamMember, as: "members" }, "role", "ASC"],
      [{ model: TeamMember, as: "members" }, "joined_on", "ASC"],
    ],
    transaction,
  });
  if (!team) return null;
  const licenses = await CompanyLicense.findAll({
    include: [
      { model: Team, as: "teams", where: { team_id: id }, attributes: [], through: { attributes: [] } },
      { model: Company, as: "company", attributes: ["company_id", "name", "name_am", "is_active"] },
      licenseMineralsInclude,
      licenseAreasInclude,
    ],
    order: [[{ model: Company, as: "company" }, "name", "ASC"], ["license_number", "ASC"]],
    transaction,
  });
  // Each license's latest inspection given to this team
  const latest = licenses.length
    ? await sequelize.query(
        `SELECT DISTINCT ON (license_id) license_id, inspection_id, status, occurrence_date, due_at, submitted_at, is_late
           FROM inspections WHERE team_id = :team AND license_id IN (:ids)
          ORDER BY license_id, occurrence_date DESC, created_at DESC`,
        { replacements: { team: id, ids: licenses.map((l) => l.license_id) }, type: sequelize.QueryTypes.SELECT, transaction },
      )
    : [];
  const byLicense = new Map(latest.map(({ license_id, ...x }) => [license_id, x]));
  const [plain] = await withRoundState([team]);
  return { ...plain, licenses: licenses.map((l) => ({ ...l.toJSON(), latest_inspection: byLicense.get(l.license_id) ?? null })) };
};

/* =================== Teams =================== */
const getTeams = async (req, res) => {
  try {
    const { page, limit, offset } = pageParams(req.query, 50);
    const where = { ...scopeWhere(req) };
    if (req.query.round_id) {
      if (!isUuid(req.query.round_id)) return fail(res, 400, "Invalid round_id.");
      where.round_id = req.query.round_id;
    }
    if (req.query.is_active === "true" || req.query.is_active === "false") where.is_active = req.query.is_active === "true";
    if (req.query.search?.trim()) {
      const term = likeContains(req.query.search);
      // Team name / code, or the name of anyone currently in it
      where[Op.or] = [
        { name: { [Op.iLike]: term } },
        { code: { [Op.iLike]: term } },
        literal(`EXISTS (SELECT 1 FROM team_members tm JOIN users u ON u.user_id = tm.user_id
                 WHERE tm.team_id = "Team"."team_id" AND tm.left_on IS NULL AND u.full_name ILIKE ${sequelize.escape(term)})`),
      ];
    }
    const { count, rows } = await Team.findAndCountAll({
      where,
      attributes: {
        include: [[literal(`(SELECT COUNT(*)::int FROM team_licenses tl WHERE tl.team_id = "Team"."team_id")`), "license_count"]],
      },
      include: [memberInclude({ left_on: null }), sectorInclude, roundInclude],
      // The newest round first, then by name, "Team 2" before "Team 10"
      order: [[{ model: InspectionRound, as: "round" }, "number", "DESC"], [literal(naturalOrderSql(`"Team"."name"`)), "ASC"]],
      distinct: true,
      limit,
      offset,
    });
    return res.status(200).json({ success: true, data: await withRoundState(rows), meta: pageMeta(count, page, limit) });
  } catch (error) {
    return handleError(res, error, "Failed to fetch teams.");
  }
};

const getTeamById = async (req, res) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 400, "Invalid team id.");
    const team = await loadTeam(req.params.id);
    if (!team || !inScope(req, team.sector_node_id)) return fail(res, 404, "Team not found.");
    return res.status(200).json({ success: true, data: team });
  } catch (error) {
    return handleError(res, error, "Failed to fetch team.");
  }
};

/** Another team of the round with the same name or code, ignoring case and extra spaces. */
const teamClash = async ({ name, code }, roundId, exceptId) => {
  const tidy = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const conditions = [];
  if (name !== undefined && tidy(name)) conditions.push({ name: { [Op.iLike]: escapeLike(tidy(name)) } });
  if (code !== undefined && tidy(code)) conditions.push({ code: { [Op.iLike]: escapeLike(tidy(code)) } });
  if (!conditions.length) return null;
  const other = await Team.findOne({
    where: { [Op.or]: conditions, round_id: roundId, ...(exceptId && { team_id: { [Op.ne]: exceptId } }) },
  });
  if (!other) return null;
  return tidy(other.name).toLowerCase() === tidy(name).toLowerCase()
    ? `A team called "${other.name}" already exists in this round.`
    : `Team code "${other.code}" is already used by ${other.name}.`;
};

const createTeam = async (req, res) => {
  try {
    // In the round asked for (its sector), else the sector's current round
    let round = null;
    if (req.body.round_id) {
      round = await findInScope(InspectionRound, req.body.round_id, req);
      if (!round) return fail(res, 404, "Round not found.");
      assertOpen(round);
    }
    const sector_node_id = round?.sector_node_id ?? (await sectorForCreate(req));
    round ??= await defaultRound(sector_node_id);
    const clash = await teamClash(req.body, round.round_id);
    if (clash) return fail(res, 409, clash);
    const team = await Team.create({
      sector_node_id,
      round_id: round.round_id,
      name: req.body.name.trim().replace(/\s+/g, " "),
      code: req.body.code?.trim() || null,
      description: req.body.description?.trim() || null,
      created_by: req.user.user_id,
    });
    return res.status(201).json({ success: true, message: "Team created.", data: await loadTeam(team.team_id) });
  } catch (error) {
    return handleError(res, error, "Failed to create team.");
  }
};

const updateTeam = async (req, res) => {
  try {
    const team = await teamToChange(req, req.params.id);
    const clash = await teamClash(req.body, team.round_id, team.team_id);
    if (clash) return fail(res, 409, clash);
    await team.update({
      ...(req.body.name !== undefined && { name: req.body.name.trim().replace(/\s+/g, " ") }),
      ...(req.body.code !== undefined && { code: req.body.code?.trim() || null }),
      ...(req.body.description !== undefined && { description: req.body.description?.trim() || null }),
      ...(req.body.is_active !== undefined && { is_active: req.body.is_active }),
    });
    return res.status(200).json({ success: true, message: "Team updated.", data: await loadTeam(team.team_id) });
  } catch (error) {
    return handleError(res, error, "Failed to update team.");
  }
};

/**
 * Deletes a team nobody is in and that was never given an inspection (a team made by mistake or left empty).
 * Otherwise its inspections would lose the team that did them: such a team is deactivated instead.
 * Its licenses stay, without this team; past memberships of the team are deleted with it.
 */
const deleteTeam = async (req, res) => {
  try {
    const name = await sequelize.transaction(async (transaction) => {
      const team = await teamToChange(req, req.params.id, transaction);
      // Nobody can be added, and no inspection given to it, while it is being deleted
      await Team.findByPk(team.team_id, { lock: transaction.LOCK.UPDATE, transaction });
      const members = await TeamMember.count({ where: { team_id: team.team_id, left_on: null }, transaction });
      if (members) throw Object.assign(new Error(`${team.name} has ${members} member${members === 1 ? "" : "s"}. Remove them first, or deactivate the team.`), { status: 409 });
      const inspections = await Inspection.count({ where: { team_id: team.team_id }, transaction });
      if (inspections) {
        throw Object.assign(new Error(`${team.name} has ${inspections} inspection${inspections === 1 ? "" : "s"}, so it can't be deleted: they would lose their team. Deactivate it instead.`), { status: 409 });
      }
      await team.destroy({ transaction });
      return team.name;
    });
    return res.status(200).json({ success: true, message: `${name} deleted.` });
  } catch (error) {
    return handleError(res, error, "Failed to delete team.");
  }
};

/* =================== Members (always user accounts) =================== */
const findActiveMember = async (id, req) => {
  if (!isUuid(id)) throw Object.assign(new Error("Invalid member id."), { status: 400 });
  const member = await TeamMember.findByPk(id, {
    include: [
      { model: User, as: "user", attributes: USER_ATTRS },
      { model: Team, as: "team", attributes: ["team_id", "sector_node_id"], include: [roundInclude] },
    ],
  });
  if (!member || !inScope(req, member.team?.sector_node_id)) throw Object.assign(new Error("Member not found."), { status: 404 });
  if (member.left_on) throw Object.assign(new Error("This person has already left the team."), { status: 400 });
  assertOpen(member.team.round);
  return member;
};

const addMember = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    await teamToChange(req, req.params.id, t);
    const { user_id, role = "member", joined_on } = req.body;
    await addUserToTeam({ teamId: req.params.id, userId: user_id, role, joinedOn: joined_on, createdBy: req.user.user_id, transaction: t });
    await t.commit();
    return res.status(201).json({ success: true, message: "Member added.", data: await loadTeam(req.params.id) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to add member.");
  }
};

const updateMember = async (req, res) => {
  try {
    const member = await findActiveMember(req.params.memberId, req);
    await member.update({ role: req.body.role });
    if (req.body.role === "leader") await ensureRole(member.user_id, "team_leader", req.user.user_id);
    return res.status(200).json({ success: true, message: "Member updated.", data: await loadTeam(member.team_id) });
  } catch (error) {
    return handleError(res, error, "Failed to update member.");
  }
};

/** Leave the team: kept as history with the date they left. */
const removeMember = async (req, res) => {
  try {
    const member = await findActiveMember(req.params.memberId, req);
    const leftOn = req.body?.left_on || today();
    if (leftOn < member.joined_on) return fail(res, 400, "The leaving date can't be before the joining date.");
    await member.update({ left_on: leftOn, role: "member" });
    return res.status(200).json({ success: true, message: `${member.user?.full_name} removed from the team.`, data: await loadTeam(member.team_id) });
  } catch (error) {
    return handleError(res, error, "Failed to remove member.");
  }
};

/* =================== Licenses the team covers =================== */
/**
 * A license's open (not submitted) inspections follow the license when its team changes, so the
 * team that covers it now finds them in My Tasks. Submitted inspections stay with the team that
 * did them, and only inspections of the team's own round move. Each move is written to the inspection's history ("Given to another team").
 *   where: which open inspections move (SQL on "i"), to: the new team (or null: no team)
 */
const moveOpenInspections = async ({ licenseIds, roundId, where, to, userId, transaction, replacements = {} }) => {
  if (!licenseIds.length) return 0;
  const moved = await sequelize.query(
    `WITH picked AS (
       SELECT i.inspection_id, i.team_id AS old_team
         FROM inspections i
        WHERE i.license_id IN (:licenseIds) AND i.status <> 'submitted' AND ${inRoundSql("i", ":roundId")} AND (${where})
          AND i.team_id IS DISTINCT FROM :to
        FOR UPDATE)
     UPDATE inspections i SET team_id = :to, updated_at = NOW()
       FROM picked WHERE i.inspection_id = picked.inspection_id
     RETURNING i.inspection_id, picked.old_team`,
    { replacements: { licenseIds, roundId, to, ...replacements }, type: sequelize.QueryTypes.SELECT, transaction },
  );
  if (moved.length)
    await InspectionEvent.bulkCreate(
      moved.map((m) => ({ inspection_id: m.inspection_id, type: "reassigned", user_id: userId, details: { from: m.old_team, to, reason: "license_team_changed" } })),
      { transaction },
    );
  return moved.length;
};

const addTeamLicenses = async (req, res) => {
  try {
    const team = await teamToChange(req, req.params.id);
    const ids = [...new Set(req.body.license_ids)];
    // Only the team's own sector's licenses
    const found = await CompanyLicense.count({ where: { license_id: ids, sector_node_id: team.sector_node_id } });
    if (found !== ids.length) return fail(res, 400, "One or more licenses were not found.");
    let moved = 0;
    await sequelize.transaction(async (transaction) => {
      await TeamLicense.bulkCreate(
        ids.map((license_id) => ({ team_id: team.team_id, license_id, created_by: req.user.user_id })),
        { ignoreDuplicates: true, transaction },
      );
      // Their open inspections that have no team, or a team that no longer covers the license, come to this team
      moved = await moveOpenInspections({
        licenseIds: ids,
        roundId: team.round_id,
        where: `i.team_id IS NULL OR NOT EXISTS (SELECT 1 FROM team_licenses tl WHERE tl.license_id = i.license_id AND tl.team_id = i.team_id)`,
        to: team.team_id,
        userId: req.user.user_id,
        transaction,
      });
    });
    const message = moved ? `Licenses added to the team. ${moved} open inspection${moved === 1 ? "" : "s"} moved to it.` : "Licenses added to the team.";
    return res.status(200).json({ success: true, message, moved, data: await loadTeam(team.team_id) });
  } catch (error) {
    return handleError(res, error, "Failed to add licenses.");
  }
};

const removeTeamLicense = async (req, res) => {
  try {
    if (!isUuid(req.params.id) || !isUuid(req.params.licenseId)) return fail(res, 400, "Invalid id.");
    const team = await teamToChange(req, req.params.id);
    let moved = 0;
    let to = null;
    const removed = await sequelize.transaction(async (transaction) => {
      const n = await TeamLicense.destroy({ where: { team_id: req.params.id, license_id: req.params.licenseId }, transaction });
      if (!n) return 0;
      // Its open inspections with this team go to the team of the same round that still covers the license (if any), else to no team
      const [other] = await sequelize.query(
        `SELECT tl.team_id FROM team_licenses tl JOIN teams t ON t.team_id = tl.team_id AND t.is_active AND t.round_id = :roundId
          WHERE tl.license_id = :licenseId ORDER BY tl.created_at DESC LIMIT 1`,
        { replacements: { roundId: team.round_id, licenseId: req.params.licenseId }, type: sequelize.QueryTypes.SELECT, transaction },
      );
      to = other?.team_id ?? null;
      moved = await moveOpenInspections({
        licenseIds: [req.params.licenseId],
        roundId: team.round_id,
        where: "i.team_id = :from",
        replacements: { from: req.params.id },
        to,
        userId: req.user.user_id,
        transaction,
      });
      return n;
    });
    if (!removed) return fail(res, 404, "This license is not assigned to the team.");
    const message = !moved
      ? "License removed from the team."
      : to
        ? `License removed from the team. ${moved} open inspection${moved === 1 ? "" : "s"} moved to the team that covers it now.`
        : `License removed from the team. ${moved} open inspection${moved === 1 ? " has" : "s have"} no team until the license is given to a team.`;
    return res.status(200).json({ success: true, message, moved, data: await loadTeam(req.params.id) });
  } catch (error) {
    return handleError(res, error, "Failed to remove license.");
  }
};

/* =================== People who can be added: active internal staff, with their team in the round =================== */
const getAssignableUsers = async (req, res) => {
  try {
    // People of the team's sector (?team_id=), else of the request's sector
    // ?team_id= also says which round: someone in a team of another round can still be added
    let sectorWhere = scopeWhere(req);
    let roundId = null;
    if (req.query.team_id) {
      if (!isUuid(req.query.team_id)) return fail(res, 400, "Invalid team id.");
      const team = await findInScope(Team, req.query.team_id, req);
      if (!team) return fail(res, 404, "Team not found.");
      sectorWhere = { sector_node_id: team.sector_node_id };
      roundId = team.round_id;
    }
    const where = { is_active: true, ...sectorWhere };
    if (req.query.search?.trim()) {
      const term = likeContains(req.query.search);
      where[Op.or] = [{ full_name: { [Op.iLike]: term } }, { email: { [Op.iLike]: term } }];
    }
    const users = await User.findAll({
      where,
      attributes: USER_ATTRS,
      include: [
        // Not the admin account(s): only people who do field work or supervise it
        {
          model: Role,
          as: "roles",
          attributes: ["name"],
          through: { attributes: [], where: { is_active: true } },
          where: { name: ["inspector", "team_leader", "supervisor"], is_active: true },
        },
        {
          model: TeamMember,
          as: "teamMemberships",
          required: false,
          where: { left_on: null, ...(roundId && { round_id: roundId }) },
          attributes: ["team_member_id", "role"],
          include: [{ model: Team, as: "team", attributes: ["team_id", "name"] }],
        },
      ],
      order: [["full_name", "ASC"]],
      limit: 300,
    });
    const data = users.map((u) => {
      const { teamMemberships, roles, ...rest } = u.toJSON();
      return { ...rest, current_team: teamMemberships?.[0]?.team ?? null };
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return handleError(res, error, "Failed to fetch users.");
  }
};

module.exports = {
  getTeams,
  getTeamById,
  createTeam,
  updateTeam,
  deleteTeam,
  addMember,
  updateMember,
  removeMember,
  addTeamLicenses,
  removeTeamLicense,
  getAssignableUsers,
};
