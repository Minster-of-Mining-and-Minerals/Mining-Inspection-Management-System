"use strict";
const { Model } = require("sequelize");

/** A ministry checklist (owned by Central Admin) shared with one sector, which may use it or copy it. */
module.exports = (sequelize, DataTypes) => {
  class FormShare extends Model {
    static associate(models) {
      FormShare.belongsTo(models.Form, { foreignKey: "form_id", as: "form" });
      FormShare.belongsTo(models.SectorNode, { foreignKey: "sector_node_id", as: "sector" });
    }
  }

  FormShare.init(
    {
      share_id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      form_id: { type: DataTypes.UUID, allowNull: false },
      sector_node_id: { type: DataTypes.UUID, allowNull: false },
      created_by: { type: DataTypes.UUID, allowNull: true },
    },
    {
      sequelize,
      modelName: "FormShare",
      tableName: "form_shares",
      timestamps: true,
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  );

  return FormShare;
};
