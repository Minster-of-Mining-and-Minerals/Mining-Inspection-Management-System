const { Op, literal } = require("sequelize");
const { validate: isUuid } = require("uuid");
const { sequelize, Form, FormVersion, FormAssignment, FormVersionEdit, FormShare, Company, CompanyLicense, Inspection, InspectionSchedule, User, SectorNode } = require("../../models");
const { sectorForCreate, isDataSector, findInScope } = require("../../services/sectorScope");
const { isMinistryForm, visibleFormWhere, findVisibleForm, canChangeForm, assertCanChangeForm, sectorUsingForm } = require("../../services/formAccess");
const { ROOT_SECTOR_ID } = require("../../utils/sectorConstants");
const { diffDefinitions } = require("../../utils/formDiff");
const { countInspectionsForVersion } = require("../../services/formUsageService");
const { validateDefinition, summarizeDefinition, emptyDefinition } = require("../../utils/formDefinition");
const { likeContains, escapeLike } = require("../../utils/search");

const fail = (res, status, message, extra) => res.status(status).json({ success: false, message, ...extra });
const err = (status, message, extra) => Object.assign(new Error(message), { status, extra });

const handleError = (res, error, fallback) => {
  if (error.status) return fail(res, error.status, error.message, error.extra);
  // e.g. a schedule made with the checklist while it was being deleted
  if (error.name === "SequelizeForeignKeyConstraintError") return fail(res, 409, "This checklist is in use, so it can't be deleted. Deactivate it instead.");
  if (error.name === "SequelizeUniqueConstraintError") {
    const c = error.parent?.constraint || "";
    if (c.includes("assignments_unique")) return fail(res, 409, "This checklist already applies to that.");
    if (c.includes("one_draft")) return fail(res, 409, "This checklist already has a draft.");
    if (c.includes("code")) return fail(res, 409, "Another checklist already uses this code.");
    return fail(res, 409, "This already exists.");
  }
  console.error(fallback, error);
  return fail(res, 500, fallback);
};

const VERSION_META = ["version_id", "form_id", "version_number", "status", "change_note", "published_at", "published_by", "created_at", "updated_at"];
const versionMeta = (v) => ({ ...Object.fromEntries(VERSION_META.map((k) => [k, v[k]])), edit_count: v.get ? v.get("edit_count") ?? 0 : 0 });

/** A checklist the request may see (its sector's, or a ministry checklist shared with it); 404 otherwise. */
const findForm = async (id, req, transaction) => {
  if (!isUuid(id)) throw err(400, "Invalid checklist id.");
  const form = await findVisibleForm(id, req, { transaction });
  if (!form) throw err(404, "Checklist not found.");
  return form;
};

const sectorInclude = { model: SectorNode, as: "sector", attributes: ["sector_node_id", "name", "name_am"] };

/** SQL condition limiting assignments (alias a) to the sector being looked at; "" = all sectors. */
const assignmentSectorSql = (req) => (req.scope.sectorId ? ` AND a.sector_node_id = ${sequelize.escape(req.scope.sectorId)}` : "");

/**
 * Sharing and copy details of a checklist for the screen:
 *   is_ministry, can_change, shared_with (central only), copied_from + update_available (a sector's copy).
 */
const sharingOf = async (req, form, transaction) => {
  const out = { is_ministry: isMinistryForm(form), can_change: canChangeForm(req, form), shared_with: [], copied_from: null };
  if (out.is_ministry && req.scope.isCentral) {
    const shares = await FormShare.findAll({ where: { form_id: form.form_id }, include: [{ model: SectorNode, as: "sector", attributes: ["sector_node_id", "name", "name_am"] }], transaction });
    out.shared_with = shares.map((s) => s.sector).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  }
  if (form.copied_from_form_id) {
    const [original, from, latest] = await Promise.all([
      Form.findByPk(form.copied_from_form_id, { attributes: ["form_id", "name", "name_am"], transaction }),
      form.copied_from_version_id ? FormVersion.findByPk(form.copied_from_version_id, { attributes: ["version_number"], transaction }) : null,
      FormVersion.findOne({ where: { form_id: form.copied_from_form_id, status: "published" }, attributes: ["version_number"], transaction }),
    ]);
    // The original can be opened only while it is still shared with this sector
    const visible = original ? !!(await findVisibleForm(original.form_id, req, { transaction, attributes: ["form_id"] })) : false;
    out.copied_from = {
      form_id: original?.form_id ?? null,
      name: original?.name ?? "A ministry checklist (removed)",
      name_am: original?.name_am ?? null,
      version_number: from?.version_number ?? null,
      latest_version_number: latest?.version_number ?? null,
      can_open: visible,
      update_available: !!(visible && latest && from && latest.version_number > from.version_number),
    };
  }
  return out;
};

