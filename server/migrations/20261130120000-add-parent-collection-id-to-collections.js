"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn("collections", "parentCollectionId", {
      type: Sequelize.UUID,
      allowNull: true,
      references: {
        model: "collections",
        key: "id",
      },
      onDelete: "SET NULL",
    });
    await queryInterface.addIndex("collections", ["parentCollectionId"], {
      name: "collections_parent_collection_id",
      where: { parentCollectionId: { [Sequelize.Op.ne]: null } },
    });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex(
      "collections",
      "collections_parent_collection_id"
    );
    await queryInterface.removeColumn("collections", "parentCollectionId");
  },
};
