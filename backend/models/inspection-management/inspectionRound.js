"use strict";
const { Model } = require("sequelize");

/**
 * A round of inspections of a sector: its own teams and schedules.
 * Rules (which round is current, what inspectors see) are in services/roundService.js.
 */
module.exports = (sequelize, DataTypes) => {
  class InspectionRound extends Model {
    static associate(models) {
      InspectionRound.belongsTo(models.SectorNode, { foreignKey: "sector_node_id", as: "sector" });
      InspectionRound.hasMany(models.Team, { foreignKey: "round_id", as: "teams" });
      InspectionRound.hasMany(models.InspectionSchedule, { foreignKey: "round_id", as: "schedules" });
    }

    /** The sector's Round 1, made when it doesn't exist yet (a new sector). */
    static async firstOf(sectorId, transaction) {
      const where = { sector_node_id: sectorId, number: 1 };
      const found = await InspectionRound.findOne({ where, transaction });
      if (found) return found;
      await InspectionRound.bulkCreate([{ ...where, name: "Round 1" }], { ignoreDuplicates: true, transaction });
      return InspectionRound.findOne({ where, transaction });
    }

    /** For teams and schedules saved without a round (seeders, imports): the sector's Round 1. */
    static async fillRound(record, options) {
      if (record.round_id || !record.sector_node_id) return;
      record.round_id = (await InspectionRound.firstOf(record.sector_node_id, options?.transaction))?.round_id ?? null;
    }
  }

  InspectionRound.init(
    {
      round_id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      sector_node_id: { type: DataTypes.UUID, allowNull: false },
      number: { type: DataTypes.INTEGER, allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: "open", validate: { isIn: [["open", "closed"]] } },
      show_finished: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      closed_at: { type: DataTypes.DATE, allowNull: true },
      closed_by: { type: DataTypes.UUID, allowNull: true },
      created_by: { type: DataTypes.UUID, allowNull: true },
    },
    {
      sequelize,
      modelName: "InspectionRound",
      tableName: "inspection_rounds",
      timestamps: true,
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  );

  return InspectionRound;
};
