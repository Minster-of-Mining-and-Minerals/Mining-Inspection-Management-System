const { Op, QueryTypes, literal } = require("sequelize");
const { validate: isUuid } = require("uuid");
const {
  sequelize,
  Inspection,
  InspectionEvent,
  InspectionSchedule,
  InspectionRound,
  Form,
  FormVersion,
  CompanyLicense,
  Company,
  Team,
  TeamMember,
  User,
  Mineral,
  AdminArea,
  SectorNode,
  SectionOpeningItem,
} = require("../../models");
const { visibleTasksSql, isShown } = require("../../services/roundService");
const { overdueSql, inRoundSql } = require("../../utils/roundSql");
const { labelRepeatedTeams } = require("../../utils/teamLabels");
const { validateAnswers, scoreOf, visibleStructure } = require("../../utils/formAnswers");
const { likeContains } = require("../../utils/search");
const { scopeWhere } = require("../../services/sectorScope");
const { positionInArea } = require("../../utils/geodesy");

const fail = (res, status, message, extra) => res.status(status).json({ success: false, message, ...extra });
const { can, myMemberships, loadTask, assertRoundOpen } = require("./inspectionAccess");
const { listFiles, sanitizeFileRefs, removeUnusedFiles } = require("./inspectionFileController");
const notify = require("../../services/inspectionNotifications");
const exporter = require("../../services/inspectionExport");
const { placeOf } = require("../../services/placeService");
const { isComputer, phoneRequiredToSubmit } = require("../../utils/device");
const { activePeriodSql } = require("../../utils/activePeriod");
const openings = require("../../services/sectionOpeningService");

const LIST_INCLUDE = [
  { model: Company, as: "company", attributes: ["company_id", "name", "name_am"] },
  { model: CompanyLicense, as: "license", attributes: ["license_id", "license_number", "license_type", "site_name"] },
  { model: Team, as: "team", attributes: ["team_id", "name", "code"] },
  { model: Form, as: "form", attributes: ["form_id", "name", "name_am", "code"] },
  { model: InspectionSchedule, as: "schedule", attributes: ["schedule_id", "name", "frequency"], include: [{ model: InspectionRound, as: "round", attributes: ["round_id", "name", "number", "status"] }] },
  { model: User, as: "submitter", attributes: ["user_id", "full_name"] },
];
const LIST_ATTRS = { exclude: ["answers", "submit_device", "submit_ip"] };

/** The task as lists show it. "overdue" = not submitted, past its due time, and its round still open. */
const summary = (i) => {
  const p = i.get ? i.get({ plain: true }) : i;
  const round = p.schedule?.round ?? null;
  const round_closed = round?.status === "closed";
  return { ...p, round, round_closed, is_overdue: p.status !== "submitted" && !round_closed && new Date(p.due_at) < new Date() };
};

