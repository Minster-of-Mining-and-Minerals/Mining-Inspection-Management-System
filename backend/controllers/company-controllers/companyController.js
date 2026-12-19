const { Op, literal } = require("sequelize");
const { validate: isUuid } = require("uuid");
const { sequelize, Company, CompanyLicense, Mineral, AdminArea, SectorNode } = require("../../models");
const { scopeWhere, scopeSql, inScope, findInScope, sectorForCreate } = require("../../services/sectorScope");
const {
  licenseConditions,
  licenseAreasInclude,
  licenseMineralsInclude,
  licenseTeamsInclude,
  companySearchCondition,
  pageParams,
  pageMeta,
} = require("../../services/companyQueryService");
const { likeContains } = require("../../utils/search");
const { overdueSql, closedRoundSql, inRoundSql } = require("../../utils/roundSql");

const fail = (res, status, message, extra) => res.status(status).json({ success: false, message, ...extra });

const handleError = (res, error, fallback) => {
  if (error.status) return fail(res, error.status, error.message);
  if (error.name === "SequelizeUniqueConstraintError") {
    // Unique per sector: the constraint lists sector_node_id first
    const field = Object.keys(error.fields || {}).find((f) => f !== "sector_node_id");
    const label = { license_number: "license number", name_normalized: "company name", tin: "TIN" }[field] || field;
    return fail(res, 409, `A record with this ${label} already exists.`);
  }
  console.error(fallback, error);
  return fail(res, 500, fallback);
};

/** Check mineral ids and area ids exist (and are active); returns the rows. */
const loadLicenseLinks = async ({ mineral_ids, area_ids }, transaction) => {
  const minerals = mineral_ids?.length
    ? await Mineral.findAll({ where: { mineral_id: mineral_ids, is_active: true }, transaction })
    : [];
  if (mineral_ids && minerals.length !== new Set(mineral_ids).size) {
    throw Object.assign(new Error("One or more minerals are unknown or inactive."), { status: 400 });
  }
  const areas = area_ids?.length ? await AdminArea.findAll({ where: { area_id: area_ids, is_active: true }, transaction }) : [];
  if (area_ids && areas.length !== new Set(area_ids).size) {
    throw Object.assign(new Error("One or more locations are unknown or inactive."), { status: 400 });
  }
  return { minerals, areas };
};

const LICENSE_FIELDS = ["license_number", "license_type", "mineral_text", "issued_on", "expires_on", "date_note", "site_name", "status", "notes"];
const pickLicense = (body) => Object.fromEntries(LICENSE_FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, body[k] === "" ? null : body[k]]));

const COMPANY_FIELDS = ["name", "name_am", "tin", "phone", "email", "address", "contact_person", "contact_phone", "notes"];
const pickCompany = (body) => Object.fromEntries(COMPANY_FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, body[k] === "" ? null : body[k]]));

/** Sector name, shown to central users who see every sector. */
const sectorInclude = { model: SectorNode, as: "sector", attributes: ["sector_node_id", "name", "name_am"] };

const loadCompany = (id, transaction) =>
  Company.findByPk(id, {
    include: [
      sectorInclude,
      {
        model: CompanyLicense,
        as: "licenses",
        include: [licenseMineralsInclude, licenseAreasInclude, licenseTeamsInclude],
      },
    ],
    order: [[{ model: CompanyLicense, as: "licenses" }, "issued_on", "DESC NULLS LAST"]],
    transaction,
  });

