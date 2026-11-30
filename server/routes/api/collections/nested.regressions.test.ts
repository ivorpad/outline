import { Op } from "sequelize";
import { CollectionPermission, UserRole } from "@shared/types";
import AuthenticationExtension from "@server/collaboration/AuthenticationExtension";
import collectionNester from "@server/commands/collectionNester";
import {
  Collection,
  Event,
  GroupMembership,
  UserMembership,
} from "@server/models";
import CollaborationAuthorizationProcessor from "@server/queues/processors/CollaborationAuthorizationProcessor";
import { sequelize } from "@server/storage/database";
import {
  buildAdmin,
  buildCollection,
  buildGroup,
  buildGroupUser,
  buildUser,
  buildViewer,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

const server = getTestServer();

/**
 * Builds an admin, a private parent collection and a private child
 * collection, with the child nested under the parent.
 */
async function buildNested() {
  const admin = await buildAdmin();
  const parent = await buildCollection({
    teamId: admin.teamId,
    userId: admin.id,
    permission: null,
  });
  const child = await buildCollection({
    teamId: admin.teamId,
    userId: admin.id,
    permission: null,
  });
  const res = await server.post("/api/collections.move", admin, {
    body: { id: child.id, parentCollectionId: parent.id },
  });
  expect(res.status).toEqual(200);
  return { admin, parent, child };
}

async function canRead(user: Parameters<typeof server.post>[1], id: string) {
  const res = await server.post("/api/collections.info", user, {
    body: { id },
  });
  return res.status;
}

/** Waits long enough for a concurrent transaction to reach a lock. */
function pause() {
  return new Promise((resolve) => setTimeout(resolve, 300));
}

async function lastEvent(name: string, collection: Collection) {
  const event = await Event.findOne({
    where: { name, collectionId: collection.id },
    order: [["createdAt", "DESC"]],
    rejectOnEmpty: true,
  });
  return event.toJSON() as never;
}

describe("nested collection events", () => {
  afterEach(() => vi.restoreAllMocks());

  it("should close collaboration connections when an inherited copy is downgraded", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: {
        id: parent.id,
        userId: member.id,
        permission: CollectionPermission.ReadWrite,
      },
    });
    await server.post("/api/collections.add_user", admin, {
      body: {
        id: parent.id,
        userId: member.id,
        permission: CollectionPermission.Read,
      },
    });

    const event = await lastEvent("collections.add_user", child);
    expect(event).toMatchObject({
      userId: member.id,
      data: { isNew: false },
      changes: {
        attributes: { permission: CollectionPermission.Read },
        previous: { permission: CollectionPermission.ReadWrite },
      },
    });

    const spy = vi
      .spyOn(AuthenticationExtension, "invalidate")
      .mockResolvedValue();
    await new CollaborationAuthorizationProcessor().perform(event);
    expect(spy).toHaveBeenCalledWith({
      userIds: [member.id],
      collectionId: child.id,
    });
  });

  it("should close collaboration connections when an inherited copy is created", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: { id: parent.id, userId: member.id },
    });

    const event = await lastEvent("collections.add_user", child);
    // Not new, so that no notification is sent for the nested collection.
    expect(event).toMatchObject({ data: { isNew: false } });

    const spy = vi
      .spyOn(AuthenticationExtension, "invalidate")
      .mockResolvedValue();
    await new CollaborationAuthorizationProcessor().perform(event);
    expect(spy).toHaveBeenCalledWith({
      userIds: [member.id],
      collectionId: child.id,
    });
  });
});