const STATUS_FILTERS = {
  todo: { status: "todo" },
  in_progress: { status: "in_progress" },
  open: { status: { [Op.ne]: "submitted" } },
  submitted: { status: "submitted" },
  late: { status: "submitted", is_late: true },
  no_team: { team_id: null, status: { [Op.ne]: "submitted" } },
  on_time: { status: "submitted", is_late: false },
  returned: { return_count: { [Op.gt]: 0 } },
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const localDay = (col) => `("Inspection"."${col}" AT TIME ZONE 'Africa/Addis_Ababa')::date`;

/* =================== lists =================== */

/**
 * The list filters as a where clause (null: the user sees no tasks).
 * `ignore`: filters left out (the team progress summary counts every team and status).
 */
const listWhere = async (req, q, ignore = []) => {
    const where = { ...scopeWhere(req) };
    const and = [];
    if (!can(req, "read_all")) {
      const mine = await myMemberships(req);
      if (!mine.length) return null;
      and.push(literal(visibleTasksSql(mine, '"Inspection"')));
    } else if (!ignore.includes("team_id") && q.team_id && isUuid(q.team_id)) where.team_id = q.team_id;
    if (q.schedule_id && isUuid(q.schedule_id)) where.schedule_id = q.schedule_id;
    if (q.license_id && isUuid(q.license_id)) where.license_id = q.license_id;
    if (q.company_id && isUuid(q.company_id)) where.company_id = q.company_id;
    if (q.occurrence_date && /^\d{4}-\d{2}-\d{2}$/.test(q.occurrence_date)) where.occurrence_date = q.occurrence_date;
    const f = ignore.includes("status") ? null : STATUS_FILTERS[q.status];
    if (f) Object.assign(where, f);
    if (!ignore.includes("status") && q.status === "overdue") and.push(literal(overdueSql('"Inspection"')));
    if (q.round_id && isUuid(q.round_id)) and.push(literal(inRoundSql('"Inspection"', `'${q.round_id}'`)));
    // Dashboard drill-down: form, inspector, license type, region, and a date range
    // on the submission day (date_field=submitted, the default), the day the tasks opened (date_field=assigned),
    // or as the dashboard counts them (date_field=active): submitted in those days, or not submitted yet
    if (q.form_id && isUuid(q.form_id)) where.form_id = q.form_id;
    if (q.submitted_by && isUuid(q.submitted_by)) where.submitted_by = q.submitted_by;
    if (["exploration", "mining"].includes(q.license_type)) where["$license.license_type$"] = q.license_type;
    if (q.region_id && isUuid(q.region_id)) {
      and.push(
        literal(`EXISTS (SELECT 1 FROM license_areas la JOIN admin_areas a ON a.area_id = la.area_id
                 LEFT JOIN admin_areas p ON p.area_id = a.parent_id LEFT JOIN admin_areas g ON g.area_id = p.parent_id
                 WHERE la.license_id = "Inspection"."license_id" AND '${q.region_id}' IN (a.area_id, p.area_id, g.area_id))`),
      );
    }
    // Sections opened for update after submitting: still open / the team tapped Done
    if (!ignore.includes("status") && q.status === "open_update") {
      where.status = "submitted";
      and.push(literal(`EXISTS (SELECT 1 FROM section_opening_items it JOIN section_openings o ON o.opening_id = it.opening_id
               WHERE it.inspection_id = "Inspection"."inspection_id" AND it.status = 'waiting'
                 AND o.closed_at IS NULL AND (o.until IS NULL OR o.until > NOW()))`));
    }
    if (!ignore.includes("status") && q.status === "updated") {
      where.status = "submitted";
      and.push(literal(`EXISTS (SELECT 1 FROM section_opening_items it WHERE it.inspection_id = "Inspection"."inspection_id" AND it.status = 'done')`));
    }
    const dayCol = q.date_field === "assigned" ? null : "submitted_at";
    const activeDay = (d) => (DAY.test(d || "") ? `'${d}'` : null);
    if (q.date_field === "active") and.push(...activePeriodSql('"Inspection"', activeDay(q.from), activeDay(q.to)).map((s) => literal(s)));
    else for (const [param, op] of [
      ["from", ">="],
      ["to", "<="],
    ]) {
      if (!DAY.test(q[param] || "")) continue;
      and.push(literal(dayCol ? `${localDay(dayCol)} ${op} '${q[param]}'` : `"Inspection"."occurrence_date" ${op} '${q[param]}'`));
    }
    if (and.length) where[Op.and] = and;
    if (q.search?.trim()) {
      const term = likeContains(q.search);
      where[Op.or] = [{ "$company.name$": { [Op.iLike]: term } }, { "$license.license_number$": { [Op.iLike]: term } }];
    }
    return where;
};

/**
 * The latest "open for update" of each inspection: Map(inspection_id → { state, until, sections, done_at, opening_id }).
 * state: open (waiting, still open) · done (the team tapped Done updating) · closed (closed or past the deadline before Done)
 */
const updateStatesOf = async (ids) => {
  const out = new Map();
  if (!ids.length) return out;
  const rows = await sequelize.query(
    `SELECT DISTINCT ON (it.inspection_id) it.inspection_id, it.status, it.done_at, o.opening_id, o.until, o.closed_at, o.section_labels
       FROM section_opening_items it JOIN section_openings o ON o.opening_id = it.opening_id
      WHERE it.inspection_id IN (:ids)
      ORDER BY it.inspection_id, (it.status = 'waiting' AND o.closed_at IS NULL AND (o.until IS NULL OR o.until > NOW())) DESC, it.created_at DESC`,
    { replacements: { ids }, type: QueryTypes.SELECT },
  );
  for (const r of rows) {
    const open = !r.closed_at && (!r.until || new Date(r.until) > new Date());
    out.set(r.inspection_id, {
      state: r.status === "done" ? "done" : open ? "open" : "closed",
      until: r.until,
      sections: r.section_labels || [],
      done_at: r.done_at,
      closed_at: r.closed_at ?? (r.until && !open ? r.until : null),
      opening_id: r.opening_id,
    });
  }
  return out;
};

/** All tasks (inspections:read_all), or the user's team's tasks (read_own). Open ones carry how much is answered. */
const getInspections = async (req, res) => {
  try {
    const q = req.query;
    const where = await listWhere(req, q);
    if (!where) return res.status(200).json({ success: true, data: [], meta: { totalItems: 0, totalPages: 0, currentPage: 1, itemsPerPage: 50 } });
    const limit = Math.min(200, Math.max(1, parseInt(q.limit, 10) || 50));
    const page = Math.max(1, parseInt(q.page, 10) || 1);

    // In progress: the most advanced first. Progress is worked out from the answers, so all the
    // in-progress tasks are ranked here, then the page is cut from that order.
    if (q.status === "in_progress") {
      const all = await Inspection.findAll({ where, include: LIST_INCLUDE, attributes: ["inspection_id", "status", "form_version_id", "due_at", "license_id"] });
      const progressAll = await progressOf(all);
      const pct = (id) => {
        const p = progressAll.get(id);
        return p?.total ? p.answered / p.total : 0;
      };
      const ranked = all.sort((a, b) => pct(b.inspection_id) - pct(a.inspection_id) || new Date(a.due_at) - new Date(b.due_at)).map((t) => t.inspection_id);
      const pageIds = ranked.slice((page - 1) * limit, page * limit);
      const rowsById = new Map((await Inspection.findAll({ where: { inspection_id: pageIds }, include: LIST_INCLUDE, attributes: LIST_ATTRS })).map((r) => [r.inspection_id, r]));
      const pageRows = pageIds.map((id) => rowsById.get(id)).filter(Boolean);
      return res.status(200).json({
        success: true,
        data: pageRows.map((r) => ({ ...summary(r), progress: progressAll.get(r.inspection_id) ?? null })),
        meta: { totalItems: ranked.length, totalPages: Math.ceil(ranked.length / limit), currentPage: page, itemsPerPage: limit },
      });
    }

    const { rows, count } = await Inspection.findAndCountAll({
      where,
      include: LIST_INCLUDE,
      attributes: LIST_ATTRS,
      order:
        q.sort === "score"
          ? [[literal('"Inspection"."score" IS NULL'), "ASC"], ["score", "ASC"], ["submitted_at", "DESC"]]
          : q.status === "submitted" || q.status === "late" || q.status === "on_time"
            ? [["submitted_at", "DESC"]]
            : !q.status
              ? // All: submitted ones first, the newest submission on top; then the rest, newest round first
                [
                  [literal(`"Inspection"."status" = 'submitted'`), "DESC"],
                  ["submitted_at", "DESC NULLS LAST"],
                  ["occurrence_date", "DESC"],
                  [{ model: Company, as: "company" }, "name", "ASC"],
                ]
              : [
                ["occurrence_date", "DESC"],
                [{ model: Company, as: "company" }, "name", "ASC"],
              ],
      limit,
      offset: (page - 1) * limit,
      distinct: true,
    });
    const progress = await progressOf(rows);
    const updates = await updateStatesOf(rows.filter((r) => r.status === "submitted").map((r) => r.inspection_id));
    return res.status(200).json({
      success: true,
      data: rows.map((r) => ({ ...summary(r), progress: progress.get(r.inspection_id) ?? null, update_state: updates.get(r.inspection_id) ?? null })),
      meta: { totalItems: count, totalPages: Math.ceil(count / limit), currentPage: page, itemsPerPage: limit },
    });
  } catch (error) {
    console.error("getInspections", error);
    return fail(res, 500, "Failed to fetch inspections.");
  }
};

/**
 * GET /api/inspections/export?format=csv|json&detail=summary|answers — the inspections matching the
 * list's filters (all pages), as a file to download. See services/inspectionExport.js.
 */
const exportInspections = async (req, res) => {
  try {
    const q = req.query;
    const format = q.format === "json" ? "json" : "csv";
    const detail = q.detail === "answers" ? "answers" : "summary";
    const where = await listWhere(req, q);
    const tasks = where
      ? await Inspection.findAll({
          where,
          include: LIST_INCLUDE,
          attributes: detail === "answers" ? { exclude: ["submit_device", "submit_ip"] } : LIST_ATTRS,
          order: [["occurrence_date", "DESC"], [{ model: Company, as: "company" }, "name", "ASC"]],
        })
      : [];
    const areas = await areasOf(tasks.map((t) => t.license_id));
    let rows;
    if (detail === "summary") {
      const progress = await progressOf(tasks);
      rows = tasks.map((t) => exporter.summaryRow(t, areas.get(t.license_id), progress.get(t.inspection_id)));
    } else {
      const versionIds = [...new Set(tasks.map((t) => t.form_version_id).filter(Boolean))];
      const defs = new Map((await FormVersion.findAll({ where: { version_id: versionIds }, attributes: ["version_id", "definition"] })).map((v) => [v.version_id, v.definition]));
      rows = tasks.filter((t) => defs.has(t.form_version_id)).flatMap((t) => exporter.answerRows(t, defs.get(t.form_version_id), areas.get(t.license_id)));
    }
    const stamp = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Addis_Ababa" });
    const name = `inspections-${detail}-${stamp}.${format}`;
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    if (format === "json") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.status(200).send(JSON.stringify({ exported_at: new Date().toISOString(), detail, count: rows.length, rows }, null, 2));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    return res.status(200).send(exporter.toCsv(rows));
  } catch (error) {
    console.error("exportInspections", error);
    return fail(res, 500, "Failed to export the inspections.");
  }
};

/**
 * GET /api/inspections/team-progress — per team, the tasks matching the list's other filters
 * (search, region, round, dates …; not team or status): total, not started, in progress, submitted,
 * overdue. "No team" is one row (team_id null). Sorted by team name.
 */
const getTeamProgress = async (req, res) => {
  try {
    const where = await listWhere(req, req.query, ["team_id", "status"]);
    if (!where) return res.status(200).json({ success: true, data: [] });
    const rows = await Inspection.findAll({
      where,
      attributes: ["inspection_id", "team_id", "status", "due_at"],
      include: [
        { model: Company, as: "company", attributes: [] },
        { model: CompanyLicense, as: "license", attributes: [] },
        { model: Team, as: "team", attributes: ["team_id", "name"], include: [{ model: SectorNode, as: "sector", attributes: ["name"] }, { model: InspectionRound, as: "round", attributes: ["name", "status"] }] },
      ],
    });
    const now = new Date();
    const byTeam = new Map();
    for (const r of rows) {
      const key = r.team_id ?? "none";
      if (!byTeam.has(key))
        byTeam.set(key, { team_id: r.team_id ?? null, name: r.team?.name ?? "No team", sector_name: r.team?.sector?.name ?? null, round_name: r.team?.round?.name ?? null, total: 0, todo: 0, in_progress: 0, submitted: 0, overdue: 0 });
      const t = byTeam.get(key);
      t.total++;
      t[r.status] = (t[r.status] ?? 0) + 1;
      if (r.status !== "submitted" && r.team?.round?.status !== "closed" && new Date(r.due_at) < now) t.overdue++;
    }
    // Same team name in several sectors or rounds: say which
    const list = labelRepeatedTeams([...byTeam.values()]);
    const data = list.sort((a, b) => (!a.team_id ? 1 : !b.team_id ? -1 : a.name.localeCompare(b.name, undefined, { numeric: true })));
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error("getTeamProgress", error);
    return fail(res, 500, "Failed to fetch team progress.");
  }
};

/** Region / zone / woreda names of licenses: Map(license_id -> { region, zone, woreda }) */
const areasOf = async (licenseIds) => {
  const out = new Map();
  if (!licenseIds.length) return out;
  const rows = await sequelize.query(
    `SELECT la.license_id, a.level, a.name FROM license_areas la JOIN admin_areas a ON a.area_id = la.area_id WHERE la.license_id IN (:ids) ORDER BY a.name`,
    { replacements: { ids: [...new Set(licenseIds)] }, type: QueryTypes.SELECT },
  );
  for (const r of rows) {
    if (!out.has(r.license_id)) out.set(r.license_id, { region: [], zone: [], woreda: [] });
    out.get(r.license_id)[r.level]?.push(r.name);
  }
  const joined = new Map();
  for (const [id, a] of out) joined.set(id, { region: a.region.join(", ") || null, zone: a.zone.join(", ") || null, woreda: a.woreda.join(", ") || null });
  return joined;
};

/**
 * Answered / total questions of started tasks: Map(inspection_id -> { answered, total }).
 * Only the inspector's own work counts: questions filled in from the license (prefill) are left out,
 * and a table with a row per team member (the signatures) counts once a row is signed or dated,
 * not for the team names it starts with. Photo / signature questions are left out too.
 */
const progressOf = async (tasks) => {
  const started = tasks.filter((t) => t.status === "in_progress" && t.form_version_id);
  const out = new Map();
  if (!started.length) return out;
  const [answers, versions] = await Promise.all([
    Inspection.findAll({ where: { inspection_id: started.map((t) => t.inspection_id) }, attributes: ["inspection_id", "answers"] }),
    FormVersion.findAll({ where: { version_id: [...new Set(started.map((t) => t.form_version_id))] }, attributes: ["version_id", "definition"] }),
  ]);
  const defs = new Map(versions.map((v) => [v.version_id, v.definition]));
  const ans = new Map(answers.map((a) => [a.inspection_id, a.answers || {}]));
  const filled = (v) => v != null && v !== "" && !(Array.isArray(v) && !v.length) && !(typeof v === "object" && !Array.isArray(v) && ("value" in v ? !v.value : "rows" in v ? !v.rows?.length : false));
  const teamTableSigned = (v) => (v?.rows || []).some((r) => Object.entries(r?.cells || {}).some(([k, x]) => k !== "full_name" && x != null && x !== ""));
  const answered = (f, v) => (f.type === "table" && f.team_rows ? teamTableSigned(v) : filled(v));
  for (const t of started) {
    const def = defs.get(t.form_version_id);
    if (!def) continue;
    const a = ans.get(t.inspection_id) || {};
    const fields = visibleStructure(def, t.license?.license_type, a)
      .flatMap((s) => s.fields)
      .filter((f) => f.type !== "photo" && f.type !== "signature" && !f.prefill);
    out.set(t.inspection_id, { answered: fields.filter((f) => answered(f, a[f.key])).length, total: fields.length });
  }
  return out;
};

/**
 * The tasks of the signed-in inspector's teams (one per round). Each open task is in exactly one group:
 * returned (sent back for correction) › overdue › in_progress › todo. Plus the submitted ones, and what was
 * not submitted before its round was closed (not_submitted: read only). Hidden ones: services/roundService.js.
 * Every task carries its license's region / zone and, once started, how much is answered.
 */
const getMyTasks = async (req, res) => {
  try {
    const memberships = await myMemberships(req);
    const empty = { returned: 0, overdue: 0, in_progress: 0, todo: 0, open: 0, submitted: 0, to_update: 0, not_submitted: 0 };
    if (!memberships.length) return res.status(200).json({ success: true, data: { team: null, rounds: [], todo: [], submitted: [], to_update: [], not_submitted: [], counts: empty } });
    const visible = literal(visibleTasksSql(memberships, '"Inspection"'));
    const mineWhere = (status) => ({ status, [Op.and]: [visible] });
    const [open, submitted, submittedCount] = await Promise.all([
      Inspection.findAll({ where: mineWhere({ [Op.ne]: "submitted" }), include: LIST_INCLUDE, attributes: LIST_ATTRS, order: [["due_at", "ASC"]], limit: 500 }),
      Inspection.findAll({ where: mineWhere("submitted"), include: LIST_INCLUDE, attributes: LIST_ATTRS, order: [["submitted_at", "DESC"]], limit: Math.min(500, parseInt(req.query.submitted_limit, 10) || 100) }),
      Inspection.count({ where: mineWhere("submitted") }),
    ]);
    // Submitted tasks with sections opened for update: { inspection_id → { until, section_keys, section_labels } }
    const openUpdates = await sequelize.query(
      `SELECT it.inspection_id, o.until, o.section_keys, o.section_labels
         FROM section_opening_items it
         JOIN section_openings o ON o.opening_id = it.opening_id
         JOIN inspections i ON i.inspection_id = it.inspection_id
        WHERE it.status = 'waiting' AND o.closed_at IS NULL AND (o.until IS NULL OR o.until > NOW())
          AND i.team_id IN (:teamIds) AND i.status = 'submitted'`,
      { replacements: { teamIds: memberships.map((m) => m.team_id) }, type: QueryTypes.SELECT },
    );
    const updates = new Map();
    for (const r of openUpdates) {
      const u = updates.get(r.inspection_id) || { until: r.until, section_keys: [], section_labels: [] };
      // The latest deadline; none when one of them has no deadline
      if (!r.until || !u.until) u.until = null;
      else if (new Date(r.until) > new Date(u.until)) u.until = r.until;
      u.section_keys = [...new Set([...u.section_keys, ...(r.section_keys || [])])];
      u.section_labels = [...new Set([...u.section_labels, ...(r.section_labels || [])])];
      updates.set(r.inspection_id, u);
    }
    const toUpdate = updates.size
      ? await Inspection.findAll({ where: { inspection_id: [...updates.keys()] }, include: LIST_INCLUDE, attributes: LIST_ATTRS, order: [["submitted_at", "DESC"]] })
      : [];
    const all = [...open, ...submitted, ...toUpdate];
    const [areas, progress, updateStates] = await Promise.all([
      areasOf(all.map((t) => t.license_id)),
      progressOf(open),
      updateStatesOf([...submitted, ...toUpdate].map((t) => t.inspection_id)),
    ]);
    const enrich = (t) => {
      const s = summary(t);
      const group = s.status === "submitted" ? "submitted" : s.round_closed ? "not_submitted" : s.status === "in_progress" && s.return_count > 0 ? "returned" : s.is_overdue ? "overdue" : s.status;
      return { ...s, group, area: areas.get(s.license_id) ?? null, progress: progress.get(s.inspection_id) ?? null, open_update: updates.get(s.inspection_id) ?? null, update_state: updateStates.get(s.inspection_id) ?? null };
    };
    const unfinished = open.map(enrich);
    const openRows = unfinished.filter((t) => t.group !== "not_submitted");
    const notSubmitted = unfinished.filter((t) => t.group === "not_submitted");
    const counts = { ...empty, open: openRows.length, not_submitted: notSubmitted.length, submitted: submittedCount, to_update: toUpdate.length };
    for (const t of openRows) counts[t.group]++;
    return res.status(200).json({
      success: true,
      data: {
        // The team they mostly need (current round), and their team in every round
        team: memberships[0].team,
        role: memberships[0].role,
        rounds: memberships.filter(isShown).map((m) => ({ round_id: m.round.round_id, name: m.round.name, number: m.round.number, state: m.round.state, hides_finished: m.round.hides_finished, team: m.team, role: m.role })),
        todo: openRows,
        submitted: submitted.map(enrich),
        to_update: toUpdate.map(enrich),
        not_submitted: notSubmitted,
        counts,
      },
    });
  } catch (error) {
    console.error("getMyTasks", error);
    return fail(res, 500, "Failed to fetch your tasks.");
  }
};

/** Submitted inspections of one license over time. */
const getLicenseHistory = async (req, res) => {
  try {
    if (!isUuid(req.params.licenseId)) return fail(res, 400, "Invalid license id.");
    const where = { license_id: req.params.licenseId, status: "submitted", ...scopeWhere(req) };
    if (!can(req, "read_all")) {
      const mine = await myMemberships(req);
      if (!mine.length) return fail(res, 403, "You are not in a team.");
      where[Op.and] = [literal(visibleTasksSql(mine, '"Inspection"'))];
    }
    const rows = await Inspection.findAll({ where, include: LIST_INCLUDE, attributes: LIST_ATTRS, order: [["submitted_at", "DESC"]], limit: 200 });
    return res.status(200).json({ success: true, data: rows.map(summary) });
  } catch (error) {
    console.error("getLicenseHistory", error);
    return fail(res, 500, "Failed to fetch the license history.");
  }
};

/* =================== one task =================== */

/** Values that "prefill" questions start with (company name, license number …). */
/** Names of the inspection team's current members (leaders first, then by name). */
const teamMemberNames = async (inspection) => {
  if (!inspection.team_id) return [];
  const members = await TeamMember.findAll({
    where: { team_id: inspection.team_id, left_on: null },
    include: [{ model: User, as: "user", attributes: ["full_name"] }],
    order: [["role", "ASC"], [{ model: User, as: "user" }, "full_name", "ASC"]],
  });
  return members.map((m) => m.user?.full_name).filter(Boolean);
};

const prefillValues = async (inspection) => {
  const license = await CompanyLicense.findByPk(inspection.license_id, {
    include: [
      { model: Company, as: "company" },
      { model: Mineral, as: "minerals", attributes: ["name"], through: { attributes: [] } },
      { model: AdminArea, as: "areas", attributes: ["name", "level"], through: { attributes: [] } },
    ],
  });
  const members = inspection.team_id
    ? await TeamMember.findAll({ where: { team_id: inspection.team_id, left_on: null }, include: [{ model: User, as: "user", attributes: ["full_name"] }], order: [["role", "ASC"]] })
    : [];
  const areas = (level) => (license?.areas || []).filter((a) => a.level === level).map((a) => a.name);
  return {
    "company.name": license?.company?.name ?? "",
    "company.contact_person": license?.company?.contact_person ?? "",
    "license.license_number": license?.license_number ?? "",
    "license.license_type": license?.license_type === "mining" ? "Mining" : license?.license_type === "exploration" ? "Exploration" : "",
    "license.minerals": license?.minerals?.length ? license.minerals.map((m) => m.name).join(", ") : license?.mineral_text ?? "",
    "license.region": areas("region").join(", "),
    "license.zone_woreda": [...areas("zone"), ...areas("woreda")].join(", "),
    "license.site_name": license?.site_name ?? "",
    "inspection.date": new Date().toISOString().slice(0, 10),
    "inspection.team": members.map((m) => m.user?.full_name).filter(Boolean).join(", "),
  };
};

/** The version answered (or, before starting, the form's current version). */
const versionFor = async (task, transaction) =>
  task.form_version_id
    ? FormVersion.findByPk(task.form_version_id, { transaction })
    : FormVersion.findOne({ where: { form_id: task.form_id, status: "published" }, transaction });

const sendError = (res, error, fallback) => {
  if (error.status) return fail(res, error.status, error.message, error.extra);
  console.error(fallback, error);
  return fail(res, 500, fallback);
};

const getInspectionById = async (req, res) => {
  try {
    const { task, rights, open } = await loadTask(req, req.params.id);
    const full = await Inspection.findByPk(task.inspection_id, {
      include: [
        ...LIST_INCLUDE,
        { model: User, as: "lastSaver", attributes: ["user_id", "full_name"] },
        { model: InspectionEvent, as: "events", include: [{ model: User, as: "user", attributes: ["user_id", "full_name"] }] },
      ],
      order: [[{ model: InspectionEvent, as: "events" }, "created_at", "ASC"]],
    });
    const version = await versionFor(task);
    const data = summary(full);
    // The license area for the site map (GeoJSON in WGS 84; null when it has no surveyed area)
    const site = await CompanyLicense.scope("withBoundary").findByPk(task.license_id, {
      attributes: ["boundary", "center_lat", "center_lng", "travel_mode", "airport", "notes"],
    });
    data.site = site ? site.get({ plain: true }) : null;
    if (!can(req, "read_all")) delete data.submit_ip;
    return res.status(200).json({
      success: true,
      data: {
        ...data,
        version: version ? { version_id: version.version_id, version_number: version.version_number, definition: version.definition } : null,
        prefill: task.status === "submitted" ? {} : await prefillValues(task),
        // For tables with a row per team member (e.g. the signatures)
        team_member_names: task.status === "submitted" ? [] : await teamMemberNames(task),
        files: await listFiles(task.inspection_id),
        // Sections opened for update after submitting (null when none), and the answers changed that way
        open_update: open ? { section_keys: open.section_keys, section_labels: [...new Set(open.openings.flatMap((o) => o.section_labels))], until: open.until, openings: open.openings } : null,
        updated_answers: task.status === "submitted" ? await openings.changedAnswers(task.inspection_id) : {},
        can: rights,
      },
    });
  } catch (error) {
    return sendError(res, error, "Failed to fetch the inspection.");
  }
};

/** Keep only answers to questions of the version. */
const cleanAnswers = (definition, answers) => {
  const keys = new Set((definition.sections || []).flatMap((s) => (s.fields || []).map((f) => f.key)));
  return Object.fromEntries(Object.entries(answers || {}).filter(([k]) => keys.has(k)));
};

/**
 * Save answers (team members). The first save fixes the form version.
 * `base_saved_at` = when the user's copy was loaded/saved; if a teammate saved after that, 409.
 */
const saveAnswersInternal = async (req, task, transaction) => {
  const version = await versionFor(task, transaction);
  if (!version) throw Object.assign(new Error("The checklist has no published version."), { status: 409 });
  const base = req.body.base_saved_at ? new Date(req.body.base_saved_at) : null;
  if (task.last_saved_at && task.last_saved_by !== req.user.user_id && (!base || task.last_saved_at > base)) {
    const who = await User.findByPk(task.last_saved_by, { attributes: ["full_name"] });
    throw Object.assign(new Error(`${who?.full_name ?? "A teammate"} saved changes to this inspection. Reload it to see their answers before you continue.`), {
      status: 409,
      extra: { conflict: true },
    });
  }
  const now = new Date();
  const first = !task.form_version_id;
  await task.update(
    {
      form_version_id: version.version_id,
      // only this version's questions, and only files uploaded to this inspection for that question
      answers: await sanitizeFileRefs(task.inspection_id, version.definition, cleanAnswers(version.definition, req.body.answers), transaction),
      status: "in_progress",
      last_saved_at: now,
      last_saved_by: req.user.user_id,
      ...(first ? { started_at: now, started_by: req.user.user_id } : {}),
    },
    { transaction },
  );
  if (first) await InspectionEvent.create({ inspection_id: task.inspection_id, type: "started", user_id: req.user.user_id }, { transaction });
  return version;
};

const saveAnswers = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const { task, rights, round } = await loadTask(req, req.params.id);
    await task.reload({ transaction, lock: transaction.LOCK.UPDATE });
    if (task.status === "submitted") throw Object.assign(new Error("This inspection has been submitted and can't be changed."), { status: 409 });
    assertRoundOpen(round);
    if (!rights.fill) throw Object.assign(new Error("Only members of the assigned team can fill this inspection."), { status: 403 });
    await saveAnswersInternal(req, task, transaction);
    await transaction.commit();
    return res.status(200).json({ success: true, data: { last_saved_at: task.last_saved_at, status: task.status } });
  } catch (error) {
    await transaction.rollback();
    return sendError(res, error, "Failed to save the answers.");
  }
};