/* =================== List companies =================== */
const getCompanies = async (req, res) => {
  try {
    const { page, limit, offset } = pageParams(req.query);
    const where = { ...scopeWhere(req) };
    if (req.query.is_active === "true" || req.query.is_active === "false") where.is_active = req.query.is_active === "true";
    const and = [];
    if (req.query.search?.trim()) and.push(companySearchCondition(req.query.search));

    // Companies that have at least one license matching the license filters
    const licConds = licenseConditions(req.query, "fl");
    if (licConds.length) {
      and.push(literal(`EXISTS (SELECT 1 FROM company_licenses fl WHERE fl.company_id = "Company"."company_id" AND ${licConds.join(" AND ")})`));
    }
    if (and.length) where[Op.and] = and;

    const { count, rows } = await Company.findAndCountAll({
      where,
      include: [sectorInclude],
      attributes: {
        include: [[literal(`(SELECT COUNT(*)::int FROM company_licenses c WHERE c.company_id = "Company"."company_id")`), "license_count"]],
      },
      order: [["name", "ASC"]],
      limit,
      offset,
    });

    // Licenses (with minerals and places) for this page of companies
    const ids = rows.map((c) => c.company_id);
    const licenses = ids.length
      ? await CompanyLicense.findAll({
          where: { company_id: ids },
          attributes: ["license_id", "company_id", "license_number", "license_type", "status", "issued_on"],
          include: [licenseMineralsInclude, licenseAreasInclude, licenseTeamsInclude],
        })
      : [];
    const byCompany = new Map(ids.map((id) => [id, []]));
    for (const l of licenses) byCompany.get(l.company_id).push(l);

    const data = rows.map((c) => ({ ...c.toJSON(), licenses: byCompany.get(c.company_id) }));
    return res.status(200).json({ success: true, data, meta: pageMeta(count, page, limit) });
  } catch (error) {
    return handleError(res, error, "Failed to fetch companies.");
  }
};

/* =================== One company with all its licenses =================== */
const getCompanyById = async (req, res) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 400, "Invalid company id.");
    const company = await loadCompany(req.params.id);
    if (!company || !inScope(req, company.sector_node_id)) return fail(res, 404, "Company not found.");
    const data = company.toJSON();
    // Each license's 3 latest inspections (with the team given each one), and how many there are
    const ids = (data.licenses || []).map((l) => l.license_id);
    const rows = ids.length
      ? await sequelize.query(
          `SELECT * FROM (
             SELECT i.license_id, i.inspection_id, i.status, i.occurrence_date, i.due_at, i.submitted_at, i.is_late,
                    i.team_id, t.name AS team_name, f.name AS form_name, rd.name AS round_name, COALESCE(rd.status = 'closed', false) AS round_closed,
                    ROW_NUMBER() OVER (PARTITION BY i.license_id ORDER BY i.occurrence_date DESC, i.created_at DESC) AS rn,
                    COUNT(*) OVER (PARTITION BY i.license_id)::int AS total,
                    COUNT(*) FILTER (WHERE i.status = 'submitted') OVER (PARTITION BY i.license_id)::int AS submitted
               FROM inspections i
               LEFT JOIN teams t ON t.team_id = i.team_id
               LEFT JOIN forms f ON f.form_id = i.form_id
               LEFT JOIN inspection_schedules sd ON sd.schedule_id = i.schedule_id
               LEFT JOIN inspection_rounds rd ON rd.round_id = sd.round_id
              WHERE i.license_id IN (:ids)) x
            WHERE rn <= 3 ORDER BY license_id, rn`,
          { replacements: { ids }, type: sequelize.QueryTypes.SELECT },
        )
      : [];
    for (const l of data.licenses || []) {
      const mine = rows.filter((r) => r.license_id === l.license_id);
      l.inspections = {
        total: mine[0]?.total ?? 0,
        submitted: mine[0]?.submitted ?? 0,
        recent: mine.map(({ license_id, rn, total, submitted, team_id, team_name, ...x }) => ({ ...x, team: team_id ? { team_id, name: team_name } : null })),
      };
    }
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return handleError(res, error, "Failed to fetch company.");
  }
};

/* =================== Create company (optionally with its first licenses) =================== */
const createCompany = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const sector_node_id = await sectorForCreate(req, req.body.sector_node_id, t);
    const company = await Company.create({ ...pickCompany(req.body), sector_node_id, created_by: req.user.user_id }, { transaction: t });

    for (const lic of req.body.licenses || []) {
      const { minerals, areas } = await loadLicenseLinks(lic, t);
      const license = await CompanyLicense.create(
        { ...pickLicense(lic), company_id: company.company_id, sector_node_id, created_by: req.user.user_id },
        { transaction: t },
      );
      await license.setMinerals(minerals, { transaction: t });
      await license.setAreas(areas, { transaction: t });
    }

    await t.commit();
    return res.status(201).json({ success: true, message: "Company created.", data: await loadCompany(company.company_id) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to create company.");
  }
};

