import { CollectionPermission } from "@shared/types";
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