/**
 * PUT /:id/office-answers — after submitting, the team fills in the sections marked after_submit
 * (e.g. 4.1, done at the office). Only those sections' answers change; the rest stays as submitted.
 * Recorded in the history as "office_update", once per person and day.
 */
const saveOfficeAnswers = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const { task, rights } = await loadTask(req, req.params.id);
    await task.reload({ transaction, lock: transaction.LOCK.UPDATE });
    // Sections filled in at the office (e.g. 4.1) lock at submit like the others; an admin opens them for update
    if (!rights.fill_after_submit) throw Object.assign(new Error("This inspection is submitted. Ask an admin to open the section for update."), { status: 403 });
    const version = await versionFor(task, transaction);
    const open = (version?.definition.sections || []).filter((s) => s.after_submit);
    if (!open.length) throw Object.assign(new Error("Nothing in this checklist can be changed after submitting."), { status: 409 });
    const base = req.body.base_saved_at ? new Date(req.body.base_saved_at) : null;
    if (task.last_saved_at && task.last_saved_by !== req.user.user_id && (!base || task.last_saved_at > base)) {
      const who = await User.findByPk(task.last_saved_by, { attributes: ["full_name"] });
      throw Object.assign(new Error(`${who?.full_name ?? "A teammate"} saved changes to this inspection. Reload it to see their answers before you continue.`), { status: 409, extra: { conflict: true } });
    }
    const keys = new Set(open.flatMap((s) => (s.fields || []).map((f) => f.key)));
    const picked = Object.fromEntries(Object.entries(req.body.answers || {}).filter(([k]) => keys.has(k)));
    const merged = { ...(task.answers || {}), ...picked };
    const now = new Date();
    await task.update(
      { answers: await sanitizeFileRefs(task.inspection_id, version.definition, cleanAnswers(version.definition, merged), transaction), last_saved_at: now, last_saved_by: req.user.user_id },
      { transaction },
    );
    // One history line per person and day
    const today = new Date(now.toLocaleString("en-US", { timeZone: "Africa/Addis_Ababa" })).toDateString();
    const last = await InspectionEvent.findOne({ where: { inspection_id: task.inspection_id, type: "office_update", user_id: req.user.user_id }, order: [["created_at", "DESC"]], transaction });
    const lastDay = last && new Date(new Date(last.created_at).toLocaleString("en-US", { timeZone: "Africa/Addis_Ababa" })).toDateString();
    const firstToday = lastDay !== today;
    if (firstToday)
      await InspectionEvent.create({ inspection_id: task.inspection_id, type: "office_update", user_id: req.user.user_id, details: { sections: open.map((s) => s.number || s.title) } }, { transaction });
    await transaction.commit();
    // Reviewers hear about it once per person and day, like the history line
    if (firstToday) notify.officeCompleted(task.inspection_id, req.user.user_id, open.map((s) => s.number || s.title));
    return res.status(200).json({ success: true, data: { last_saved_at: task.last_saved_at, status: task.status } });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return sendError(res, error, "Failed to save the answers.");
  }
};