/**
 * Can this checklist be deleted, and if not, why. Only a checklist nothing depends on: no schedule
 * and no inspection has ever used it (in any sector), and a ministry checklist is shared with no one.
 * Its versions, drafts, edit history and "Applies to" rules go with it.
 */
const deleteCheck = async (req, form, transaction) => {
  const [schedules, inspections, shares] = await Promise.all([
    InspectionSchedule.count({ where: { form_id: form.form_id }, transaction }),
    Inspection.count({ where: { form_id: form.form_id }, transaction }),
    FormShare.count({ where: { form_id: form.form_id }, transaction }),
  ]);
  let reason = null;
  if (!canChangeForm(req, form)) reason = "This is a ministry checklist: only the central admin can delete it.";
  else if (schedules || inspections) {
    const used = [schedules && `${schedules} schedule${schedules === 1 ? "" : "s"}`, inspections && `${inspections} inspection${inspections === 1 ? "" : "s"}`].filter(Boolean).join(" and ");
    reason = `Used by ${used}, so it can't be deleted. Deactivate it instead so no new inspections use it.`;
  } else if (shares) reason = `Shared with ${shares} sector${shares === 1 ? "" : "s"}. Unshare it from every sector first.`;
  return { can_delete: !reason, reason, schedules, inspections, shares };
};

/** Form with its version list (no definitions) plus the current published and draft definitions. Call after findForm. */
const loadForm = async (id, req, transaction) => {
  const form = await Form.findByPk(id, { include: [sectorInclude], transaction });
  if (!form) throw err(404, "Checklist not found.");
  const versions = await FormVersion.findAll({
    where: { form_id: id },
    attributes: { include: [[literal(`(SELECT COUNT(*)::int FROM form_version_edits e WHERE e.version_id = "FormVersion"."version_id")`), "edit_count"]] },
    order: [["version_number", "DESC"]],
    transaction,
  });
  const published = versions.find((v) => v.status === "published") || null;
  const draft = versions.find((v) => v.status === "draft") || null;
  // Assignments of the sector being looked at (a ministry checklist has some in each sector)
  const assignment_count = await FormAssignment.count({ where: { form_id: id, ...(req.scope.sectorId && { sector_node_id: req.scope.sectorId }) }, transaction });
  const pick = (v) => (v ? { ...versionMeta(v), definition: v.definition, summary: summarizeDefinition(v.definition) } : null);
  const inspections = published ? await countInspectionsForVersion(published.version_id, transaction) : 0;
  return {
    ...form.toJSON(),
    ...(await sharingOf(req, form, transaction)),
    delete_check: await deleteCheck(req, form, transaction),
    assignment_count,
    published: published ? { ...pick(published), inspection_count: inspections } : null,
    draft: pick(draft),
    versions: versions.map((v) => ({ ...versionMeta(v), summary: summarizeDefinition(v.definition) })),
  };
};

