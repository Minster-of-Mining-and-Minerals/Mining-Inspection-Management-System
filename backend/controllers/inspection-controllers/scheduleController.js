const { QueryTypes } = require("sequelize");
const { validate: isUuid } = require("uuid");
const { sequelize, InspectionSchedule, InspectionRound, ScheduleLicense, Inspection, Form, FormVersion, CompanyLicense, Company } = require("../../models");
const { coveredLicenses, generateForSchedule } = require("../../services/scheduleService");
const { scopeWhere, findInScope } = require("../../services/sectorScope");
const { defaultRound, assertOpen, currentNumbers, describeRound } = require("../../services/roundService");
const { overdueSql } = require("../../utils/roundSql");
const { findVisibleForm, sectorUsingForm } = require("../../services/formAccess");
const { localToday, nextOccurrences, dueAtFor, lastOccurrenceOnOrBefore } = require("../../utils/scheduleDates");

const fail = (res, status, message, extra) => res.status(status).json({ success: false, message, ...extra });

const SCHEDULE_FIELDS = ["form_id", "name", "target_type", "license_type", "frequency", "interval_days", "weekdays", "month_day", "start_date", "end_date", "due_days", "status", "notes"];

/** Tidy the fields that only matter for some frequencies / targets. */
const normalize = (body) => {
  const s = { ...body };
  if (s.frequency !== "every_n_days") s.interval_days = null;
  if (!["daily", "weekly"].includes(s.frequency)) s.weekdays = null;
  if (!["monthly", "quarterly", "yearly"].includes(s.frequency)) s.month_day = null;
  if (s.frequency === "once") s.end_date = null;
  if (s.target_type !== "license_type") s.license_type = null;
  return s;
};

/** Counts of tasks per status for one occurrence, or for every occurrence of the given schedules. */
const taskStats = async (scheduleIds, occurrenceBySchedule) => {
  if (!scheduleIds.length) return new Map();
  const rows = await sequelize.query(
    `SELECT schedule_id, occurrence_date,
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 'submitted')::int AS submitted,
            COUNT(*) FILTER (WHERE status = 'submitted' AND is_late)::int AS late,
            COUNT(*) FILTER (WHERE status = 'in_progress')::int AS in_progress,
            COUNT(*) FILTER (WHERE ${overdueSql("i")})::int AS overdue,
            COUNT(*) FILTER (WHERE team_id IS NULL AND status <> 'submitted')::int AS no_team,
            MIN(due_at) AS due_at
       FROM inspections i WHERE schedule_id IN (:ids)
      GROUP BY schedule_id, occurrence_date
      ORDER BY occurrence_date DESC`,
    { replacements: { ids: scheduleIds }, type: QueryTypes.SELECT },
  );
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.schedule_id)) m.set(r.schedule_id, []);
    m.get(r.schedule_id).push(r);
  }
  return m;
};

const describe = (s, statsRows = []) => {
  const plain = s.get ? s.get({ plain: true }) : s;
  const today = localToday();
  const upcoming = plain.status === "active" ? nextOccurrences(plain, today, 3) : [];
  return {
    ...plain,
    current: statsRows[0] || null, // the latest occurrence with tasks
    occurrence_count: statsRows.length,
    totals: statsRows.reduce(
      (t, r) => ({ total: t.total + r.total, submitted: t.submitted + r.submitted, late: t.late + r.late, overdue: t.overdue + r.overdue }),
      { total: 0, submitted: 0, late: 0, overdue: 0 },
    ),
    next_dates: upcoming.filter((d) => d > (statsRows[0]?.occurrence_date ?? "")),
  };
};

/**
 * The checklist to schedule, if usable: { form, sectorId } or { problem }.
 * The sector's own checklists, or ministry checklists shared with it; sectorId is the sector the
 * schedule belongs to (services/formAccess.js).
 */
const checkForm = async (formId, req, round = null) => {
  if (!isUuid(formId)) return { problem: "Choose a checklist." };
  const form = await findVisibleForm(formId, req);
  if (!form) return { problem: "Checklist not found." };
  if (!form.is_active) return { problem: "This checklist is inactive. Activate it first." };
  const published = await FormVersion.count({ where: { form_id: formId, status: "published" } });
  if (!published) return { problem: "Publish the checklist before scheduling it." };
  try {
    // A ministry checklist is used in the round's sector (no need to choose the sector as well)
    const sectorId = await sectorUsingForm(round ? { ...req, scope: { ...req.scope, sectorId: round.sector_node_id } } : req, form);
    if (round && sectorId !== round.sector_node_id) return { problem: "This checklist belongs to another sector than the round." };
    return { form, sectorId };
  } catch (e) {
    if (e.status) return { problem: e.message };
    throw e;
  }
};

/**
 * The round a new schedule goes into: { round } or { problem }. The one chosen (in the request's sector,
 * open), else the sector's current one. With a round chosen, its sector is the schedule's sector.
 */