/**
 * PUT /:id/update-answers — sections a reviewer opened for update after submitting (see
 * services/sectionOpeningService.js). Only those sections' answers change (plus after_submit sections);
 * the inspection stays submitted: submitted_at, on time / late and the location don't change.
 * Any device; no location. Each changed question is recorded for the "Updated after submitting" tag.
 */
const saveUpdateAnswers = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const { task, rights, open } = await loadTask(req, req.params.id);
    await task.reload({ transaction, lock: transaction.LOCK.UPDATE });
    if (!rights.update) throw Object.assign(new Error("These sections aren't open for update any more (closed, past the deadline, or marked done)."), { status: 409, extra: { closed: true } });
    const version = await versionFor(task, transaction);
    const def = version.definition;
    const keys = openings.fieldKeysOf(def, open.section_keys);
    const base = req.body.base_saved_at ? new Date(req.body.base_saved_at) : null;
    if (task.last_saved_at && task.last_saved_by !== req.user.user_id && (!base || task.last_saved_at > base)) {
      const who = await User.findByPk(task.last_saved_by, { attributes: ["full_name"] });
      throw Object.assign(new Error(`${who?.full_name ?? "A teammate"} saved changes to this inspection. Reload it to see their answers before you continue.`), { status: 409, extra: { conflict: true } });
    }
    const before = task.answers || {};
    const picked = Object.fromEntries(Object.entries(req.body.answers || {}).filter(([k]) => keys.has(k)));
    const clean = await sanitizeFileRefs(task.inspection_id, def, cleanAnswers(def, { ...before, ...picked }), transaction);
    const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const changed = [...keys].filter((k) => !same(before[k], clean[k]));
    if (changed.length) {
      const now = new Date();
      await task.update({ answers: clean, last_saved_at: now, last_saved_by: req.user.user_id }, { transaction });
      const mark = Object.fromEntries(changed.map((k) => [k, { at: now, by: req.user.user_id }]));
      for (const item of open.items) await item.update({ changed_answers: { ...(item.changed_answers || {}), ...mark } }, { transaction });
      // One history line per person and day
      const today = new Date(now.toLocaleString("en-US", { timeZone: "Africa/Addis_Ababa" })).toDateString();
      const last = await InspectionEvent.findOne({ where: { inspection_id: task.inspection_id, type: "update_saved", user_id: req.user.user_id }, order: [["created_at", "DESC"]], transaction });
      const lastDay = last && new Date(new Date(last.created_at).toLocaleString("en-US", { timeZone: "Africa/Addis_Ababa" })).toDateString();
      if (lastDay !== today)
        await InspectionEvent.create(
          { inspection_id: task.inspection_id, type: "update_saved", user_id: req.user.user_id, details: { sections: [...new Set(open.openings.flatMap((o) => o.section_labels))] } },
          { transaction },
        );
    }
    await transaction.commit();
    return res.status(200).json({ success: true, data: { last_saved_at: task.last_saved_at, status: task.status, changed } });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return sendError(res, error, "Failed to save the answers.");
  }
};

