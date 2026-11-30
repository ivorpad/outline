import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type Collection from "~/models/Collection";
import { moveCollection } from "~/actions/definitions/nestedCollections";
import { useDropRef } from "~/components/DragAndDrop";
import type { DragItem } from "~/components/DragAndDrop/DragDropManager";
import { useComputed } from "~/hooks/useComputed";
import useStores from "~/hooks/useStores";
import {
  canNestUnder,
  isDescendantOf,
  shownParentId,
} from "~/utils/nestedCollections";

/**
 * Fork: sidebar hooks for nested collections, see FORK.md.
 */

const EMPTY: Collection[] = [];

/**
 * Returns the child collections shown under a collection in the sidebar.
 * Hidden collections are left out unless the user chose to show them.
 *
 * @param collection the parent collection.
 * @returns the child collections, sorted by index.
 */
export function useChildCollections(collection: Collection): Collection[] {
  const { collections, ui } = useStores();

  return useComputed(() => {
    const children = collections.childCollections(collection.id);
    if (!children.length) {
      return EMPTY;
    }
    if (ui.showHiddenCollections || !children.some((c) => c.hidden)) {
      return children;
    }
    const shown = children.filter((c) => !c.hidden);
    return shown.length ? shown : EMPTY;
  }, [collection, collections, ui]);
}

/**
 * Returns whether the active collection is nested, at any depth, under a
 * collection, so that the collection can expand to show it.
 *
 * @param collection the possible ancestor.
 * @returns true if the active collection is a descendant.
 */
export function useContainsActiveCollection(collection: Collection): boolean {
  const { collections, ui } = useStores();

  return useComputed(() => {
    const activeId = ui.activeCollectionId;
    return (
      !!activeId &&
      isDescendantOf(activeId, collection.id, (id) => collections.get(id))
    );
  }, [collection, collections, ui]);
}

/**
 * Returns functions to check and run the move of a dragged collection to a
 * position under a parent, or at the top level.
 *
 * @returns canMoveTo and move.
 */
export function useCollectionTreeMove() {
  const stores = useStores();
  const { t } = useTranslation();

  const canMoveTo = useCallback(
    (collectionId: string, parentCollectionId: string | null) => {
      const { collections, policies } = stores;
      const dragged = collections.get(collectionId);
      if (!dragged || !policies.abilities(collectionId).move) {
        return false;
      }
      if (!parentCollectionId) {
        return true;
      }
      const parent = collections.get(parentCollectionId);
      if (!parent) {
        return false;
      }
      const isShown = (id: string) =>
        collections.allActive.some((candidate) => candidate.id === id);
      if (shownParentId(dragged, isShown) === parentCollectionId) {
        return true;
      }
      return (
        !!policies.abilities(parentCollectionId).update &&
        canNestUnder(dragged, parent, (id) => collections.get(id))
      );
    },
    [stores]
  );

  const move = useCallback(
    (
      collectionId: string,
      index: string | undefined,
      parentCollectionId: string | null
    ) => {
      const collection = stores.collections.get(collectionId);
      if (!collection) {
        return;
      }
      void moveCollection({
        collection,
        parentCollectionId,
        index,
        fromSidebar: true,
        stores,
        t,
      });
    },
    [stores, t]
  );

  return { canMoveTo, move };
}

/**
 * Allows dropping a collection on the row of another collection to nest it
 * there.
 *
 * @param collection the collection of the row.
 * @param expand expands the row so that the nested collection is visible.
 * @returns the collected props and a ref for the row.
 */
export function useDropToNestCollection(
  collection: Collection,
  expand: () => void
) {
  const { collections } = useStores();
  const { canMoveTo, move } = useCollectionTreeMove();

  return useDropRef<DragItem, { isOverNest: boolean }>({
    accept: "collection",
    canDrop: (item) =>
      item.id !== collection.id &&
      collections.get(item.id)?.parentCollectionId !== collection.id &&
      canMoveTo(item.id, collection.id),
    drop: (item, monitor) => {
      if (monitor.didDrop()) {
        return;
      }
      move(item.id, undefined, collection.id);
      expand();
    },
    collect: (monitor) => ({
      isOverNest: monitor.isOver({ shallow: true }) && monitor.canDrop(),
    }),
  });
}