const chosenRound = async (req) => {
  const id = req.body.round_id;
  if (!id) return { round: null };
  const round = await findInScope(InspectionRound, id, req);
  if (!round) return { problem: "Round not found." };
  return { round };
};

const roundInclude = { model: InspectionRound, as: "round", attributes: ["round_id", "name", "number", "status", "show_finished"] };

const setLicenses = async (scheduleId, sectorId, licenseIds, transaction) => {
  await ScheduleLicense.destroy({ where: { schedule_id: scheduleId }, transaction });
  const ids = [...new Set(licenseIds || [])];
  if (!ids.length) return;
  // Licenses of the schedule's own sector only
  const found = await CompanyLicense.count({ where: { license_id: ids, sector_node_id: sectorId }, transaction });
  if (found !== ids.length) throw Object.assign(new Error("Some of the chosen licenses no longer exist."), { status: 400 });
  await ScheduleLicense.bulkCreate(ids.map((license_id) => ({ schedule_id: scheduleId, license_id })), { transaction });
};

/* =================== list / one =================== */
const getSchedules = async (req, res) => {
  try {
    const where = { ...scopeWhere(req) };
    if (req.query.form_id && isUuid(req.query.form_id)) where.form_id = req.query.form_id;
    if (req.query.status) where.status = req.query.status;
    if (req.query.round_id && isUuid(req.query.round_id)) where.round_id = req.query.round_id;
    const schedules = await InspectionSchedule.findAll({
      where,
      include: [{ model: Form, as: "form", attributes: ["form_id", "name", "name_am", "code"] }, roundInclude],
      order: [
        ["status", "ASC"],
        ["name", "ASC"],
      ],
    });
    const stats = await taskStats(schedules.map((s) => s.schedule_id));
    const counts = await Promise.all(schedules.map((s) => coveredLicenses(s).then((l) => l.length)));
    return res.status(200).json({
      success: true,
      data: schedules.map((s, i) => ({ ...describe(s, stats.get(s.schedule_id)), license_count: counts[i] })),
    });
  } catch (error) {
    console.error("getSchedules", error);
    return fail(res, 500, "Failed to fetch schedules.");
  }
};

const getScheduleById = async (req, res) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 400, "Invalid schedule id.");
    const s = await findInScope(InspectionSchedule, req.params.id, req, {
      include: [
        { model: Form, as: "form", attributes: ["form_id", "name", "name_am", "code"] },
        roundInclude,
        {
          model: CompanyLicense,
          as: "licenses",
          attributes: ["license_id", "license_number", "license_type", "site_name"],
          through: { attributes: [] },
          include: [{ model: Company, as: "company", attributes: ["company_id", "name"] }],
        },
      ],
    });
    if (!s) return fail(res, 404, "Schedule not found.");
    const stats = await taskStats([s.schedule_id]);
    const covered = await coveredLicenses(s);
    const current = await currentNumbers([s.sector_node_id]);
    return res.status(200).json({
      success: true,
      data: {
        ...describe(s, stats.get(s.schedule_id)),
        round: s.round && { ...s.round.get({ plain: true }), ...describeRound(s.round, current.get(s.sector_node_id)) },
        license_count: covered.length,
        licenses_without_team: covered.filter((l) => !l.team_id).length,
        occurrences: (stats.get(s.schedule_id) || []).slice(0, 60),
      },
    });
  } catch (error) {
    console.error("getScheduleById", error);
    return fail(res, 500, "Failed to fetch the schedule.");
  }
};

/** What a schedule would do: how many licenses, the next dates and when they're due. */
const previewSchedule = async (req, res) => {
  try {
    const s = normalize(req.body);
    const chosen = await chosenRound(req);
    if (chosen.problem) return fail(res, 404, chosen.problem);
    const { sectorId, problem } = await checkForm(s.form_id, req, chosen.round);
    if (problem) return fail(res, 400, problem);
    const round = chosen.round ?? (await defaultRound(sectorId));
    const licenses = await coveredLicenses({ ...s, sector_node_id: sectorId, round_id: round.round_id, schedule_id: null });
    const today = localToday();
    const dates = nextOccurrences(s, lastOccurrenceOnOrBefore(s, today) ?? s.start_date, 5);
    return res.status(200).json({
      success: true,
      data: {
        license_count: licenses.length,
        licenses_without_team: licenses.filter((l) => !l.team_id).length,
        next: dates.map((d) => ({ opens: d, due_at: dueAtFor(s, d) })),
      },
    });
  } catch (error) {
    if (error.status) return fail(res, error.status, error.message);
    console.error("previewSchedule", error);
    return fail(res, 500, "Failed to preview the schedule.");
  }
};