/**
 * POST /:id/done-updating — the team finished the open sections. Required questions in them must be
 * answered. The sections lock again for this inspection; the person who opened them is told.
 */
const doneUpdating = async (req, res) => {
  try {
    const { task, rights, open } = await loadTask(req, req.params.id);
    if (!rights.update) throw Object.assign(new Error("These sections aren't open for update any more."), { status: 409, extra: { closed: true } });
    const version = await versionFor(task);
    const license = await CompanyLicense.findByPk(task.license_id, { attributes: ["license_type"] });
    const keys = openings.fieldKeysOf(version.definition, open.section_keys);
    const problems = validateAnswers(version.definition, license?.license_type, task.answers || {}).filter((p) => keys.has(p.key));
    if (problems.length) return fail(res, 400, `${problems.length} answer(s) in the open sections need attention first.`, { problems });
    const labels = [...new Set(open.openings.flatMap((o) => o.section_labels))];
    const changed = new Set(open.items.flatMap((i) => Object.keys(i.changed_answers || {}))).size;
    await sequelize.transaction(async (transaction) => {
      await SectionOpeningItem.update(
        { status: "done", done_at: new Date(), done_by: req.user.user_id },
        { where: { item_id: open.items.map((i) => i.item_id), status: "waiting" }, transaction },
      );
      await InspectionEvent.create({ inspection_id: task.inspection_id, type: "update_done", user_id: req.user.user_id, details: { sections: labels, changed } }, { transaction });
    });
    for (const item of open.items) {
      notify.sectionsUpdated(task.inspection_id, req.user.user_id, item.opening);
      // Everyone done: the opening closes by itself
      const waiting = await SectionOpeningItem.count({ where: { opening_id: item.opening_id, status: "waiting" } });
      if (!waiting) await openings.closeOpenings([item.opening], { reason: "all_done" });
    }
    return res.status(200).json({ success: true, message: "Done. The sections are locked again." });
  } catch (error) {
    return sendError(res, error, "Failed to finish updating.");
  }
};

