"use strict";

/**
 * Each sector can have its own logo, shown at the top of the menu.
 * Additive only: one empty column; sectors without a logo keep showing the ministry logo.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable("sector_nodes");
    if (!columns.logo_key) {
      await queryInterface.addColumn("sector_nodes", "logo_key", {
        type: Sequelize.STRING(255),
        allowNull: true,
      });
    }
  },

  async down(queryInterface) {
    const columns = await queryInterface.describeTable("sector_nodes");
    if (columns.logo_key) await queryInterface.removeColumn("sector_nodes", "logo_key");
  },
};
