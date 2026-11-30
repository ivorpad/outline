/**
 * Nested collections are a fork feature, see FORK.md. This file holds the
 * tree logic that the sidebar, the drag and drop handlers and the menu actions
 * share, kept free of stores so that it can be tested on plain objects.
 */

/** The deepest a collection can be nested, matches the server. */
export const MAX_NESTING_DEPTH = 10;

/** The fields of a collection that the tree logic reads. */
export interface NestableCollection {
  id: string;
  parentCollectionId?: string | null;
  isActive: boolean;
  isPersonal: boolean;
}

/** The collections of the sidebar arranged as a tree. */
export interface CollectionTree<T extends NestableCollection> {
  /** Collections shown at the top level, in the order they were given. */
  roots: T[];
  /** Child collections by the id of their parent, in the order they were given. */
  childrenByParentId: Map<string, T[]>;
}

/**
 * Arranges collections as a tree. A collection whose parent is not in the list
 * (the user cannot see it, or it is archived or deleted) is a root, so that it
 * never disappears from the sidebar. A collection that is only reachable
 * through a cycle is also a root.
 *
 * @param collections the visible collections, already sorted.
 * @returns the roots and the children of each collection.
 */
export function buildCollectionTree<T extends NestableCollection>(
  collections: T[]
): CollectionTree<T> {
  const byId = new Map(collections.map((c) => [c.id, c]));
  const childrenByParentId = new Map<string, T[]>();
  const roots: T[] = [];

  for (const collection of collections) {
    const parentId = collection.parentCollectionId;
    if (!parentId || !byId.has(parentId)) {
      roots.push(collection);
      continue;
    }
    const siblings = childrenByParentId.get(parentId) ?? [];
    siblings.push(collection);
    childrenByParentId.set(parentId, siblings);
  }

  // Data from the server should never contain a cycle, but a stale store
  // could. Collections that cannot be reached from a root are shown as roots.
  const reached = new Set<string>();
  const visit = (collection: T) => {
    if (reached.has(collection.id)) {
      return;
    }
    reached.add(collection.id);
    childrenByParentId.get(collection.id)?.forEach(visit);
  };
  roots.forEach(visit);

  if (reached.size < collections.length) {
    for (const collection of collections) {
      if (reached.has(collection.id)) {
        continue;
      }
      const parentId = collection.parentCollectionId;
      if (parentId) {
        const siblings = childrenByParentId.get(parentId);
        childrenByParentId.set(
          parentId,
          (siblings ?? []).filter((c) => c.id !== collection.id)
        );
      }
      roots.push(collection);
      visit(collection);
    }
  }

  return { roots, childrenByParentId };
}

/**
 * Returns the id of the parent a collection is shown under: its parent when
 * that is visible, otherwise null for the top level.
 *
 * @param collection the collection.
 * @param isVisible whether a collection id is shown in the sidebar.
 * @returns the id of the shown parent, or null.
 */
export function shownParentId(
  collection: Pick<NestableCollection, "parentCollectionId">,
  isVisible: (id: string) => boolean
): string | null {
  const parentId = collection.parentCollectionId;
  return parentId && isVisible(parentId) ? parentId : null;
}

/**
 * Returns whether a collection is nested, at any depth, under another.
 *
 * @param collectionId the id of the possible descendant.
 * @param ancestorId the id of the possible ancestor.
 * @param get looks up a collection by id.
 * @returns true if ancestorId is a parent, grandparent, and so on.
 */
export function isDescendantOf(
  collectionId: string,
  ancestorId: string,
  get: (id: string) => NestableCollection | undefined
): boolean {
  let parentId = get(collectionId)?.parentCollectionId;
  for (let depth = 0; parentId && depth <= MAX_NESTING_DEPTH; depth++) {
    if (parentId === ancestorId) {
      return true;
    }
    parentId = get(parentId)?.parentCollectionId;
  }
  return false;
}

/**
 * Returns whether a collection can be nested under another, as far as the
 * client can tell. The server also checks the depth limit and permissions.
 *
 * @param child the collection to nest.
 * @param parent the collection to nest it under.
 * @param get looks up a collection by id.
 * @returns true if the move is allowed.
 */
export function canNestUnder(
  child: NestableCollection,
  parent: NestableCollection,
  get: (id: string) => NestableCollection | undefined
): boolean {
  if (child.id === parent.id || child.parentCollectionId === parent.id) {
    return false;
  }
  if (child.isPersonal || parent.isPersonal) {
    return false;
  }
  if (!child.isActive || !parent.isActive) {
    return false;
  }
  return !isDescendantOf(parent.id, child.id, get);
}

/**
 * Applies a parent received from the server to a collection in the store.
 * `undefined` means that the parent did not change, null means the top level.
 *
 * @param collection the collection in the store.
 * @param parentCollectionId the parent from the response or event.
 * @returns true if the parent of the collection changed.
 */
export function applyParentCollectionId(
  collection: {
    parentCollectionId: string | null;
    updateData: (data: { parentCollectionId: string | null }) => void;
  },
  parentCollectionId: string | null | undefined
): boolean {
  if (
    parentCollectionId === undefined ||
    parentCollectionId === collection.parentCollectionId
  ) {
    return false;
  }
  collection.updateData({ parentCollectionId });
  return true;
}
