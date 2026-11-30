import { CollectionPermission } from "@shared/types";
import { Collection, GroupMembership, UserMembership } from "@server/models";
import {
  buildAdmin,
  buildCollection,
  buildGroup,
  buildGroupUser,
  buildPersonalCollection,
  buildUser,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

const server = getTestServer();

async function reload(collection: Collection) {
  return Collection.findByPk(collection.id, { rejectOnEmpty: true });
}

async function copiesOn(collection: Collection, userId: string) {
  return UserMembership.findAll({
    where: { collectionId: collection.id, userId },
  });
}

async function canRead(user: Parameters<typeof server.post>[1], id: string) {
  const res = await server.post("/api/collections.info", user, {
    body: { id },
  });
  return res.status;
}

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

describe("#collections.move parentCollectionId", () => {
  it("should nest a collection and copy the access of the parent", async () => {
    const admin = await buildAdmin();
    const member = await buildUser({ teamId: admin.teamId });
    const parent = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
      permission: null,
    });
    const child = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
      permission: CollectionPermission.ReadWrite,
    });
    const source = await UserMembership.create({
      collectionId: parent.id,
      userId: member.id,
      permission: CollectionPermission.Read,
      createdById: admin.id,
    });

    const res = await server.post("/api/collections.move", admin, {
      body: { id: child.id, parentCollectionId: parent.id },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.parentCollectionId).toEqual(parent.id);

    const nested = await reload(child);
    expect(nested.parentCollectionId).toEqual(parent.id);
    // The workspace permission follows the parent, here it becomes private.
    expect(nested.permission).toEqual(null);

    const copies = await copiesOn(child, member.id);
    expect(copies.length).toEqual(1);
    expect(copies[0].sourceId).toEqual(source.id);
    expect(copies[0].permission).toEqual(CollectionPermission.Read);

    expect(await canRead(member, child.id)).toEqual(200);
    const ids = await Collection.accessibleIds(member, { skipCache: true });
    expect(ids).toContain(child.id);
  });

  it("should present the parent in collections.info", async () => {
    const { admin, parent, child } = await buildNested();
    const res = await server.post("/api/collections.info", admin, {
      body: { id: child.id },
    });
    const body = await res.json();
    expect(body.data.parentCollectionId).toEqual(parent.id);
  });

  it("should not allow a collection manager who is not an admin to nest", async () => {
    const user = await buildUser();
    const parent = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const child = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });

    const res = await server.post("/api/collections.move", user, {
      body: { id: child.id, parentCollectionId: parent.id },
    });
    expect(res.status).toEqual(403);
    expect((await reload(child)).parentCollectionId).toEqual(null);
  });

  it("should not nest under a collection of another workspace", async () => {
    const admin = await buildAdmin();
    const child = await buildCollection({ teamId: admin.teamId });
    const foreign = await buildCollection();

    const res = await server.post("/api/collections.move", admin, {
      body: { id: child.id, parentCollectionId: foreign.id },
    });
    expect(res.status).toEqual(403);
    expect((await reload(child)).parentCollectionId).toEqual(null);
  });

  it("should reject nesting a collection under itself or inside itself", async () => {
    const { admin, parent, child } = await buildNested();

    const self = await server.post("/api/collections.move", admin, {
      body: { id: parent.id, parentCollectionId: parent.id },
    });
    expect(self.status).toEqual(400);

    const cycle = await server.post("/api/collections.move", admin, {
      body: { id: parent.id, parentCollectionId: child.id },
    });
    expect(cycle.status).toEqual(400);
    expect((await reload(parent)).parentCollectionId).toEqual(null);
  });

  it("should reject nesting a personal collection", async () => {
    const admin = await buildAdmin();
    const parent = await buildCollection({ teamId: admin.teamId });
    const personal = await buildPersonalCollection(admin);

    const res = await server.post("/api/collections.move", admin, {
      body: { id: personal.id, parentCollectionId: parent.id },
    });
    expect(res.status).toEqual(403);
    expect((await reload(personal)).parentCollectionId).toEqual(null);

    const under = await server.post("/api/collections.move", admin, {
      body: { id: parent.id, parentCollectionId: personal.id },
    });
    expect(under.status).toEqual(400);
    expect((await reload(parent)).parentCollectionId).toEqual(null);
  });

  it("should still reorder without changing the parent", async () => {
    const { admin, parent, child } = await buildNested();
    const res = await server.post("/api/collections.move", admin, {
      body: { id: child.id, index: "P" },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(typeof body.data.index).toEqual("string");
    expect(body.data.parentCollectionId).toEqual(parent.id);
    expect((await reload(child)).parentCollectionId).toEqual(parent.id);
  });

  it("should remove inherited access when moved to the top level", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: { id: parent.id, userId: member.id },
    });
    expect(await canRead(member, child.id)).toEqual(200);

    const res = await server.post("/api/collections.move", admin, {
      body: { id: child.id, parentCollectionId: null },
    });
    expect(res.status).toEqual(200);

    const top = await reload(child);
    expect(top.parentCollectionId).toEqual(null);
    expect(top.permission).toEqual(null);
    expect((await copiesOn(child, member.id)).length).toEqual(0);
    expect(await canRead(member, child.id)).toEqual(403);
    // Access to the parent is untouched.
    expect(await canRead(member, parent.id)).toEqual(200);
  });
});