/* =================== create / update / delete =================== */
const createSchedule = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const s = normalize(req.body);
    const chosen = await chosenRound(req);
    const { sectorId, problem } = chosen.problem ? chosen : await checkForm(s.form_id, req, chosen.round);
    if (problem) {
      await transaction.rollback();
      return fail(res, 400, problem);
    }
    const round = chosen.round ?? (await defaultRound(sectorId, transaction));
    assertOpen(round);
    const schedule = await InspectionSchedule.create(
      {
        ...Object.fromEntries(SCHEDULE_FIELDS.map((k) => [k, s[k]])),
        sector_node_id: sectorId,
        round_id: round.round_id,
        status: "active",
        created_by: req.user.user_id,
      },
      { transaction },
    );
    if (s.target_type === "licenses") await setLicenses(schedule.schedule_id, schedule.sector_node_id, s.license_ids, transaction);
    await transaction.commit();
    const created = await generateForSchedule(schedule);
    return res.status(201).json({ success: true, message: created ? `Schedule saved. ${created} task(s) created for today.` : "Schedule saved.", data: { schedule_id: schedule.schedule_id, tasks_created: created } });
  } catch (error) {
    await transaction.rollback();
    if (error.status) return fail(res, error.status, error.message);
    console.error("createSchedule", error);
    return fail(res, 500, "Failed to save the schedule.");
  }
};

/** Changes apply to tasks created from now on; existing tasks keep their dates and team. The round can't change. */
const updateSchedule = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    if (!isUuid(req.params.id)) {
      await transaction.rollback();
      return fail(res, 400, "Invalid schedule id.");
    }
    const schedule = await findInScope(InspectionSchedule, req.params.id, req, { transaction });
    if (!schedule) {
      await transaction.rollback();
      return fail(res, 404, "Schedule not found.");
    }
    // A closed round creates no tasks: its schedules stay as they are
    assertOpen(await InspectionRound.findByPk(schedule.round_id, { transaction }));
    const merged = normalize({ ...schedule.get({ plain: true }), ...req.body });
    if (req.body.form_id && req.body.form_id !== schedule.form_id) {
      const used = await Inspection.count({ where: { schedule_id: schedule.schedule_id }, transaction });
      if (used) {
        await transaction.rollback();
        return fail(res, 409, "This schedule already has tasks, so its checklist can't change. End it and create a new schedule.");
      }
      const { sectorId, problem } = await checkForm(req.body.form_id, req);
      // The schedule stays in its sector
      const formProblem = problem || (sectorId !== schedule.sector_node_id ? "Checklist not found." : null);
      if (formProblem) {
        await transaction.rollback();
        return fail(res, 400, formProblem);
      }
    }
    if (merged.status === "ended" && schedule.status !== "ended") merged.end_date = merged.end_date && merged.end_date < localToday() ? merged.end_date : localToday();
    if (schedule.status === "ended" && merged.status === "active" && merged.end_date && merged.end_date < localToday()) {
      await transaction.rollback();
      return fail(res, 400, "The end date has passed. Change it before restarting the schedule.");
    }
    await schedule.update(Object.fromEntries(SCHEDULE_FIELDS.map((k) => [k, merged[k]])), { transaction });
    if (merged.target_type === "licenses" && req.body.license_ids) await setLicenses(schedule.schedule_id, schedule.sector_node_id, req.body.license_ids, transaction);
    if (merged.target_type !== "licenses") await ScheduleLicense.destroy({ where: { schedule_id: schedule.schedule_id }, transaction });
    await transaction.commit();
    const created = await generateForSchedule(schedule);
    return res.status(200).json({ success: true, message: created ? `Schedule saved. ${created} new task(s) created.` : "Schedule saved.", data: { schedule_id: schedule.schedule_id, tasks_created: created } });
  } catch (error) {
    await transaction.rollback();
    if (error.status) return fail(res, error.status, error.message);
    console.error("updateSchedule", error);
    return fail(res, 500, "Failed to save the schedule.");
  }
};

/** Only while nothing has been filled in; otherwise end the schedule (its history stays). */
const deleteSchedule = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    if (!isUuid(req.params.id)) {
      await transaction.rollback();
      return fail(res, 400, "Invalid schedule id.");
    }
    const schedule = await findInScope(InspectionSchedule, req.params.id, req, { transaction });
    if (!schedule) {
      await transaction.rollback();
      return fail(res, 404, "Schedule not found.");
    }
    const started = await Inspection.count({ where: { schedule_id: schedule.schedule_id, status: ["in_progress", "submitted"] }, transaction });
    if (started) {
      await transaction.rollback();
      return fail(res, 409, `Teams have already worked on ${started} task(s) of this schedule. End the schedule instead; its inspections stay in the history.`);
    }
    await Inspection.destroy({ where: { schedule_id: schedule.schedule_id }, transaction });
    await schedule.destroy({ transaction });
    await transaction.commit();
    return res.status(200).json({ success: true, message: "Schedule deleted." });
  } catch (error) {
    await transaction.rollback();
    console.error("deleteSchedule", error);
    return fail(res, 500, "Failed to delete the schedule.");
  }
};

module.exports = { getSchedules, getScheduleById, previewSchedule, createSchedule, updateSchedule, deleteSchedule };
