"use strict";

const index = "collections_parent_collection_id";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Each step can be run again, so that a migration that failed while
    // building the index can be retried.
    const columns = await queryInterface.describeTable("collections");
    if (!columns.parentCollectionId) {
      await queryInterface.addColumn("collections", "parentCollectionId", {
        type: Sequelize.UUID,
        allowNull: true,
        references: {
          model: "collections",
          key: "id",
        },
        onDelete: "SET NULL",
      });
    }

    // A concurrent build that failed leaves an invalid index behind.
    await queryInterface.sequelize.query(
      `DROP INDEX CONCURRENTLY IF EXISTS "${index}"`
    );
    await queryInterface.addIndex("collections", ["parentCollectionId"], {
      name: index,
      concurrently: true,
      where: { parentCollectionId: { [Sequelize.Op.ne]: null } },
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      `DROP INDEX CONCURRENTLY IF EXISTS "${index}"`
    );
    await queryInterface.removeColumn("collections", "parentCollectionId");
  },
};
