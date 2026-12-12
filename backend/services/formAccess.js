"use strict";
/**
 * Who sees and uses which checklist.
 *
 *   - A sector's own checklists: that sector only (as all sector data).
 *   - Ministry checklists (owned by Central Admin): the central admin creates, edits, publishes and
 *     shares them. A sector they are shared with sees them read-only, assigns and schedules them for
 *     its own licenses, or makes its own copy to change. Sectors never share with each other.
 *
 * Central users see every checklist (or one sector's plus all ministry checklists when the sector
 * switcher is on a sector).
 */
const { Op, literal } = require("sequelize");
const { sequelize, Form, FormShare, SectorNode } = require("../models");
const { ROOT_SECTOR_ID } = require("../utils/sectorConstants");
const { httpError } = require("./sectorScope");

const isMinistryForm = (form) => !!form && form.sector_node_id === ROOT_SECTOR_ID;

/** Sequelize where-fragment: the checklists the request may see. */
const visibleFormWhere = (req) => {
  const { isCentral, sectorId } = req.scope;
  if (!sectorId) return {};
  if (isCentral) return { sector_node_id: { [Op.in]: [sectorId, ROOT_SECTOR_ID] } };
  return {
    [Op.or]: [
      { sector_node_id: sectorId },
      {
        sector_node_id: ROOT_SECTOR_ID,
        form_id: { [Op.in]: literal(`(SELECT s.form_id FROM form_shares s WHERE s.sector_node_id = ${sequelize.escape(sectorId)})`) },
      },
    ],
  };
};

/** A checklist the request may see, or null. */
const findVisibleForm = (id, req, options = {}) =>
  Form.findOne({ ...options, where: { [Op.and]: [{ form_id: id }, visibleFormWhere(req), options.where || {}] } });

/** Whether the request may change the checklist itself (questions, versions, name, status). */
const canChangeForm = (req, form) => req.scope.isCentral || !isMinistryForm(form);

/** Throw 403 when a sector user tries to change a ministry checklist. */
const assertCanChangeForm = (req, form) => {
  if (!canChangeForm(req, form)) {
    throw httpError(403, "This is a ministry checklist, so only the central admin can change it. Make a copy to change it for your sector.");
  }
};

/**
 * The sector a checklist is being used in (assignments, schedules).
 *   own checklist: its sector
 *   ministry checklist: the sector user's own sector, or for a central user the sector chosen in
 *   the sector switcher; it must be shared with that sector.
 */
const sectorUsingForm = async (req, form, transaction) => {
  if (!isMinistryForm(form)) return form.sector_node_id;
  const { isCentral, sectorId } = req.scope;
  if (!sectorId) throw httpError(400, "This is a ministry checklist. Choose a sector in the sector switcher at the top first: it is used separately in each sector.");
  if (isCentral) {
    const shared = await FormShare.count({ where: { form_id: form.form_id, sector_node_id: sectorId }, transaction });
    if (!shared) {
      const sector = await SectorNode.findByPk(sectorId, { attributes: ["name"], transaction });
      throw httpError(400, `Share this checklist with ${sector?.name ?? "this sector"} first.`);
    }
  }
  return sectorId;
};

module.exports = { isMinistryForm, visibleFormWhere, findVisibleForm, canChangeForm, assertCanChangeForm, sectorUsingForm };
