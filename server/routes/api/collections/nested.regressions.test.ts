import { CollectionPermission } from "@shared/types";
import AuthenticationExtension from "@server/collaboration/AuthenticationExtension";
import { type Collection, Event } from "@server/models";
import CollaborationAuthorizationProcessor from "@server/queues/processors/CollaborationAuthorizationProcessor";
import { buildAdmin, buildCollection, buildUser } from "@server/test/factories";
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