describe("nested collection access", () => {
  it("should follow user memberships added, changed and removed on the parent", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    expect(await canRead(member, child.id)).toEqual(403);

    await server.post("/api/collections.add_user", admin, {
      body: {
        id: parent.id,
        userId: member.id,
        permission: CollectionPermission.Read,
      },
    });
    let copies = await copiesOn(child, member.id);
    expect(copies.length).toEqual(1);
    expect(copies[0].permission).toEqual(CollectionPermission.Read);
    expect(copies[0].sourceId).toBeTruthy();
    expect(await canRead(member, child.id)).toEqual(200);

    await server.post("/api/collections.add_user", admin, {
      body: {
        id: parent.id,
        userId: member.id,
        permission: CollectionPermission.ReadWrite,
      },
    });
    copies = await copiesOn(child, member.id);
    expect(copies.length).toEqual(1);
    expect(copies[0].permission).toEqual(CollectionPermission.ReadWrite);

    const res = await server.post("/api/collections.remove_user", admin, {
      body: { id: parent.id, userId: member.id },
    });
    expect(res.status).toEqual(200);
    expect((await copiesOn(child, member.id)).length).toEqual(0);
    expect(await canRead(member, child.id)).toEqual(403);
    const ids = await Collection.accessibleIds(member, { skipCache: true });
    expect(ids).not.toContain(child.id);
  });

  it("should follow group memberships added and removed on the parent", async () => {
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
    const copies = await GroupMembership.findAll({
      where: { collectionId: child.id, groupId: group.id },
    });
    expect(copies.length).toEqual(1);
    expect(copies[0].sourceId).toBeTruthy();
    expect(await canRead(member, child.id)).toEqual(200);

    const res = await server.post("/api/collections.remove_group", admin, {
      body: { id: parent.id, groupId: group.id },
    });
    expect(res.status).toEqual(200);
    expect(
      await GroupMembership.count({
        where: { collectionId: child.id, groupId: group.id },
      })
    ).toEqual(0);
    expect(await canRead(member, child.id)).toEqual(403);
  });

  it("should reach collections nested two levels down", async () => {
    const { admin, parent, child } = await buildNested();
    const grandchild = await buildCollection({
      teamId: admin.teamId,
      userId: admin.id,
      permission: CollectionPermission.Read,
    });
    await server.post("/api/collections.move", admin, {
      body: { id: grandchild.id, parentCollectionId: child.id },
    });
    expect((await reload(grandchild)).permission).toEqual(null);

    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: { id: parent.id, userId: member.id },
    });
    expect(await canRead(member, grandchild.id)).toEqual(200);

    await server.post("/api/collections.remove_user", admin, {
      body: { id: parent.id, userId: member.id },
    });
    expect((await copiesOn(grandchild, member.id)).length).toEqual(0);
    expect(await canRead(member, grandchild.id)).toEqual(403);
  });

  it("should follow the workspace permission of the parent", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    expect(await canRead(member, child.id)).toEqual(403);

    const open = await server.post("/api/collections.update", admin, {
      body: { id: parent.id, permission: CollectionPermission.Read },
    });
    expect(open.status).toEqual(200);
    expect((await reload(child)).permission).toEqual(CollectionPermission.Read);
    expect(await canRead(member, child.id)).toEqual(200);

    const close = await server.post("/api/collections.update", admin, {
      body: { id: parent.id, permission: null },
    });
    expect(close.status).toEqual(200);
    expect((await reload(child)).permission).toEqual(null);
    expect(await canRead(member, child.id)).toEqual(403);
  });

  it("should not allow changing the workspace permission of a nested collection", async () => {
    const { admin, child } = await buildNested();

    const res = await server.post("/api/collections.update", admin, {
      body: { id: child.id, permission: CollectionPermission.ReadWrite },
    });
    expect(res.status).toEqual(400);
    expect((await reload(child)).permission).toEqual(null);

    // Other fields can still be changed.
    const rename = await server.post("/api/collections.update", admin, {
      body: { id: child.id, name: "Renamed" },
    });
    expect(rename.status).toEqual(200);
  });

  it("should keep direct memberships of the nested collection apart", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: {
        id: parent.id,
        userId: member.id,
        permission: CollectionPermission.Read,
      },
    });

    // A direct membership is added next to the inherited one.
    await server.post("/api/collections.add_user", admin, {
      body: {
        id: child.id,
        userId: member.id,
        permission: CollectionPermission.ReadWrite,
      },
    });
    let rows = await copiesOn(child, member.id);
    expect(rows.length).toEqual(2);
    expect(rows.find((row) => row.sourceId)?.permission).toEqual(
      CollectionPermission.Read
    );
    expect(rows.find((row) => !row.sourceId)?.permission).toEqual(
      CollectionPermission.ReadWrite
    );

    // Removing the user from the nested collection removes the direct
    // membership only, the inherited one is removed on the parent.
    const res = await server.post("/api/collections.remove_user", admin, {
      body: { id: child.id, userId: member.id },
    });
    expect(res.status).toEqual(200);
    rows = await copiesOn(child, member.id);
    expect(rows.length).toEqual(1);
    expect(rows[0].sourceId).toBeTruthy();

    const again = await server.post("/api/collections.remove_user", admin, {
      body: { id: child.id, userId: member.id },
    });
    expect(again.status).toEqual(400);
    expect(await canRead(member, child.id)).toEqual(200);
  });

  it("should move nested collections to the top level when the parent is archived", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: { id: parent.id, userId: member.id },
    });

    const res = await server.post("/api/collections.archive", admin, {
      body: { id: parent.id },
    });
    expect(res.status).toEqual(200);

    const top = await reload(child);
    expect(top.parentCollectionId).toEqual(null);
    expect((await copiesOn(child, member.id)).length).toEqual(0);
    expect(await canRead(member, child.id)).toEqual(403);
  });

  it("should move nested collections to the top level when the parent is deleted", async () => {
    const { admin, parent, child } = await buildNested();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: { id: parent.id, userId: member.id },
    });

    const res = await server.post("/api/collections.delete", admin, {
      body: { id: parent.id },
    });
    expect(res.status).toEqual(200);

    const top = await reload(child);
    expect(top.parentCollectionId).toEqual(null);
    expect((await copiesOn(child, member.id)).length).toEqual(0);
    expect(await canRead(member, child.id)).toEqual(403);
  });
});
