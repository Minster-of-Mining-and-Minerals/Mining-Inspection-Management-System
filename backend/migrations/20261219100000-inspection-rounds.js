"use strict";

/**
 * Inspection rounds. A sector's work is done in rounds; each round has its own teams (people and the
 * licenses they cover) and its own schedules. Everything that exists now becomes the sector's Round 1.
 *
 * Inspections, answers, files and histories are not touched: an inspection belongs to the round of its
 * schedule (and of its team).
 *
 *   inspection_rounds       one row per round of a sector
 *   teams / inspection_schedules / team_members  + round_id
 *   team name and code      unique per round (was: per sector)
 *   one team per person     per round (was: at all)
 *   schedules               can also cover "the licenses of the round's teams" (target_type = 'teams')
 */
const TARGETS = (list) => `CHECK (target_type IN (${list.map((x) => `'${x}'`).join(", ")}))`;

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });

      await queryInterface.createTable(
        "inspection_rounds",
        {
          round_id: { type: Sequelize.UUID, defaultValue: Sequelize.literal("gen_random_uuid()"), primaryKey: true },
          sector_node_id: { type: Sequelize.UUID, allowNull: false, references: { model: "sector_nodes", key: "sector_node_id" }, onDelete: "RESTRICT" },
          // 1, 2, 3 … within the sector, in the order they were made
          number: { type: Sequelize.INTEGER, allowNull: false },
          name: { type: Sequelize.STRING(120), allowNull: false },
          status: { type: Sequelize.STRING(10), allowNull: false, defaultValue: "open" },
          // Previous rounds only: do inspectors still see their finished inspections?
          show_finished: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
          closed_at: { type: Sequelize.DATE, allowNull: true },
          closed_by: { type: Sequelize.UUID, allowNull: true, references: { model: "users", key: "user_id" }, onDelete: "SET NULL" },
          created_by: { type: Sequelize.UUID, allowNull: true, references: { model: "users", key: "user_id" }, onDelete: "SET NULL" },
          created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn("NOW") },
          updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn("NOW") },
        },
        { transaction },
      );
      await q(`ALTER TABLE inspection_rounds ADD CONSTRAINT inspection_rounds_status_check CHECK (status IN ('open', 'closed'))`);
      await q(`CREATE UNIQUE INDEX inspection_rounds_sector_number_unique ON inspection_rounds (sector_node_id, number)`);
      await q(`CREATE UNIQUE INDEX inspection_rounds_sector_name_unique ON inspection_rounds (sector_node_id, lower(name))`);

      // Round 1 of every sector
      await q(`INSERT INTO inspection_rounds (sector_node_id, number, name)
               SELECT sector_node_id, 1, 'Round 1' FROM sector_nodes
                WHERE parent_id IS NOT NULL
                   OR sector_node_id IN (SELECT sector_node_id FROM teams UNION SELECT sector_node_id FROM inspection_schedules)`);

      // teams, schedules and memberships → their round
      for (const [table, from] of [
        ["teams", "inspection_rounds r WHERE r.sector_node_id = x.sector_node_id AND r.number = 1"],
        ["inspection_schedules", "inspection_rounds r WHERE r.sector_node_id = x.sector_node_id AND r.number = 1"],
        ["team_members", "teams r WHERE r.team_id = x.team_id"],
      ]) {
        await queryInterface.addColumn(table, "round_id", { type: Sequelize.UUID, allowNull: true, references: { model: "inspection_rounds", key: "round_id" }, onDelete: "RESTRICT" }, { transaction });
        await q(`UPDATE ${table} x SET round_id = r.round_id FROM ${from}`);
        await q(`ALTER TABLE ${table} ALTER COLUMN round_id SET NOT NULL`);
        await q(`CREATE INDEX ${table}_round_id ON ${table} (round_id)`);
      }

      await q(`DROP INDEX IF EXISTS teams_sector_name_unique`);
      await q(`DROP INDEX IF EXISTS teams_sector_code_unique`);
      await q(`CREATE UNIQUE INDEX teams_round_name_unique ON teams (round_id, name)`);
      await q(`CREATE UNIQUE INDEX teams_round_code_unique ON teams (round_id, code)`);

      await q(`DROP INDEX IF EXISTS team_members_one_active_team`);
      await q(`CREATE UNIQUE INDEX team_members_one_active_team_per_round ON team_members (round_id, user_id) WHERE left_on IS NULL`);

      await q(`ALTER TABLE inspection_schedules DROP CONSTRAINT IF EXISTS inspection_schedules_target_check`);
      await q(`ALTER TABLE inspection_schedules ADD CONSTRAINT inspection_schedules_target_check ${TARGETS(["assigned", "license_type", "licenses", "teams"])}`);
    });
  },

  /** Only while every sector still has just Round 1 (later rounds could not be kept). */
  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      const [[{ n }]] = await q(`SELECT (SELECT COUNT(*) FROM inspection_rounds WHERE number > 1)::int + (SELECT COUNT(*) FROM inspection_schedules WHERE target_type = 'teams')::int AS n`);
      if (n) throw new Error("There are later rounds (or schedules made for a round's teams); undoing rounds would lose them.");
      await q(`ALTER TABLE inspection_schedules DROP CONSTRAINT IF EXISTS inspection_schedules_target_check`);
      await q(`ALTER TABLE inspection_schedules ADD CONSTRAINT inspection_schedules_target_check ${TARGETS(["assigned", "license_type", "licenses"])}`);
      for (const table of ["team_members", "inspection_schedules", "teams"]) await queryInterface.removeColumn(table, "round_id", { transaction });
      await q(`CREATE UNIQUE INDEX IF NOT EXISTS teams_sector_name_unique ON teams (sector_node_id, name)`);
      await q(`CREATE UNIQUE INDEX IF NOT EXISTS teams_sector_code_unique ON teams (sector_node_id, code)`);
      await q(`CREATE UNIQUE INDEX IF NOT EXISTS team_members_one_active_team ON team_members (user_id) WHERE left_on IS NULL`);
      await queryInterface.dropTable("inspection_rounds", { transaction });
    });
  },
};
