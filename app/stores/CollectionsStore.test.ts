import { CollectionPermission } from "@shared/types";
import { vi } from "vitest";
import stores from "~/stores";
import { client } from "~/utils/ApiClient";

const post = vi.mocked(client.post);

// Fork: nested collections, see FORK.md.
describe("CollectionsStore nested collections", () => {
  beforeEach(() => {
    stores.collections.clear();
    stores.memberships.clear();
    post.mockReset();
  });

  it("should show children under their parent, sorted by index", () => {
    stores.collections.add({ id: "parent", name: "Parent", index: "a" });
    stores.collections.add({
      id: "second",
      name: "Second",
      index: "c",
      parentCollectionId: "parent",
    });
    stores.collections.add({
      id: "first",
      name: "First",
      index: "b",
      parentCollectionId: "parent",
    });
    stores.collections.add({ id: "other", name: "Other", index: "d" });

    expect(stores.collections.rootCollections.map((c) => c.id)).toEqual([
      "parent",
      "other",
    ]);
    expect(
      stores.collections.childCollections("parent").map((c) => c.id)
    ).toEqual(["first", "second"]);
    expect(stores.collections.childCollections("other")).toEqual([]);
  });

  it("should show a collection at the top level when its parent is missing or archived", () => {
    stores.collections.add({
      id: "archived",
      name: "Archived",
      index: "a",
      archivedAt: "2026-11-30T00:00:00.000Z",
    });
    stores.collections.add({
      id: "under-archived",
      name: "Under archived",
      index: "b",
      parentCollectionId: "archived",
    });
    stores.collections.add({
      id: "under-unknown",
      name: "Under unknown",
      index: "c",
      parentCollectionId: "not-in-store",
    });

    expect(stores.collections.rootCollections.map((c) => c.id)).toEqual([
      "under-archived",
      "under-unknown",
    ]);
  });

  it("should send the parent with a move and refetch the nested collection", async () => {
    stores.collections.add({ id: "parent", name: "Parent", index: "a" });
    const child = stores.collections.add({
      id: "child",
      name: "Child",
      index: "b",
    });
    post.mockImplementation((path: string) => {
      if (path === "/collections.move") {
        return Promise.resolve({
          success: true,
          data: { index: "b", parentCollectionId: "parent" },
        });
      }
      return Promise.resolve({
        data: { id: "child", name: "Child", index: "b" },
        policies: [],
      });
    });

    await stores.collections.move("child", undefined, "parent");

    expect(post).toHaveBeenCalledWith("/collections.move", {
      id: "child",
      index: undefined,
      parentCollectionId: "parent",
    });
    expect(child.parentCollectionId).toBe("parent");
    expect(post).toHaveBeenCalledWith(
      "/collections.info",
      expect.objectContaining({ id: "child" })
    );
    expect(stores.collections.rootCollections.map((c) => c.id)).toEqual([
      "parent",
    ]);
  });

  it("should not refetch when only the order changed", async () => {
    const collection = stores.collections.add({
      id: "solo",
      name: "Solo",
      index: "a",
    });
    post.mockResolvedValueOnce({
      success: true,
      data: { index: "b", parentCollectionId: null },
    });

    await stores.collections.move("solo", "b");

    expect(post).toHaveBeenCalledTimes(1);
    expect(collection.index).toBe("b");
    expect(collection.parentCollectionId).toBeNull();
  });

  it("should keep an inherited membership when the direct one is removed", async () => {
    stores.memberships.add({
      id: "direct",
      userId: "user",
      collectionId: "nested",
      permission: CollectionPermission.Read,
      sourceId: null,
    });
    stores.memberships.add({
      id: "inherited",
      userId: "user",
      collectionId: "nested",
      permission: CollectionPermission.ReadWrite,
      sourceId: "parent-membership",
    });
    post.mockResolvedValueOnce({ success: true });

    await stores.memberships.delete({ collectionId: "nested", userId: "user" });

    expect(stores.memberships.inCollection("nested").map((m) => m.id)).toEqual([
      "inherited",
    ]);
  });
});