/* =================== Forms =================== */
const getForms = async (req, res) => {
  try {
    const conds = [visibleFormWhere(req)];
    if (req.query.is_active === "true" || req.query.is_active === "false") conds.push({ is_active: req.query.is_active === "true" });
    if (req.query.search?.trim()) {
      const term = likeContains(req.query.search);
      conds.push({ [Op.or]: [{ name: { [Op.iLike]: term } }, { name_am: { [Op.iLike]: term } }, { code: { [Op.iLike]: term } }] });
    }
    const forms = await Form.findAll({
      where: { [Op.and]: conds },
      include: [sectorInclude],
      attributes: {
        include: [
          [literal(`(SELECT COUNT(*)::int FROM form_assignments a WHERE a.form_id = "Form"."form_id"${assignmentSectorSql(req)})`), "assignment_count"],
          [literal(`(SELECT COUNT(*)::int FROM form_versions v WHERE v.form_id = "Form"."form_id")`), "version_count"],
          [literal(`(SELECT COUNT(*)::int FROM form_shares s WHERE s.form_id = "Form"."form_id")`), "share_count"],
          [literal(`(SELECT o.name FROM forms o WHERE o.form_id = "Form"."copied_from_form_id")`), "copied_from_name"],
        ],
      },
      // Ministry checklists first
      order: [[literal(`"Form"."sector_node_id" = ${sequelize.escape(ROOT_SECTOR_ID)}`), "DESC"], ["name", "ASC"]],
    });
    const ids = forms.map((f) => f.form_id);
    const current = ids.length
      ? await FormVersion.findAll({ where: { form_id: ids, status: ["published", "draft"] } })
      : [];
    const data = forms.map((f) => {
      const mine = current.filter((v) => v.form_id === f.form_id);
      const pub = mine.find((v) => v.status === "published");
      const draft = mine.find((v) => v.status === "draft");
      const plain = f.toJSON();
      return {
        ...plain,
        is_ministry: isMinistryForm(f),
        can_change: canChangeForm(req, f),
        // How many sectors a ministry checklist is shared with: for the central admin only
        share_count: req.scope.isCentral ? plain.share_count : undefined,
        published: pub ? { version_id: pub.version_id, version_number: pub.version_number, published_at: pub.published_at, summary: summarizeDefinition(pub.definition) } : null,
        draft: draft ? { version_id: draft.version_id, version_number: draft.version_number, updated_at: draft.updated_at, summary: summarizeDefinition(draft.definition) } : null,
      };
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return handleError(res, error, "Failed to fetch checklists.");
  }
};

const getFormById = async (req, res) => {
  try {
    const form = await findForm(req.params.id, req);
    return res.status(200).json({ success: true, data: await loadForm(form.form_id, req) });
  } catch (error) {
    return handleError(res, error, "Failed to fetch the checklist.");
  }
};

const getFormVersion = async (req, res) => {
  try {
    if (!isUuid(req.params.versionId)) return fail(res, 400, "Invalid version id.");
    const form = await findForm(req.params.id, req);
    const version = await FormVersion.findOne({ where: { version_id: req.params.versionId, form_id: form.form_id } });
    if (!version) return fail(res, 404, "Version not found.");
    return res.status(200).json({ success: true, data: { ...version.toJSON(), summary: summarizeDefinition(version.definition) } });
  } catch (error) {
    return handleError(res, error, "Failed to fetch version.");
  }
};

/** Another checklist in the sector with the same name or code. */
const nameClash = async ({ name, code }, sectorId, exceptId) => {
  const tidy = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const conds = [];
  if (name && tidy(name)) conds.push({ name: { [Op.iLike]: escapeLike(tidy(name)) } });
  if (code && tidy(code)) conds.push({ code: { [Op.iLike]: escapeLike(tidy(code)) } });
  if (!conds.length) return null;
  const other = await Form.findOne({ where: { [Op.or]: conds, sector_node_id: sectorId, ...(exceptId && { form_id: { [Op.ne]: exceptId } }) } });
  if (!other) return null;
  return tidy(other.name).toLowerCase() === tidy(name).toLowerCase() ? `A checklist called "${other.name}" already exists.` : `Code "${other.code}" is already used by ${other.name}.`;
};

/** New form with an empty draft (version 1). */
const createForm = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    // Central admin: a ministry checklist (shared with sectors afterwards) or one sector's own checklist
    const sector_node_id = req.scope.isCentral && req.body.ministry ? ROOT_SECTOR_ID : await sectorForCreate(req, req.body.sector_node_id, t);
    const clash = await nameClash(req.body, sector_node_id);
    if (clash) throw err(409, clash);
    const form = await Form.create(
      {
        sector_node_id,
        name: req.body.name.trim().replace(/\s+/g, " "),
        name_am: req.body.name_am?.trim() || null,
        code: req.body.code?.trim().toUpperCase() || null,
        description: req.body.description?.trim() || null,
        created_by: req.user.user_id,
      },
      { transaction: t },
    );
    await FormVersion.create(
      { form_id: form.form_id, version_number: 1, status: "draft", definition: emptyDefinition(), created_by: req.user.user_id },
      { transaction: t },
    );
    await t.commit();
    return res.status(201).json({ success: true, message: "Checklist created.", data: await loadForm(form.form_id, req) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to create the checklist.");
  }
};

const updateForm = async (req, res) => {
  try {
    const form = await findForm(req.params.id, req);
    assertCanChangeForm(req, form);
    const clash = await nameClash(req.body, form.sector_node_id, form.form_id);
    if (clash) return fail(res, 409, clash);
    await form.update({
      ...(req.body.name !== undefined && { name: req.body.name.trim().replace(/\s+/g, " ") }),
      ...(req.body.name_am !== undefined && { name_am: req.body.name_am?.trim() || null }),
      ...(req.body.code !== undefined && { code: req.body.code?.trim().toUpperCase() || null }),
      ...(req.body.description !== undefined && { description: req.body.description?.trim() || null }),
      ...(req.body.is_active !== undefined && { is_active: req.body.is_active }),
    });
    return res.status(200).json({ success: true, message: "Checklist updated.", data: await loadForm(form.form_id, req) });
  } catch (error) {
    return handleError(res, error, "Failed to update the checklist.");
  }
};

/** Delete a checklist nothing depends on (see deleteCheck). */
const deleteForm = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const form = await findForm(req.params.id, req, t);
    const check = await deleteCheck(req, form, t);
    if (!check.can_delete) throw err(canChangeForm(req, form) ? 409 : 403, check.reason);
    // Versions, edit history, assignments and shares are removed with it (ON DELETE CASCADE);
    // copies made from it keep their questions and just lose the "copied from" link (SET NULL).
    await form.destroy({ transaction: t });
    await t.commit();
    return res.status(200).json({ success: true, message: `Checklist "${form.name}" deleted.` });
  } catch (error) {
    await t.rollback();
    return handleError(res, error, "Failed to delete the checklist.");
  }
};