/* =================== Edit company details =================== */
const updateCompany = async (req, res) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 400, "Invalid company id.");
    const company = await findInScope(Company, req.params.id, req);
    if (!company) return fail(res, 404, "Company not found.");
    await company.update({
      ...pickCompany(req.body),
      ...(req.body.is_active !== undefined && { is_active: req.body.is_active }),
    });
    return res.status(200).json({ success: true, message: "Company updated.", data: await loadCompany(company.company_id) });
  } catch (error) {
    return handleError(res, error, "Failed to update company.");
  }
};

/* =================== Licenses =================== */
const addLicense = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    if (!isUuid(req.params.id)) return fail(res, 400, "Invalid company id.");
    const company = await findInScope(Company, req.params.id, req, { transaction: t });
    if (!company) {
      await t.rollback();
      return fail(res, 404, "Company not found.");
    }
    const { minerals, areas } = await loadLicenseLinks(req.body, t);
    const license = await CompanyLicense.create(
      { ...pickLicense(req.body), company_id: company.company_id, sector_node_id: company.sector_node_id, created_by: req.user.user_id },
      { transaction: t },
    );
    await license.setMinerals(minerals, { transaction: t });
    await license.setAreas(areas, { transaction: t });
    await t.commit();
    return res.status(201).json({ success: true, message: "License added.", data: await loadCompany(company.company_id) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to add license.");
  }
};

const updateLicense = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    if (!isUuid(req.params.licenseId)) return fail(res, 400, "Invalid license id.");
    const license = await findInScope(CompanyLicense, req.params.licenseId, req, { transaction: t });
    if (!license) {
      await t.rollback();
      return fail(res, 404, "License not found.");
    }
    const { minerals, areas } = await loadLicenseLinks(req.body, t);
    await license.update(pickLicense(req.body), { transaction: t });
    if (req.body.mineral_ids) await license.setMinerals(minerals, { transaction: t });
    if (req.body.area_ids) await license.setAreas(areas, { transaction: t });
    await t.commit();
    return res.status(200).json({ success: true, message: "License updated.", data: await loadCompany(license.company_id) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to update license.");
  }
};

/**
 * What deleting a license would remove: its inspection tasks. Submitted inspections block the delete
 * (their records are kept: set the license to revoked or expired instead); tasks never submitted can go with it.
 */
const deleteCheckOf = async (licenseId, transaction) => {
  const db = require("../../models");
  const tasks = await db.Inspection.findAll({
    where: { license_id: licenseId },
    attributes: ["inspection_id", "status", "occurrence_date", "answers"],
    include: [
      { model: db.Team, as: "team", attributes: ["name"] },
      { model: db.InspectionSchedule, as: "schedule", attributes: ["name"] },
    ],
    order: [["occurrence_date", "DESC"]],
    transaction,
  });
  const ids = tasks.map((t) => t.inspection_id);
  const files = ids.length
    ? await db.InspectionFile.findAll({ where: { inspection_id: ids }, attributes: ["inspection_id"], transaction })
    : [];
  const filesOf = (id) => files.filter((f) => f.inspection_id === id).length;
  const answered = (a) =>
    Object.values(a || {}).filter((v) => v != null && v !== "" && !(Array.isArray(v) && !v.length) && !(typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length)).length;
  const open = tasks.filter((t) => t.status !== "submitted");
  return {
    submitted: tasks.length - open.length,
    tasks: open.map((t) => ({
      inspection_id: t.inspection_id,
      status: t.status,
      occurrence_date: t.occurrence_date,
      team: t.team?.name ?? null,
      schedule: t.schedule?.name ?? null,
      answers: answered(t.answers),
      files: filesOf(t.inspection_id),
    })),
  };
};