const LOCATION_KEYS = ["lat", "lng", "accuracy", "altitude", "captured_at", "error"];
const DEVICE_KEYS = ["user_agent", "platform", "language", "screen", "timezone", "device_id", "touch", "mobile"];
const pick = (o, keys) => (o && typeof o === "object" ? Object.fromEntries(keys.filter((k) => o[k] != null).map((k) => [k, typeof o[k] === "string" ? o[k].slice(0, 500) : o[k]])) : null);

/** Check the answers, score them, lock the task. Late if after the due time. */
const submitInspection = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const { task, rights, round } = await loadTask(req, req.params.id);
    await task.reload({ transaction, lock: transaction.LOCK.UPDATE });
    if (task.status === "submitted") throw Object.assign(new Error("This inspection has already been submitted."), { status: 409 });
    assertRoundOpen(round);
    if (!rights.fill) throw Object.assign(new Error("Only members of the assigned team can submit this inspection."), { status: 403 });
    // Submitted from a phone or tablet only: a computer has no GPS, its location is a guess from the internet connection
    if (phoneRequiredToSubmit() && isComputer(req))
      throw Object.assign(new Error("Inspections can only be submitted from a phone. Your answers are saved: open this inspection on your phone to submit it."), { status: 403, extra: { code: "PHONE_REQUIRED" } });
    // Where it was submitted is required: the phone's GPS point
    const lat = Number(req.body.location?.lat);
    const lng = Number(req.body.location?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
      throw Object.assign(new Error("Your location is needed to submit. Turn on location for this site and try again."), { status: 400, extra: { location_required: true } });
    const version = await saveAnswersInternal(req, task, transaction);
    const license = await CompanyLicense.scope("withBoundary").findByPk(task.license_id, { attributes: ["license_type", "boundary"], transaction });
    const problems = validateAnswers(version.definition, license?.license_type, task.answers);
    if (problems.length) {
      await transaction.commit(); // keep the saved answers
      return fail(res, 400, `${problems.length} answer(s) need attention before submitting.`, { problems, last_saved_at: task.last_saved_at });
    }
    const now = new Date();
    const late = now > new Date(task.due_at);
    // Where it was submitted, with the place name (woreda, zone, region) from the boundaries
    const location = pick(req.body.location, LOCATION_KEYS);
    if (location?.lat != null && location?.lng != null) location.place = await placeOf(Number(location.lat), Number(location.lng)).catch(() => null);
    // Was the inspector at the license area? Recorded for supervisors; it never blocks the submission.
    if (location?.lat != null && location?.lng != null && license?.boundary) location.site = positionInArea(Number(location.lat), Number(location.lng), license.boundary);
    await task.update(
      {
        status: "submitted",
        submitted_at: now,
        submitted_by: req.user.user_id,
        is_late: late,
        score: scoreOf(version.definition, license?.license_type, task.answers),
        submit_location: location,
        submit_device: pick(req.body.device, DEVICE_KEYS),
        submit_ip: (req.headers["x-forwarded-for"]?.split(",")[0] || req.socket?.remoteAddress || "").trim().slice(0, 64) || null,
      },
      { transaction },
    );
    await InspectionEvent.create(
      { inspection_id: task.inspection_id, type: "submitted", user_id: req.user.user_id, details: { late, location_shared: !!req.body.location?.lat } },
      { transaction },
    );
    await transaction.commit();
    removeUnusedFiles(task).catch((e) => console.error("removeUnusedFiles", e.message)); // files taken out of answers
    notify.inspectionSubmitted(task.inspection_id, req.user.user_id);
    return res.status(200).json({ success: true, message: late ? "Submitted (late)." : "Submitted.", data: { status: "submitted", is_late: late, score: task.score } });
  } catch (error) {
    await transaction.rollback();
    return sendError(res, error, "Failed to submit the inspection.");
  }
};