/* =================== Draft & publishing =================== */
/** Start editing: a draft copied from the current published version (or empty). */
const createDraft = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const form = await findForm(req.params.id, req, t);
    assertCanChangeForm(req, form);
    const existing = await FormVersion.findOne({ where: { form_id: form.form_id, status: "draft" }, transaction: t });
    if (existing) throw err(409, "This checklist already has a draft. Continue editing it, or discard it first.");
    const published = await FormVersion.findOne({ where: { form_id: form.form_id, status: "published" }, transaction: t });
    const last = (await FormVersion.max("version_number", { where: { form_id: form.form_id }, transaction: t })) || 0;
    await FormVersion.create(
      {
        form_id: form.form_id,
        version_number: last + 1,
        status: "draft",
        definition: published ? published.definition : emptyDefinition(),
        created_by: req.user.user_id,
      },
      { transaction: t },
    );
    await t.commit();
    return res.status(201).json({ success: true, message: `Draft version ${last + 1} started.`, data: await loadForm(form.form_id, req) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to start a draft.");
  }
};

/** Save the draft's questions (checked, but it may still be incomplete). */
const saveDraft = async (req, res) => {
  try {
    const form = await findForm(req.params.id, req);
    assertCanChangeForm(req, form);
    const draft = await FormVersion.findOne({ where: { form_id: form.form_id, status: "draft" } });
    if (!draft) return fail(res, 409, "There is no draft to save. Start a new draft first.");
    const { value, errors } = validateDefinition(req.body.definition);
    if (errors.length) return fail(res, 400, "The checklist has problems that need fixing before it can be saved.", { errors });
    await draft.update({ definition: value, ...(req.body.change_note !== undefined && { change_note: req.body.change_note?.trim() || null }) });
    return res.status(200).json({ success: true, message: "Draft saved.", data: await loadForm(form.form_id, req) });
  } catch (error) {
    return handleError(res, error, "Failed to save the draft.");
  }
};