/** GET /licenses/:licenseId/delete-check */
const licenseDeleteCheck = async (req, res) => {
  try {
    if (!isUuid(req.params.licenseId)) return fail(res, 400, "Invalid license id.");
    const license = await findInScope(CompanyLicense, req.params.licenseId, req);
    if (!license) return fail(res, 404, "License not found.");
    return res.status(200).json({ success: true, data: await deleteCheckOf(license.license_id) });
  } catch (error) {
    return handleError(res, error, "Failed to check the license.");
  }
};

/**
 * DELETE /licenses/:licenseId — ?with_tasks=1 also deletes its inspection tasks that were never submitted
 * (with their history, answers and files); ?with_answers=1 is needed when some of them have saved answers or files.
 * A license with a submitted inspection can't be deleted.
 */
const deleteLicense = async (req, res) => {
  const t = await sequelize.transaction();
  let storageKeys = [];
  try {
    if (!isUuid(req.params.licenseId)) throw Object.assign(new Error("Invalid license id."), { status: 400 });
    const license = await findInScope(CompanyLicense, req.params.licenseId, req);
    if (!license) throw Object.assign(new Error("License not found."), { status: 404 });
    const check = await deleteCheckOf(license.license_id, t);
    if (check.submitted)
      throw Object.assign(new Error(`This license has ${check.submitted} submitted inspection${check.submitted === 1 ? "" : "s"}. Set its status to revoked or expired instead.`), {
        status: 409,
        extra: { code: "HAS_SUBMITTED", ...check },
      });
    if (check.tasks.length && req.query.with_tasks !== "1")
      throw Object.assign(new Error("This license has inspection tasks. Confirm that they are deleted with it."), { status: 409, extra: { code: "HAS_TASKS", ...check } });
    const saved = check.tasks.some((x) => x.answers || x.files);
    if (saved && req.query.with_answers !== "1")
      throw Object.assign(new Error("Some of its tasks have saved answers or files. Confirm that they are deleted too."), { status: 409, extra: { code: "HAS_ANSWERS", ...check } });

    if (check.tasks.length) {
      const db = require("../../models");
      const ids = check.tasks.map((x) => x.inspection_id);
      const files = await db.InspectionFile.scope("withStorage").findAll({ where: { inspection_id: ids }, attributes: ["file_id", "storage_key"], transaction: t });
      storageKeys = files.map((f) => f.storage_key).filter(Boolean);
      // Notifications about these tasks; the tasks' history, files and openings go with them (cascade)
      await db.Notification.destroy({ where: { related_entity_type: "inspection", related_entity_id: ids }, transaction: t });
      await db.Inspection.destroy({ where: { inspection_id: ids }, transaction: t });
    }
    const companyId = license.company_id;
    await license.destroy({ transaction: t });
    await t.commit();
    // Stored files of the deleted tasks (after the database change is saved)
    const storage = require("../../services/fileStorage");
    for (const key of storageKeys) await storage.remove(key).catch(() => {});
    const n = check.tasks.length;
    return res.status(200).json({
      success: true,
      message: n ? `License deleted, with ${n} inspection task${n === 1 ? "" : "s"} that ${n === 1 ? "was" : "were"} never submitted.` : "License deleted.",
      data: await loadCompany(companyId),
    });
  } catch (error) {
    if (!t.finished) await t.rollback();
    if (error.status) return fail(res, error.status, error.message, error.extra);
    if (error.name === "SequelizeForeignKeyConstraintError") return fail(res, 409, "This license is still used elsewhere. Set its status to revoked or expired instead.");
    return handleError(res, error, "Failed to delete license.");
  }
};

