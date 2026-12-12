"use strict";
const { Model } = require("sequelize");

/** An inspection checklist. Its questions live in FormVersion.definition. */
module.exports = (sequelize, DataTypes) => {
  class Form extends Model {
    static associate(models) {
      Form.belongsTo(models.SectorNode, { foreignKey: "sector_node_id", as: "sector" });
      Form.hasMany(models.FormVersion, { foreignKey: "form_id", as: "versions" });
      Form.hasMany(models.FormAssignment, { foreignKey: "form_id", as: "assignments" });
      // Ministry checklists: the sectors they are shared with
      Form.hasMany(models.FormShare, { foreignKey: "form_id", as: "shares" });
      // A sector's copy of a ministry checklist
      Form.belongsTo(models.Form, { foreignKey: "copied_from_form_id", as: "copiedFrom" });
    }
  }

  Form.init(
    {
      form_id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      code: { type: DataTypes.STRING(40), allowNull: true },
      name: { type: DataTypes.STRING(200), allowNull: false },
      name_am: { type: DataTypes.STRING(300), allowNull: true },
      description: { type: DataTypes.TEXT, allowNull: true },
      is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
      // Owning sector (data is isolated per sector). Central Admin = a ministry checklist, shared with sectors (FormShare)
      sector_node_id: { type: DataTypes.UUID, allowNull: false },
      // A copy of a ministry checklist: the original and the version it was copied from
      copied_from_form_id: { type: DataTypes.UUID, allowNull: true },
      copied_from_version_id: { type: DataTypes.UUID, allowNull: true },
      created_by: { type: DataTypes.UUID, allowNull: true },
    },
    {
      sequelize,
      modelName: "Form",
      tableName: "forms",
      timestamps: true,
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  );

  return Form;
};
