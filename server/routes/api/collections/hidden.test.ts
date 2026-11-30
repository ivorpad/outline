import { Collection } from "@server/models";
import {
  buildAdmin,
  buildCollection,
  buildPersonalCollection,
  buildUser,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

const server = getTestServer();

describe("#collections.update hidden", () => {
  it("should allow an admin to hide and unhide a collection", async () => {
    const admin = await buildAdmin();
    const collection = await buildCollection({ teamId: admin.teamId });

    const hideRes = await server.post("/api/collections.update", admin, {
      body: { id: collection.id, hidden: true },
    });
    const hideBody = await hideRes.json();
    expect(hideRes.status).toEqual(200);
    expect(hideBody.data.hidden).toEqual(true);
    expect(hideBody.policies[0].abilities.unhide).toEqual(true);

    const hidden = await Collection.findByPk(collection.id, {
      rejectOnEmpty: true,
    });
    expect(hidden.hidden).toEqual(true);

    const unhideRes = await server.post("/api/collections.update", admin, {
      body: { id: collection.id, hidden: false, name: "Renamed" },
    });
    const unhideBody = await unhideRes.json();
    expect(unhideRes.status).toEqual(200);
    expect(unhideBody.data.hidden).toEqual(false);
    expect(unhideBody.data.name).toEqual("Renamed");

    const unhidden = await Collection.findByPk(collection.id, {
      rejectOnEmpty: true,
    });
    expect(unhidden.hidden).toEqual(false);
    expect(unhidden.name).toEqual("Renamed");
  });

  it("should not allow a collection manager who is not an admin to hide", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });

    const renameRes = await server.post("/api/collections.update", user, {
      body: { id: collection.id, name: "Renamed" },
    });
    expect(renameRes.status).toEqual(200);

    const res = await server.post("/api/collections.update", user, {
      body: { id: collection.id, hidden: true },
    });
    expect(res.status).toEqual(403);

    const reloaded = await Collection.findByPk(collection.id, {
      rejectOnEmpty: true,
    });
    expect(reloaded.hidden).toEqual(false);
  });

  it("should not allow an admin to hide their own personal collection", async () => {
    const admin = await buildAdmin();
    const collection = await buildPersonalCollection(admin);
    expect(collection.isPersonal).toEqual(true);

    const res = await server.post("/api/collections.update", admin, {
      body: { id: collection.id, hidden: true },
    });
    expect(res.status).toEqual(403);

    const reloaded = await Collection.findByPk(collection.id, {
      rejectOnEmpty: true,
    });
    expect(reloaded.hidden).toEqual(false);
  });
});