const discardDraft = async (req, res) => {
  try {
    const form = await findForm(req.params.id, req);
    assertCanChangeForm(req, form);
    const draft = await FormVersion.findOne({ where: { form_id: form.form_id, status: "draft" } });
    if (!draft) return fail(res, 404, "There is no draft.");
    const others = await FormVersion.count({ where: { form_id: form.form_id, status: { [Op.ne]: "draft" } } });
    if (!others) return fail(res, 400, "This is the checklist's only version. Edit it instead, or deactivate the checklist.");
    await draft.destroy();
    return res.status(200).json({ success: true, message: "Draft discarded.", data: await loadForm(form.form_id, req) });
  } catch (error) {
    return handleError(res, error, "Failed to discard the draft.");
  }
};

/** The draft becomes the current version; the previous current version is retired. */
const publishDraft = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const form = await findForm(req.params.id, req, t);
    assertCanChangeForm(req, form);
    const draft = await FormVersion.findOne({ where: { form_id: form.form_id, status: "draft" }, transaction: t });
    if (!draft) throw err(409, "There is no draft to publish.");
    const { value, errors } = validateDefinition(draft.definition, { forPublish: true });
    if (errors.length) throw err(400, "The draft can't be published yet.", { errors });

    await FormVersion.update({ status: "retired" }, { where: { form_id: form.form_id, status: "published" }, transaction: t });
    await draft.update(
      {
        status: "published",
        definition: value,
        published_at: new Date(),
        published_by: req.user.user_id,
        ...(req.body?.change_note !== undefined && { change_note: req.body.change_note?.trim() || null }),
      },
      { transaction: t },
    );
    await t.commit();
    return res.status(200).json({ success: true, message: `Version ${draft.version_number} published.`, data: await loadForm(form.form_id, req) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to publish.");
  }
};

/* =================== Edit the current version directly (admin) =================== */
/**
 * Saves changes straight into the published version, without a new version.
 * Once inspections were submitted with it, only safe changes are allowed
 * (see utils/formDiff.js); others must go into a new draft.
 */
const editLive = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const form = await findForm(req.params.id, req, t);
    assertCanChangeForm(req, form);
    const current = await FormVersion.findOne({ where: { form_id: form.form_id, status: "published" }, transaction: t, lock: t.LOCK.UPDATE });
    if (!current) throw err(409, "This checklist has no published version to edit. Edit its draft instead.");

    const { value, errors } = validateDefinition(req.body.definition, { forPublish: true });
    if (errors.length) throw err(400, "The checklist has problems that need fixing first.", { errors });

    const diff = diffDefinitions(current.definition, value);
    if (!diff.hasChanges) throw err(400, "Nothing was changed.");

    const inspections = await countInspectionsForVersion(current.version_id, t);
    if (inspections > 0 && diff.unsafe.length) {
      throw err(409, `Version ${current.version_number} has ${inspections} submitted inspection${inspections === 1 ? "" : "s"}, so these changes can't be made to it. Save them as a new version instead.`, {
        unsafe: diff.unsafe,
        inspections,
      });
    }

    await FormVersionEdit.create(
      {
        version_id: current.version_id,
        edited_by: req.user.user_id,
        summary: diff.summary.slice(0, 500),
        details: diff,
        note: req.body.note?.trim() || null,
        previous_definition: current.definition,
      },
      { transaction: t },
    );
    await current.update({ definition: value }, { transaction: t });
    await t.commit();
    return res.status(200).json({ success: true, message: `Version ${current.version_number} updated: ${diff.summary}.`, data: await loadForm(form.form_id, req) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to save the changes.");
  }
};

/**
 * What would change compared with the current version: summary, unsafe changes and
 * how many inspections use the current version. Body: { definition } (default: the draft).
 */
const compareWithCurrent = async (req, res) => {
  try {
    const form = await findForm(req.params.id, req);
    const current = await FormVersion.findOne({ where: { form_id: form.form_id, status: "published" } });
    let candidate = req.body?.definition;
    if (!candidate) {
      const draft = await FormVersion.findOne({ where: { form_id: form.form_id, status: "draft" } });
      if (!draft) return fail(res, 400, "Nothing to compare.");
      candidate = draft.definition;
    }
    if (!current) {
      return res.status(200).json({ success: true, data: { first_version: true, diff: diffDefinitions({ sections: [], status_options: candidate.status_options || [] }, candidate), inspections: 0 } });
    }
    const diff = diffDefinitions(current.definition, candidate);
    const inspections = await countInspectionsForVersion(current.version_id);
    return res.status(200).json({ success: true, data: { first_version: false, current_version: current.version_number, diff, inspections } });
  } catch (error) {
    return handleError(res, error, "Failed to compare.");
  }
};