/* =================== Flat license list (for planning inspections) =================== */
const getLicenses = async (req, res) => {
  try {
    const { page, limit, offset } = pageParams(req.query, 50);
    const and = [scopeWhere(req), ...licenseConditions(req.query, `"CompanyLicense"`).map((c) => literal(c))];
    if (req.query.search?.trim()) {
      const term = likeContains(req.query.search);
      and.push({
        [Op.or]: [
          { license_number: { [Op.iLike]: term } },
          { site_name: { [Op.iLike]: term } },
          { "$company.name$": { [Op.iLike]: term } },
        ],
      });
    }
    const { count, rows } = await CompanyLicense.findAndCountAll({
      where: { [Op.and]: and },
      include: [{ model: Company, as: "company", attributes: ["company_id", "name", "name_am", "is_active"] }, sectorInclude, licenseMineralsInclude, licenseAreasInclude, licenseTeamsInclude],
      order: [[{ model: Company, as: "company" }, "name", "ASC"], ["license_number", "ASC"]],
      distinct: true,
      subQuery: false,
      limit,
      offset,
    });
    return res.status(200).json({ success: true, data: rows, meta: pageMeta(count, page, limit) });
  } catch (error) {
    return handleError(res, error, "Failed to fetch licenses.");
  }
};

/* =================== License areas for the map =================== */
/**
 * GET /api/licenses/map — every matching license with its area (GeoJSON in WGS 84), company, team,
 * last inspection score and open / overdue tasks. Same filters as the company list, plus
 * team_id, round_id (its teams and tasks; default: each license's newest team and task), red_zone=true and overdue=true. Licenses without a surveyed area come back with
 * boundary null (the page says how many are not on the map).
 */