describe("nested collection concurrency", () => {
  it("should not copy a group membership removed by a concurrent transaction", async () => {
    const { admin, parent } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    const group = await buildGroup({ teamId: admin.teamId });
    await buildGroupUser({
      groupId: group.id,
      userId: member.id,
      teamId: admin.teamId,
    });
    await server.post("/api/collections.add_group", admin, {
      body: { id: parent.id, groupId: group.id },
    });
    const source = await GroupMembership.findOne({
      where: { collectionId: parent.id, groupId: group.id, sourceId: null },
      rejectOnEmpty: true,
    });
    const other = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
      permission: null,
    });

    // The group is removed from the parent, the removal is not committed yet.
    const removal = await sequelize.transaction();
    const removed = await GroupMembership.findByPk(source.id, {
      transaction: removal,
      rejectOnEmpty: true,
    });
    await removed.destroy({ transaction: removal });

    // Meanwhile another collection is nested under the parent. A soft delete
    // does not block the foreign key of a new copy, so without a lock the
    // copy would be made from the removed membership.
    const nesting = sequelize.transaction(async (transaction) => {
      const [collection, target] = await Promise.all([
        Collection.findByPk(other.id, { transaction, rejectOnEmpty: true }),
        Collection.findByPk(parent.id, { transaction, rejectOnEmpty: true }),
      ]);
      await collectionNester(
        { transaction, auth: { user: admin } },
        collection,
        target
      );
    });
    await pause();
    await removal.commit();
    await nesting;

    expect(
      await GroupMembership.count({
        where: { collectionId: other.id, groupId: group.id },
      })
    ).toEqual(0);
    expect(await canRead(member, other.id)).toEqual(403);
  });

  it("should not deadlock when two members of the parent change at once", async () => {
    const { admin, parent, child } = await buildNested();
    const [first, second] = await Promise.all([
      buildUser({ teamId: admin.teamId }),
      buildUser({ teamId: admin.teamId }),
    ]);
    for (const user of [first, second]) {
      await server.post("/api/collections.add_user", admin, {
        body: {
          id: parent.id,
          userId: user.id,
          permission: CollectionPermission.ReadWrite,
        },
      });
    }

    // The second membership is locked for update, as collections.add_user
    // does, while the first one is changed in another transaction.
    const later = await sequelize.transaction();
    const secondMembership = await UserMembership.findOneForUpdate(
      { collectionId: parent.id, userId: second.id },
      { transaction: later }
    );
    const sooner = sequelize.transaction(async (transaction) => {
      const membership = await UserMembership.findOneForUpdate(
        { collectionId: parent.id, userId: first.id },
        { transaction }
      );
      membership!.permission = CollectionPermission.Read;
      await membership!.save({ transaction });
    });
    await pause();
    secondMembership!.permission = CollectionPermission.Read;
    await secondMembership!.save({ transaction: later });
    await later.commit();
    await sooner;

    const copies = await UserMembership.findAll({
      where: { collectionId: child.id, userId: [first.id, second.id] },
    });
    expect(copies.map((copy) => copy.permission)).toEqual([
      CollectionPermission.Read,
      CollectionPermission.Read,
    ]);
  });
});

describe("nested collection managers", () => {
  /**
   * Builds a private parent managed by a member who is not an admin, and a
   * child nested under it whose only manager is inherited from the parent.
   */
  async function buildInheritedManager() {
    const admin = await buildAdmin();
    const manager = await buildUser({ teamId: admin.teamId });
    const parent = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
      permission: null,
    });
    await server.post("/api/collections.add_user", admin, {
      body: {
        id: parent.id,
        userId: manager.id,
        permission: CollectionPermission.Admin,
      },
    });
    const child = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
      permission: null,
    });
    await server.post("/api/collections.move", admin, {
      body: { id: child.id, parentCollectionId: parent.id },
    });
    // The direct manager of the child can leave, the inherited ones remain.
    const res = await server.post("/api/collections.remove_user", admin, {
      body: { id: child.id, userId: admin.id },
    });
    expect(res.status).toEqual(200);
    return { admin, manager, parent, child };
  }

  async function directManagers(collection: Collection) {
    return UserMembership.findAll({
      where: {
        collectionId: collection.id,
        permission: CollectionPermission.Admin,
        sourceId: null,
      },
    });
  }

  it("should make the actor a manager when moving to the top level leaves none", async () => {
    const { admin, child } = await buildInheritedManager();

    const res = await server.post("/api/collections.move", admin, {
      body: { id: child.id, parentCollectionId: null },
    });
    expect(res.status).toEqual(200);

    const managers = await directManagers(child);
    expect(managers.map((m) => m.userId)).toEqual([admin.id]);
    // The actor added themselves, so no notification is sent for it.
    expect(await lastEvent("collections.add_user", child)).toMatchObject({
      userId: admin.id,
      actorId: admin.id,
      data: { isNew: true },
    });
  });

  it("should make the actor a manager when archiving the parent leaves none", async () => {
    const { manager, parent, child } = await buildInheritedManager();

    const res = await server.post("/api/collections.archive", manager, {
      body: { id: parent.id },
    });
    expect(res.status).toEqual(200);

    const managers = await directManagers(child);
    expect(managers.map((m) => m.userId)).toEqual([manager.id]);
    expect(await canRead(manager, child.id)).toEqual(200);
  });

  it("should keep an inherited manager when there is no actor", async () => {
    const { admin, manager, child } = await buildInheritedManager();
    const collection = await Collection.findByPk(child.id, {
      rejectOnEmpty: true,
    });

    await sequelize.transaction((transaction) =>
      collectionNester({ transaction }, collection, null)
    );

    // Either manager of the parent may be kept, and only one of them is.
    const managers = await directManagers(child);
    expect(managers.length).toEqual(1);
    expect([admin.id, manager.id]).toContain(managers[0].userId);
    expect(
      await UserMembership.count({
        where: { collectionId: child.id, sourceId: { [Op.ne]: null } },
      })
    ).toEqual(0);
  });

  it("should not add a manager when a direct one remains", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: {
        id: parent.id,
        userId: member.id,
        permission: CollectionPermission.Admin,
      },
    });

    await server.post("/api/collections.move", admin, {
      body: { id: child.id, parentCollectionId: null },
    });

    const managers = await directManagers(child);
    expect(managers.map((m) => m.userId)).toEqual([admin.id]);
    expect(
      await UserMembership.count({
        where: { collectionId: child.id, userId: member.id },
      })
    ).toEqual(0);
  });
});