/** Direct edits made to one version, newest first. */
const getVersionEdits = async (req, res) => {
  try {
    if (!isUuid(req.params.versionId)) return fail(res, 400, "Invalid version id.");
    const form = await findForm(req.params.id, req);
    if (!(await FormVersion.count({ where: { version_id: req.params.versionId, form_id: form.form_id } }))) return fail(res, 404, "Version not found.");
    const edits = await FormVersionEdit.findAll({
      where: { version_id: req.params.versionId },
      attributes: ["edit_id", "version_id", "summary", "note", "created_at", "edited_by"],
      include: [{ model: User, as: "editor", attributes: ["user_id", "full_name"] }],
      order: [["created_at", "DESC"]],
    });
    return res.status(200).json({ success: true, data: edits });
  } catch (error) {
    return handleError(res, error, "Failed to fetch the edit history.");
  }
};

/* =================== Assignments =================== */
const describeAssignment = (a) => {
  switch (a.target_type) {
    case "all":
      return "All licenses";
    case "license_type":
      return `All ${a.license_type} licenses`;
    case "company":
      return a.company ? `All licenses of ${a.company.name}` : "A company (removed)";
    case "license":
      return a.license ? `${a.license.license_number}${a.license.company ? ` — ${a.license.company.name}` : ""}` : "A license (removed)";
    default:
      return a.target_type;
  }
};

const ASSIGNMENT_INCLUDE = [
  { model: Company, as: "company", attributes: ["company_id", "name"] },
  { model: CompanyLicense, as: "license", attributes: ["license_id", "license_number"], include: [{ model: Company, as: "company", attributes: ["company_id", "name"] }] },
  { model: SectorNode, as: "sector", attributes: ["sector_node_id", "name"] },
];

/** Assignments of the sector being looked at (all sectors for a central user with none chosen). */
const getAssignments = async (req, res) => {
  try {
    const form = await findForm(req.params.id, req);
    const where = { form_id: form.form_id, ...(req.scope.sectorId && { sector_node_id: req.scope.sectorId }) };
    const rows = await FormAssignment.findAll({ where, include: ASSIGNMENT_INCLUDE, order: [["created_at", "ASC"]] });
    const data = rows.map((a) => ({ ...a.toJSON(), description: describeAssignment(a) }));
    // How many licenses that adds up to
    const licenseCount = (await licensesForForm(form, req.scope.sectorId)).length;
    return res.status(200).json({ success: true, data, meta: { license_count: licenseCount } });
  } catch (error) {
    return handleError(res, error, "Failed to fetch assignments.");
  }
};

const addAssignment = async (req, res) => {
  try {
    const form = await findForm(req.params.id, req);
    // The sector it is for: the checklist's own, or for a ministry checklist the sector using it
    const sectorId = await sectorUsingForm(req, form);
    const { target_type, license_type, company_id, license_id } = req.body;
    // Only companies / licenses of that sector
    const sameSector = { sector_node_id: sectorId };
    if (target_type === "company" && !(await Company.findOne({ where: { company_id, ...sameSector } }))) return fail(res, 400, "Company not found.");
    if (target_type === "license" && !(await CompanyLicense.findOne({ where: { license_id, ...sameSector } }))) return fail(res, 400, "License not found.");
    const a = await FormAssignment.create({
      form_id: form.form_id,
      sector_node_id: sectorId,
      target_type,
      license_type: target_type === "license_type" ? license_type : null,
      company_id: target_type === "company" ? company_id : null,
      license_id: target_type === "license" ? license_id : null,
      created_by: req.user.user_id,
    });
    const full = await FormAssignment.findByPk(a.assignment_id, { include: ASSIGNMENT_INCLUDE });
    return res.status(201).json({ success: true, message: `Assigned: ${describeAssignment(full)}.`, data: { ...full.toJSON(), description: describeAssignment(full) } });
  } catch (error) {
    return handleError(res, error, "Failed to add assignment.");
  }
};