const getLicenseMap = async (req, res) => {
  try {
    const q = req.query;
    const where = [scopeSql(req, "l"), ...licenseConditions(q, "l")];
    const r = {};
    if (q.search?.trim()) {
      where.push(`(c.name ILIKE :term OR c.name_am ILIKE :term OR c.tin ILIKE :term OR l.license_number ILIKE :term)`);
      r.term = likeContains(q.search);
    }
    // One round: only its teams and its tasks
    let teamRound = "";
    let taskRound = "";
    if (q.round_id) {
      if (!isUuid(q.round_id)) return fail(res, 400, "Invalid round_id.");
      teamRound = "AND tm.round_id = :round";
      taskRound = `AND ${inRoundSql("i", ":round")}`;
      r.round = q.round_id;
    }
    if (q.team_id === "none") where.push(`NOT EXISTS (SELECT 1 FROM team_licenses tl JOIN teams tm ON tm.team_id = tl.team_id ${teamRound} WHERE tl.license_id = l.license_id)`);
    else if (q.team_id) {
      if (!isUuid(q.team_id)) return fail(res, 400, "Invalid team_id.");
      where.push(`EXISTS (SELECT 1 FROM team_licenses tl WHERE tl.license_id = l.license_id AND tl.team_id = :team)`);
      r.team = q.team_id;
    }
    // The current task of each license: its latest one, or the latest of one schedule (the Teams map's "Round")
    let taskSchedule = "";
    if (q.schedule_id) {
      if (!isUuid(q.schedule_id)) return fail(res, 400, "Invalid schedule_id.");
      taskSchedule = "AND i.schedule_id = :sched";
      r.sched = q.schedule_id;
    }
    if (q.red_zone === "true") where.push(`l.notes ILIKE '%red zone%'`);
    if (q.overdue === "true") where.push(`EXISTS (SELECT 1 FROM inspections i WHERE i.license_id = l.license_id AND ${overdueSql("i")} ${taskRound})`);
    if (q.is_active === "true" || q.is_active === "false") where.push(`c.is_active = ${q.is_active === "true"}`);

    const [rows] = await sequelize.query(
      `SELECT l.license_id, l.license_number, l.license_type, l.status, l.boundary, l.center_lat, l.center_lng, l.notes,
              l.travel_mode, l.airport, l.mineral_text,
              c.company_id, c.name AS company_name, sec.name AS sector_name,
              t.team_id, t.name AS team_name, t.round_name AS team_round,
              (SELECT string_agg(m.name, ', ' ORDER BY m.name) FROM license_minerals lm JOIN minerals m ON m.mineral_id = lm.mineral_id WHERE lm.license_id = l.license_id) AS minerals,
              (SELECT string_agg(DISTINCT COALESCE(g.name, p.name, a.name), ', ')
                 FROM license_areas la JOIN admin_areas a ON a.area_id = la.area_id
                 LEFT JOIN admin_areas p ON p.area_id = a.parent_id LEFT JOIN admin_areas g ON g.area_id = p.parent_id
                WHERE la.license_id = l.license_id) AS region,
              (SELECT string_agg(a.name, ', ' ORDER BY a.name) FROM license_areas la JOIN admin_areas a ON a.area_id = la.area_id AND a.level = 'woreda' WHERE la.license_id = l.license_id) AS woreda,
              (SELECT i.score::float FROM inspections i WHERE i.license_id = l.license_id AND i.status = 'submitted' ORDER BY i.submitted_at DESC LIMIT 1) AS last_score,
              (SELECT MAX(i.submitted_at) FROM inspections i WHERE i.license_id = l.license_id AND i.status = 'submitted') AS last_inspected_at,
              (SELECT COUNT(*)::int FROM inspections i WHERE i.license_id = l.license_id AND i.status <> 'submitted' AND NOT ${closedRoundSql("i")} ${taskRound}) AS open_tasks,
              (SELECT COUNT(*)::int FROM inspections i WHERE i.license_id = l.license_id AND ${overdueSql("i")} ${taskRound}) AS overdue_tasks,
              tk.inspection_id AS task_id, tk.status AS task_status, tk.due_at AS task_due_at, tk.occurrence_date AS task_round, tk.submitted_at AS task_submitted_at, COALESCE(tk.closed, false) AS task_closed
         FROM company_licenses l
         JOIN companies c ON c.company_id = l.company_id
         JOIN sector_nodes sec ON sec.sector_node_id = l.sector_node_id
         LEFT JOIN LATERAL (SELECT tm.team_id, tm.name, tr.name AS round_name FROM team_licenses tl JOIN teams tm ON tm.team_id = tl.team_id ${teamRound}
                             JOIN inspection_rounds tr ON tr.round_id = tm.round_id
                             WHERE tl.license_id = l.license_id ORDER BY tr.number DESC, tl.created_at LIMIT 1) t ON TRUE
         LEFT JOIN LATERAL (SELECT i.inspection_id, i.status, i.due_at, i.occurrence_date, i.submitted_at, ${closedRoundSql("i")} AS closed FROM inspections i
                             WHERE i.license_id = l.license_id ${taskSchedule} ${taskRound}
                             ORDER BY i.occurrence_date DESC, i.created_at DESC LIMIT 1) tk ON TRUE
        WHERE ${where.join(" AND ")}
        ORDER BY c.name, l.license_number`,
      { replacements: r },
    );
    return res.status(200).json({
      success: true,
      data: rows,
      meta: { licenses: rows.length, companies: new Set(rows.map((x) => x.company_id)).size, without_area: rows.filter((x) => !x.boundary).length },
    });
  } catch (error) {
    return handleError(res, error, "Failed to load the map.");
  }
};

/* =================== Counts for the page header =================== */
const getCompanyStats = async (req, res) => {
  try {
    const s = scopeSql(req);
    const [[row]] = await sequelize.query(`
      SELECT
        (SELECT COUNT(*)::int FROM companies WHERE is_active AND ${s}) AS companies,
        (SELECT COUNT(*)::int FROM company_licenses WHERE ${s}) AS licenses,
        (SELECT COUNT(*)::int FROM company_licenses WHERE license_type = 'exploration' AND ${s}) AS exploration,
        (SELECT COUNT(*)::int FROM company_licenses WHERE license_type = 'mining' AND ${s}) AS mining,
        (SELECT COUNT(*)::int FROM company_licenses WHERE status = 'active' AND ${s}) AS active_licenses`);
    return res.status(200).json({ success: true, data: row });
  } catch (error) {
    return handleError(res, error, "Failed to fetch counts.");
  }
};

module.exports = {
  getCompanies,
  getCompanyById,
  createCompany,
  updateCompany,
  addLicense,
  updateLicense,
  deleteLicense,
  licenseDeleteCheck,
  getLicenses,
  getLicenseMap,
  getCompanyStats,
};