/** Unlock a submitted inspection so the team can correct it (inspections:review). */
const returnInspection = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const { task, round } = await loadTask(req, req.params.id);
    await task.reload({ transaction, lock: transaction.LOCK.UPDATE });
    if (task.status !== "submitted") throw Object.assign(new Error("Only submitted inspections can be returned."), { status: 409 });
    if (round?.status === "closed") throw Object.assign(new Error(`${round.name} is closed. Open the sections to correct for update instead, or reopen the round.`), { status: 409 });
    const reason = String(req.body.reason || "").trim();
    if (reason.length < 3) throw Object.assign(new Error("Write what the team needs to correct."), { status: 400 });
    await task.update(
      { status: "in_progress", return_count: task.return_count + 1, last_saved_at: new Date(), last_saved_by: req.user.user_id },
      { transaction },
    );
    await InspectionEvent.create(
      { inspection_id: task.inspection_id, type: "returned", user_id: req.user.user_id, details: { reason: reason.slice(0, 2000), was_late: task.is_late, score: task.score } },
      { transaction },
    );
    await transaction.commit();
    notify.inspectionReturned(task.inspection_id, req.user.user_id, reason);
    return res.status(200).json({ success: true, message: "Returned to the team for correction." });
  } catch (error) {
    await transaction.rollback();
    return sendError(res, error, "Failed to return the inspection.");
  }
};