const removeAssignment = async (req, res) => {
  try {
    if (!isUuid(req.params.assignmentId)) return fail(res, 400, "Invalid assignment id.");
    const assignment = await FormAssignment.findByPk(req.params.assignmentId);
    // Only the sector's own assignments (central: any)
    const mine = assignment && (!req.scope.sectorId || assignment.sector_node_id === req.scope.sectorId);
    if (!mine || !(await findVisibleForm(assignment.form_id, req))) return fail(res, 404, "Assignment not found.");
    const removed = await FormAssignment.destroy({ where: { assignment_id: assignment.assignment_id } });
    if (!removed) return fail(res, 404, "Assignment not found.");
    return res.status(200).json({ success: true, message: "Assignment removed." });
  } catch (error) {
    return handleError(res, error, "Failed to remove assignment.");
  }
};

/**
 * License ids a form applies to, through any of its assignments. Each assignment covers its own
 * sector's licenses only; `sectorId` limits it to one sector (null = all).
 */
const licensesForForm = async (form, sectorId = null) => {
  const [rows] = await sequelize.query(
    `SELECT DISTINCT l.license_id
       FROM company_licenses l
       JOIN form_assignments a ON a.form_id = :formId AND l.sector_node_id = a.sector_node_id
            AND (CAST(:sector AS UUID) IS NULL OR a.sector_node_id = CAST(:sector AS UUID)) AND (
            a.target_type = 'all'
         OR (a.target_type = 'license_type' AND a.license_type = l.license_type)
         OR (a.target_type = 'company'      AND a.company_id   = l.company_id)
         OR (a.target_type = 'license'      AND a.license_id   = l.license_id))`,
    { replacements: { formId: form.form_id, sector: sectorId } },
  );
  return rows.map((r) => r.license_id);
};

/** Active forms (with their current version) that apply to one license — used when planning inspections. */
const getFormsForLicense = async (req, res) => {
  try {
    if (!isUuid(req.params.licenseId)) return fail(res, 400, "Invalid license id.");
    const license = await findInScope(CompanyLicense, req.params.licenseId, req);
    if (!license) return fail(res, 404, "License not found.");
    const [rows] = await sequelize.query(
      `SELECT DISTINCT f.form_id, f.code, f.name, f.name_am, v.version_id, v.version_number
         FROM forms f
         JOIN form_assignments a ON a.form_id = f.form_id
         JOIN form_versions v ON v.form_id = f.form_id AND v.status = 'published'
        WHERE f.is_active AND a.sector_node_id = :sector AND (
              a.target_type = 'all'
           OR (a.target_type = 'license_type' AND a.license_type = :type)
           OR (a.target_type = 'company'      AND a.company_id   = :company)
           OR (a.target_type = 'license'      AND a.license_id   = :license))
        ORDER BY f.name`,
      { replacements: { sector: license.sector_node_id, type: license.license_type, company: license.company_id, license: license.license_id } },
    );
    return res.status(200).json({ success: true, data: rows });
  } catch (error) {
    return handleError(res, error, "Failed to fetch checklists for the license.");
  }
};

/* =================== Ministry checklists: sharing and copies =================== */
/**
 * Central admin: the sectors a ministry checklist is shared with. Body { sector_ids: [...] }.
 * A sector can't be taken off while it still uses the checklist (assignments, schedules or
 * unfinished inspections); its submitted inspections always stay.
 */