describe("nested collection owners", () => {
  it("should present the direct membership of a new owner", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: {
        id: parent.id,
        userId: member.id,
        permission: CollectionPermission.Read,
      },
    });

    const res = await server.post("/api/collections.add_user", admin, {
      body: { id: child.id, userId: member.id, owner: true },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.memberships[0]).toMatchObject({
      permission: CollectionPermission.Admin,
      sourceId: null,
    });
  });
});

describe("nested collection access regressions", () => {
  it("should drop the members of the previous parent at every depth when nested elsewhere", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: { id: parent.id, userId: member.id },
    });
    const grandchild = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
      permission: null,
    });
    await server.post("/api/collections.move", admin, {
      body: { id: grandchild.id, parentCollectionId: child.id },
    });
    expect(await canRead(member, grandchild.id)).toEqual(200);

    const otherParent = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
      permission: null,
    });
    const res = await server.post("/api/collections.move", admin, {
      body: { id: child.id, parentCollectionId: otherParent.id },
    });
    expect(res.status).toEqual(200);
    expect(await canRead(member, child.id)).toEqual(403);
    expect(await canRead(member, grandchild.id)).toEqual(403);
  });

  it("should not give access back when an archived parent is restored", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: { id: parent.id, userId: member.id },
    });
    await server.post("/api/collections.archive", admin, {
      body: { id: parent.id },
    });

    const res = await server.post("/api/collections.restore", admin, {
      body: { id: parent.id },
    });
    expect(res.status).toEqual(200);
    expect(await canRead(member, child.id)).toEqual(403);
  });

  it("should downgrade inherited copies when a user is demoted", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: {
        id: parent.id,
        userId: member.id,
        permission: CollectionPermission.Admin,
      },
    });

    await member.update({ role: UserRole.Viewer });

    const copies = await UserMembership.findAll({
      where: { collectionId: child.id, userId: member.id },
    });
    expect(copies.map((copy) => copy.permission)).toEqual([
      CollectionPermission.Read,
    ]);
  });

  it("should give no access through the copies of a deleted group", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    const group = await buildGroup({ teamId: admin.teamId });
    await buildGroupUser({
      groupId: group.id,
      userId: member.id,
      teamId: admin.teamId,
    });
    await server.post("/api/collections.add_group", admin, {
      body: { id: parent.id, groupId: group.id },
    });
    expect(await canRead(member, child.id)).toEqual(200);

    const res = await server.post("/api/groups.delete", admin, {
      body: { id: group.id },
    });
    expect(res.status).toEqual(200);
    expect(await canRead(member, child.id)).toEqual(403);
  });

  it("should stop syncing a cycle made directly in the database", async () => {
    const { admin, parent, child } = await buildNested();
    // Cycles are rejected when nesting, this one bypasses the check.
    await Collection.unscoped().update(
      { parentCollectionId: child.id },
      { where: { id: parent.id }, hooks: false }
    );
    const member = await buildUser({ teamId: admin.teamId });

    const res = await server.post("/api/collections.add_user", admin, {
      body: { id: parent.id, userId: member.id },
    });
    expect(res.status).toEqual(200);
    // The walk is bounded by MAX_NESTING_DEPTH, so the copies stop too.
    expect(
      await UserMembership.count({ where: { userId: member.id } })
    ).toBeLessThan(20);
  });
});

describe("nested collection authorization", () => {
  it("should only let admins nest and move to the top level", async () => {
    const admin = await buildAdmin();
    const [viewer, member] = await Promise.all([
      buildViewer({ teamId: admin.teamId }),
      buildUser({ teamId: admin.teamId }),
    ]);
    const parent = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
    });
    const child = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
    });
    const nested = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
    });
    await server.post("/api/collections.move", admin, {
      body: { id: nested.id, parentCollectionId: parent.id },
    });

    for (const actor of [viewer, member]) {
      const nest = await server.post("/api/collections.move", actor, {
        body: { id: child.id, parentCollectionId: parent.id },
      });
      expect(nest.status).toEqual(403);
      const unnest = await server.post("/api/collections.move", actor, {
        body: { id: nested.id, parentCollectionId: null },
      });
      expect(unnest.status).toEqual(403);
    }

    expect((await Collection.findByPk(child.id))?.parentCollectionId).toBe(
      null
    );
    expect((await Collection.findByPk(nested.id))?.parentCollectionId).toBe(
      parent.id
    );
  });

  it("should not nest under an archived or deleted parent", async () => {
    const admin = await buildAdmin();
    const child = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
    });
    const archived = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
      archivedAt: new Date(),
    });
    const deleted = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
    });
    await server.post("/api/collections.delete", admin, {
      body: { id: deleted.id },
    });

    for (const parent of [archived, deleted]) {
      const res = await server.post("/api/collections.move", admin, {
        body: { id: child.id, parentCollectionId: parent.id },
      });
      expect(res.status).not.toEqual(200);
    }
    expect((await Collection.findByPk(child.id))?.parentCollectionId).toBe(
      null
    );
  });
});
