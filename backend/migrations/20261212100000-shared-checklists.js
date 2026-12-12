"use strict";
/**
 * Ministry checklists shared with sectors.
 *
 * The central admin owns "ministry checklists" (forms of the Central Admin sector) and shares them
 * with chosen sectors. A sector uses a shared checklist as it is (assign, schedule; read-only),
 * or makes its own copy to change.
 *
 * Only adds; nothing is deleted:
 *   form_shares                           which sector may use which ministry checklist
 *   forms.copied_from_form_id / _version  where a sector's copy came from
 *   form_assignments.sector_node_id       the sector an assignment belongs to (filled from its checklist),
 *                                         so each sector assigns a shared checklist to its own licenses
 * One existing row changes: the "MoM Mining Field Monitoring Checklist" (MOM-FMC) moves from
 * Ministry of Mines to Central Admin and is shared back with Ministry of Mines. Its versions,
 * assignment, schedules and inspections are not touched (they stay in Ministry of Mines).
 */
const ROOT = "c991de46-1e0c-4027-8152-deadc08abd2d";
const MOM = "2c5ede6b-142b-4db7-847a-77d34a89c0ef";
const OLD_UNIQUE = `CREATE UNIQUE INDEX form_assignments_unique ON form_assignments
  (form_id, target_type, COALESCE(license_type, ''), COALESCE(company_id, '00000000-0000-0000-0000-000000000000'), COALESCE(license_id, '00000000-0000-0000-0000-000000000000'))`;
const NEW_UNIQUE = `CREATE UNIQUE INDEX form_assignments_unique ON form_assignments
  (form_id, sector_node_id, target_type, COALESCE(license_type, ''), COALESCE(company_id, '00000000-0000-0000-0000-000000000000'), COALESCE(license_id, '00000000-0000-0000-0000-000000000000'))`;

module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    const q = (sql, replacements) => queryInterface.sequelize.query(sql, { replacements, transaction });
    try {
      await queryInterface.createTable(
        "form_shares",
        {
          share_id: { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true },
          form_id: { type: Sequelize.UUID, allowNull: false, references: { model: "forms", key: "form_id" }, onDelete: "CASCADE" },
          sector_node_id: { type: Sequelize.UUID, allowNull: false, references: { model: "sector_nodes", key: "sector_node_id" }, onDelete: "CASCADE" },
          created_by: { type: Sequelize.UUID, allowNull: true, references: { model: "users", key: "user_id" }, onDelete: "SET NULL" },
          created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn("NOW") },
          updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn("NOW") },
        },
        { transaction },
      );
      await queryInterface.addIndex("form_shares", ["form_id", "sector_node_id"], { unique: true, name: "form_shares_unique", transaction });
      await queryInterface.addIndex("form_shares", ["sector_node_id"], { transaction });

      await queryInterface.addColumn(
        "forms",
        "copied_from_form_id",
        { type: Sequelize.UUID, allowNull: true, references: { model: "forms", key: "form_id" }, onDelete: "SET NULL" },
        { transaction },
      );
      await queryInterface.addColumn(
        "forms",
        "copied_from_version_id",
        { type: Sequelize.UUID, allowNull: true, references: { model: "form_versions", key: "version_id" }, onDelete: "SET NULL" },
        { transaction },
      );

      // Each assignment belongs to a sector: today that is its checklist's sector
      await queryInterface.addColumn(
        "form_assignments",
        "sector_node_id",
        { type: Sequelize.UUID, allowNull: true, references: { model: "sector_nodes", key: "sector_node_id" }, onDelete: "CASCADE" },
        { transaction },
      );
      await q(`UPDATE form_assignments a SET sector_node_id = f.sector_node_id FROM forms f WHERE f.form_id = a.form_id`);
      await q(`ALTER TABLE form_assignments ALTER COLUMN sector_node_id SET NOT NULL`);
      await q(`DROP INDEX IF EXISTS form_assignments_unique`);
      await q(NEW_UNIQUE);
      await queryInterface.addIndex("form_assignments", ["sector_node_id"], { transaction });

      // The Ministry of Mines checklist becomes the first ministry checklist, shared back with Ministry of Mines
      const [moved] = await q(`UPDATE forms SET sector_node_id = :root, updated_at = NOW() WHERE code = 'MOM-FMC' AND sector_node_id = :mom RETURNING form_id`, { root: ROOT, mom: MOM });
      for (const { form_id } of moved) {
        await q(`INSERT INTO form_shares (share_id, form_id, sector_node_id, created_at, updated_at) VALUES (gen_random_uuid(), :form, :mom, NOW(), NOW())`, { form: form_id, mom: MOM });
      }

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  /**
   * Back to one sector per checklist. MOM-FMC returns to Ministry of Mines. Assignments that other
   * sectors made for shared checklists have no place in the old design and are removed; other
   * ministry checklists created since stay with Central Admin (not visible to sectors).
   */
  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    const q = (sql, replacements) => queryInterface.sequelize.query(sql, { replacements, transaction });
    try {
      await q(`UPDATE forms SET sector_node_id = :mom, updated_at = NOW() WHERE code = 'MOM-FMC' AND sector_node_id = :root`, { root: ROOT, mom: MOM });
      await q(`DELETE FROM form_assignments a USING forms f WHERE f.form_id = a.form_id AND a.sector_node_id <> f.sector_node_id`);
      await q(`DROP INDEX IF EXISTS form_assignments_unique`);
      await queryInterface.removeColumn("form_assignments", "sector_node_id", { transaction });
      await q(OLD_UNIQUE);
      await queryInterface.removeColumn("forms", "copied_from_version_id", { transaction });
      await queryInterface.removeColumn("forms", "copied_from_form_id", { transaction });
      await queryInterface.dropTable("form_shares", { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