const updateShares = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    if (!req.scope.isCentral) throw err(403, "Only the central admin shares ministry checklists.");
    const form = await findForm(req.params.id, req, t);
    if (!isMinistryForm(form)) throw err(400, "Only ministry checklists can be shared. This checklist belongs to one sector.");
    const wanted = [...new Set(req.body.sector_ids || [])];
    for (const id of wanted) {
      if (!(await isDataSector(id, t))) throw err(400, "One of the chosen sectors does not exist.");
    }
    const current = await FormShare.findAll({ where: { form_id: form.form_id }, transaction: t });
    const currentIds = current.map((s) => s.sector_node_id);
    const removed = currentIds.filter((id) => !wanted.includes(id));
    const added = wanted.filter((id) => !currentIds.includes(id));

    // A sector still using the checklist keeps it
    const blocked = [];
    for (const sectorId of removed) {
      const where = { form_id: form.form_id, sector_node_id: sectorId };
      const [assignments, schedules, open, sector] = await Promise.all([
        FormAssignment.count({ where, transaction: t }),
        InspectionSchedule.count({ where: { ...where, status: { [Op.ne]: "ended" } }, transaction: t }),
        Inspection.count({ where: { ...where, status: { [Op.ne]: "submitted" } }, transaction: t }),
        SectorNode.findByPk(sectorId, { attributes: ["name"], transaction: t }),
      ]);
      const uses = [
        assignments && `${assignments} assignment${assignments === 1 ? "" : "s"}`,
        schedules && `${schedules} active schedule${schedules === 1 ? "" : "s"}`,
        open && `${open} unfinished inspection${open === 1 ? "" : "s"}`,
      ].filter(Boolean);
      if (uses.length) blocked.push(`${sector?.name ?? "A sector"} still uses it (${uses.join(", ")})`);
    }
    if (blocked.length) throw err(409, `${blocked.join("; ")}. Remove those first, or keep the sector.`);

    if (removed.length) await FormShare.destroy({ where: { form_id: form.form_id, sector_node_id: removed }, transaction: t });
    if (added.length) {
      await FormShare.bulkCreate(
        added.map((sector_node_id) => ({ form_id: form.form_id, sector_node_id, created_by: req.user.user_id })),
        { transaction: t },
      );
    }
    await t.commit();
    const message = added.length || removed.length ? `Shared with ${wanted.length} sector${wanted.length === 1 ? "" : "s"}.` : "Nothing changed.";
    return res.status(200).json({ success: true, message, data: await loadForm(form.form_id, req) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to share the checklist.");
  }
};

/**
 * A sector's own copy of a ministry checklist, from its current version. The copy is the sector's
 * to change (draft, publish, assign, schedule); the ministry checklist itself never changes.
 * Body { name, name_am?, code?, sector_node_id? (central) }.
 */
const copyForm = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const source = await findForm(req.params.id, req, t);
    if (!isMinistryForm(source)) throw err(400, "Only ministry checklists can be copied.");
    const published = await FormVersion.findOne({ where: { form_id: source.form_id, status: "published" }, transaction: t });
    if (!published) throw err(400, "This checklist has no published version to copy yet.");
    // Sector users: their own sector. Central: the chosen sector
    const sector_node_id = await sectorForCreate(req, req.body.sector_node_id, t);
    const name = (req.body.name || `${source.name} (copy)`).trim().replace(/\s+/g, " ");
    const clash = await nameClash({ name, code: req.body.code }, sector_node_id);
    if (clash) throw err(409, clash);
    const form = await Form.create(
      {
        sector_node_id,
        name,
        name_am: req.body.name_am?.trim() || null,
        code: req.body.code?.trim().toUpperCase() || null,
        description: source.description,
        copied_from_form_id: source.form_id,
        copied_from_version_id: published.version_id,
        created_by: req.user.user_id,
      },
      { transaction: t },
    );
    // Ready to use straight away: version 1 is the ministry version's questions
    await FormVersion.create(
      {
        form_id: form.form_id,
        version_number: 1,
        status: "published",
        definition: published.definition,
        change_note: `Copied from "${source.name}" version ${published.version_number}.`,
        published_at: new Date(),
        published_by: req.user.user_id,
        created_by: req.user.user_id,
      },
      { transaction: t },
    );
    await t.commit();
    return res.status(201).json({ success: true, message: "Copy created. It is your sector's own checklist: change it as you need.", data: await loadForm(form.form_id, req) });
  } catch (error) {
    if (!t.finished) await t.rollback();
    return handleError(res, error, "Failed to copy the checklist.");
  }
};

module.exports = {
  deleteForm,
  updateShares,
  copyForm,
  getForms,
  getFormById,
  getFormVersion,
  createForm,
  updateForm,
  createDraft,
  saveDraft,
  discardDraft,
  publishDraft,
  editLive,
  compareWithCurrent,
  getVersionEdits,
  getAssignments,
  addAssignment,
  removeAssignment,
  getFormsForLicense,
};