/** Give an open task to another team, and/or change its due time (inspections:assign). */
const updateAssignment = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const { task, round } = await loadTask(req, req.params.id);
    await task.reload({ transaction, lock: transaction.LOCK.UPDATE });
    assertRoundOpen(round);
    if (task.status === "submitted") throw Object.assign(new Error("A submitted inspection can't be reassigned."), { status: 409 });
    const changes = {};
    if (req.body.team_id !== undefined && req.body.team_id !== task.team_id) {
      if (req.body.team_id) {
        const team = await Team.findByPk(req.body.team_id, { transaction });
        if (!team || !team.is_active || team.sector_node_id !== task.sector_node_id) throw Object.assign(new Error("Choose an active team."), { status: 400 });
        if (round && team.round_id !== round.round_id) throw Object.assign(new Error(`Choose a team of ${round.name}.`), { status: 400 });
      }
      await InspectionEvent.create(
        { inspection_id: task.inspection_id, type: "reassigned", user_id: req.user.user_id, details: { from: task.team_id, to: req.body.team_id || null } },
        { transaction },
      );
      changes.team_id = req.body.team_id || null;
    }
    if (req.body.due_at) {
      const due = new Date(req.body.due_at);
      if (Number.isNaN(due.getTime())) throw Object.assign(new Error("Invalid due date."), { status: 400 });
      if (due.getTime() !== new Date(task.due_at).getTime()) {
        await InspectionEvent.create(
          { inspection_id: task.inspection_id, type: "due_changed", user_id: req.user.user_id, details: { from: task.due_at, to: due } },
          { transaction },
        );
        changes.due_at = due;
        // A new due date: the team can be reminded again
        changes.due_soon_notified_at = null;
        changes.overdue_notified_at = null;
      }
    }
    const fromTeamId = task.team_id;
    if (Object.keys(changes).length) await task.update(changes, { transaction });
    await transaction.commit();
    if ("team_id" in changes) notify.inspectionReassigned(task.inspection_id, req.user.user_id, { fromTeamId, toTeamId: changes.team_id });
    else if ("due_at" in changes) notify.inspectionReassigned(task.inspection_id, req.user.user_id, { dueChanged: true });
    return res.status(200).json({ success: true, message: Object.keys(changes).length ? "Saved." : "Nothing changed." });
  } catch (error) {
    await transaction.rollback();
    return sendError(res, error, "Failed to update the inspection.");
  }
};

module.exports = {
  exportInspections,
  saveOfficeAnswers,
  saveUpdateAnswers,
  doneUpdating,
  getInspections,
  getTeamProgress,
  getMyTasks,
  getLicenseHistory,
  getInspectionById,
  saveAnswers,
  submitInspection,
  returnInspection,
  updateAssignment,
};
