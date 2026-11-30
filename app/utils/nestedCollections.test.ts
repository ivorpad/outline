import {
  applyParentCollectionId,
  buildCollectionTree,
  canNestUnder,
  isDescendantOf,
  shownParentId,
  type NestableCollection,
} from "./nestedCollections";

function collection(
  id: string,
  parentCollectionId: string | null = null,
  overrides: Partial<NestableCollection> = {}
): NestableCollection {
  return {
    id,
    parentCollectionId,
    isActive: true,
    isPersonal: false,
    ...overrides,
  };
}

function lookup(collections: NestableCollection[]) {
  const byId = new Map(collections.map((c) => [c.id, c]));
  return (id: string) => byId.get(id);
}

describe("buildCollectionTree", () => {
  it("should split roots and children, keeping the given order", () => {
    const a = collection("a");
    const b = collection("b");
    const a1 = collection("a1", "a");
    const a2 = collection("a2", "a");
    const a1x = collection("a1x", "a1");

    const tree = buildCollectionTree([a, a2, b, a1x, a1]);

    expect(tree.roots.map((c) => c.id)).toEqual(["a", "b"]);
    expect(tree.childrenByParentId.get("a")?.map((c) => c.id)).toEqual([
      "a2",
      "a1",
    ]);
    expect(tree.childrenByParentId.get("a1")?.map((c) => c.id)).toEqual([
      "a1x",
    ]);
    expect(tree.childrenByParentId.get("b")).toBeUndefined();
  });

  it("should show a collection whose parent is not in the list as a root", () => {
    const child = collection("child", "hidden-from-user");

    const tree = buildCollectionTree([collection("a"), child]);

    expect(tree.roots.map((c) => c.id)).toEqual(["a", "child"]);
  });

  it("should show collections in a cycle as roots", () => {
    const x = collection("x", "y");
    const y = collection("y", "x");

    const tree = buildCollectionTree([x, y]);

    expect(tree.roots.map((c) => c.id)).toEqual(["x"]);
    expect(tree.childrenByParentId.get("x")?.map((c) => c.id)).toEqual(["y"]);
    expect(tree.childrenByParentId.get("y")).toEqual([]);
  });
});

describe("isDescendantOf", () => {
  const all = [
    collection("a"),
    collection("a1", "a"),
    collection("a1x", "a1"),
    collection("b"),
  ];
  const get = lookup(all);

  it("should find parents and grandparents", () => {
    expect(isDescendantOf("a1", "a", get)).toBe(true);
    expect(isDescendantOf("a1x", "a", get)).toBe(true);
  });

  it("should not match unrelated collections or children", () => {
    expect(isDescendantOf("a", "a1", get)).toBe(false);
    expect(isDescendantOf("b", "a", get)).toBe(false);
    expect(isDescendantOf("a", "a", get)).toBe(false);
  });

  it("should stop on a cycle", () => {
    const cycle = lookup([collection("x", "y"), collection("y", "x")]);
    expect(isDescendantOf("x", "z", cycle)).toBe(false);
  });
});

describe("canNestUnder", () => {
  const a = collection("a");
  const a1 = collection("a1", "a");
  const a1x = collection("a1x", "a1");
  const b = collection("b");
  const personal = collection("p", null, { isPersonal: true });
  const archived = collection("old", null, { isActive: false });
  const get = lookup([a, a1, a1x, b, personal, archived]);

  it("should allow nesting under an unrelated collection", () => {
    expect(canNestUnder(a, b, get)).toBe(true);
    expect(canNestUnder(a1x, b, get)).toBe(true);
    expect(canNestUnder(a1x, a, get)).toBe(true);
  });

  it("should reject itself, its descendants and its current parent", () => {
    expect(canNestUnder(a, a, get)).toBe(false);
    expect(canNestUnder(a, a1, get)).toBe(false);
    expect(canNestUnder(a, a1x, get)).toBe(false);
    expect(canNestUnder(a1, a, get)).toBe(false);
  });

  it("should reject personal and archived collections", () => {
    expect(canNestUnder(a, personal, get)).toBe(false);
    expect(canNestUnder(personal, a, get)).toBe(false);
    expect(canNestUnder(a, archived, get)).toBe(false);
    expect(canNestUnder(archived, a, get)).toBe(false);
  });
});

describe("shownParentId", () => {
  it("should return the parent only when it is shown", () => {
    const isShown = (id: string) => id === "a";
    expect(shownParentId(collection("a1", "a"), isShown)).toBe("a");
    expect(shownParentId(collection("b1", "b"), isShown)).toBeNull();
    expect(shownParentId(collection("c"), isShown)).toBeNull();
  });
});

describe("applyParentCollectionId", () => {
  function model(parentCollectionId: string | null) {
    const target = {
      parentCollectionId,
      updateData: (data: { parentCollectionId: string | null }) => {
        target.parentCollectionId = data.parentCollectionId;
      },
    };
    return target;
  }

  it("should leave the parent alone when the value is undefined", () => {
    const target = model("a");
    expect(applyParentCollectionId(target, undefined)).toBe(false);
    expect(target.parentCollectionId).toBe("a");
  });

  it("should move to the top level on null", () => {
    const target = model("a");
    expect(applyParentCollectionId(target, null)).toBe(true);
    expect(target.parentCollectionId).toBeNull();
  });

  it("should report no change for the same parent", () => {
    const target = model("a");
    expect(applyParentCollectionId(target, "a")).toBe(false);
    expect(applyParentCollectionId(target, "b")).toBe(true);
    expect(target.parentCollectionId).toBe("b");
  });
});
