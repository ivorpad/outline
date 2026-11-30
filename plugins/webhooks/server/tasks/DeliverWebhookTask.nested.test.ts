import { http, HttpResponse } from "msw";
import { Op } from "sequelize";
import { CollectionPermission } from "@shared/types";
import { Event, GroupMembership, UserMembership } from "@server/models";
import {
  buildAdmin,
  buildCollection,
  buildGroup,
  buildUser,
  buildWebhookSubscription,
} from "@server/test/factories";
import { server as msw } from "@server/test/msw";
import { getTestServer } from "@server/test/support";
import DeliverWebhookTask from "./DeliverWebhookTask";

const server = getTestServer();

/** Captures the payloads posted to the url of a webhook subscription. */
function capturePayloads(url: string) {
  const payloads: Record<string, unknown>[] = [];
  msw.use(
    http.post(url, async ({ request }) => {
      payloads.push(JSON.parse(await request.text()).payload);
      return new HttpResponse(null, { status: 200 });
    })
  );
  return payloads;
}

/**
 * Builds a nested collection on which a member has a direct membership and
 * then a copy inherited from the parent, with a webhook subscription.
 */
async function buildNestedWithWebhook() {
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
  await server.post("/api/collections.move", admin, {
    body: { id: child.id, parentCollectionId: parent.id },
  });
  const subscription = await buildWebhookSubscription({
    teamId: admin.teamId,
    createdById: admin.id,
    url: "http://example.com/nested",
    events: ["*"],
  });
  return { admin, parent, child, subscription };
}

async function lastEvent(name: string, collectionId: string) {
  const event = await Event.findOne({
    where: { name, collectionId },
    order: [["createdAt", "DESC"]],
    rejectOnEmpty: true,
  });
  return event.toJSON() as never;
}

describe("DeliverWebhookTask with nested collections", () => {
  it("should present the user membership named by the event", async () => {
    const { admin, parent, child, subscription } =
      await buildNestedWithWebhook();
    const member = await buildUser({ teamId: admin.teamId });
    await server.post("/api/collections.add_user", admin, {
      body: {
        id: child.id,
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
    const copy = await UserMembership.findOne({
      where: {
        collectionId: child.id,
        userId: member.id,
        sourceId: { [Op.ne]: null },
      },
      rejectOnEmpty: true,
    });
    const payloads = capturePayloads(subscription.url);

    await new DeliverWebhookTask().perform({
      subscriptionId: subscription.id,
      event: await lastEvent("collections.add_user", child.id),
    });

    expect(payloads[0]).toMatchObject({
      id: copy.id,
      model: { id: copy.id, permission: CollectionPermission.Read },
    });
  });

  it("should present the group membership named by the event", async () => {
    const { admin, parent, child, subscription } =
      await buildNestedWithWebhook();
    const group = await buildGroup({ teamId: admin.teamId });
    await server.post("/api/collections.add_group", admin, {
      body: {
        id: child.id,
        groupId: group.id,
        permission: CollectionPermission.ReadWrite,
      },
    });
    await server.post("/api/collections.add_group", admin, {
      body: {
        id: parent.id,
        groupId: group.id,
        permission: CollectionPermission.Read,
      },
    });
    const copy = await GroupMembership.findOne({
      where: {
        collectionId: child.id,
        groupId: group.id,
        sourceId: { [Op.ne]: null },
      },
      rejectOnEmpty: true,
    });
    const payloads = capturePayloads(subscription.url);

    await new DeliverWebhookTask().perform({
      subscriptionId: subscription.id,
      event: await lastEvent("collections.add_group", child.id),
    });

    expect(payloads[0]).toMatchObject({
      id: group.id,
      model: { id: copy.id, permission: CollectionPermission.Read },
    });
  });
});
