import type { TFunction } from "i18next";
import { sortBy } from "es-toolkit/compat";
import { IndentIcon, MoveIcon } from "outline-icons";
import { toast } from "sonner";
import { errToString } from "@shared/utils/error";
import Collection from "~/models/Collection";
import ConfirmationDialog from "~/components/ConfirmationDialog";
import DynamicCollectionIcon from "~/components/Icons/CollectionIcon";
import type RootStore from "~/stores/RootStore";
import { createAction, createActionWithChildren } from "~/actions";
import { ActiveCollectionSection } from "~/actions/sections";
import { canNestUnder, shownParentId } from "~/utils/nestedCollections";

/**
 * Fork: actions to nest a collection under another one and to move it back
 * to the top level, see FORK.md.
 */

/** The options for moving a collection in the tree. */
export interface CollectionMoveOptions {
  /** The collection to move. */
  collection: Collection;
  /** The parent to show it under, null for the top level. */
  parentCollectionId: string | null;
  /** The new sort index among its siblings, undefined to keep it. */
  index?: string;
  /**
   * Compare with the parent the collection is shown under in the sidebar. A
   * collection whose parent the user cannot see is shown at the top level, and
   * reordering it there should not move it out of that parent.
   */
  fromSidebar?: boolean;
  /** The stores of the app. */
  stores: RootStore;
  /** The translation function. */
  t: TFunction;
}

/**
 * Moves a collection to a position and parent. Nesting a collection, or
 * moving it out of its parent, changes who can access it, so both ask for
 * confirmation first. A move among the same siblings does not.
 *
 * @param options the collection, its new parent and index.
 * @returns a promise that resolves once the move is sent or the dialog opens.
 */
export async function moveCollection({
  collection,
  parentCollectionId,
  index,
  fromSidebar,
  stores,
  t,
}: CollectionMoveOptions): Promise<void> {
  const { collections, dialogs } = stores;
  const isShown = (id: string) =>
    collections.allActive.some((candidate) => candidate.id === id);
  const currentParentId = fromSidebar
    ? shownParentId(collection, isShown)
    : (collection.parentCollectionId ?? null);

  if (parentCollectionId === currentParentId) {
    if (index === undefined) {
      return;
    }
    try {
      await collections.move(collection.id, index);
    } catch (err) {
      toast.error(errToString(err));
    }
    return;
  }

  if (parentCollectionId) {
    const parent = collections.get(parentCollectionId);
    dialogs.openModal({
      title: t("Nest collection?"),
      content: (
        <ConfirmationDialog
          onSubmit={() =>
            collections.move(collection.id, index, parentCollectionId)
          }
          submitText={t("Nest")}
          savingText={`${t("Moving")}…`}
        >
          {t(
            "“{{ collectionName }}” will take its workspace permission and members from “{{ parentName }}”. Its own workspace permission will be replaced.",
            {
              collectionName: collection.displayName,
              parentName: parent?.displayName,
            }
          )}
        </ConfirmationDialog>
      ),
    });
    return;
  }

  const oldParent = collection.parentCollectionId
    ? collections.get(collection.parentCollectionId)
    : undefined;
  dialogs.openModal({
    title: t("Move to top level?"),
    content: (
      <ConfirmationDialog
        onSubmit={() => collections.move(collection.id, index, null)}
        submitText={t("Move")}
        savingText={`${t("Moving")}…`}
      >
        {oldParent
          ? t(
              "“{{ collectionName }}” will keep its workspace permission and lose the members it inherited from “{{ parentName }}”.",
              {
                collectionName: collection.displayName,
                parentName: oldParent.displayName,
              }
            )
          : t(
              "“{{ collectionName }}” will keep its workspace permission and lose the members it inherited from its parent collection.",
              { collectionName: collection.displayName }
            )}
      </ConfirmationDialog>
    ),
  });
}

/**
 * Returns the collections that a collection can be nested under, sorted by
 * name.
 *
 * @param collection the collection to nest.
 * @param stores the stores of the app.
 * @returns the possible parents.
 */
export function nestingCandidates(
  collection: Collection,
  stores: RootStore
): Collection[] {
  const { collections, policies } = stores;
  const get = (id: string) => collections.get(id);

  return sortBy(
    collections.allActive.filter(
      (parent) =>
        !!policies.abilities(parent.id).update &&
        canNestUnder(collection, parent, get)
    ),
    (parent) => parent.displayName.toLocaleLowerCase()
  );
}

export const nestCollection = createActionWithChildren({
  name: ({ t }) => t("Nest under"),
  analyticsName: "Nest collection",
  section: ActiveCollectionSection,
  icon: <IndentIcon />,
  keywords: "nest move parent child sub collection",
  visible: ({ getActiveModel, stores }) => {
    const collection = getActiveModel(Collection);
    if (!collection || !stores.policies.abilities(collection.id).move) {
      return false;
    }
    return nestingCandidates(collection, stores).length > 0;
  },
  children: ({ getActiveModel, stores }) => {
    const collection = getActiveModel(Collection);
    if (!collection) {
      return [];
    }
    return nestingCandidates(collection, stores).map((parent) =>
      createAction({
        id: `nest-${collection.id}-${parent.id}`,
        name: parent.displayName,
        analyticsName: "Nest collection under",
        section: ActiveCollectionSection,
        icon: <DynamicCollectionIcon collection={parent} />,
        perform: ({ t }) =>
          moveCollection({
            collection,
            parentCollectionId: parent.id,
            stores,
            t,
          }),
      })
    );
  },
});

export const moveCollectionToTopLevel = createAction({
  name: ({ t }) => t("Move to top level"),
  analyticsName: "Move collection to top level",
  section: ActiveCollectionSection,
  icon: <MoveIcon />,
  keywords: "unnest parent top level",
  visible: ({ getActiveModel, stores }) => {
    const collection = getActiveModel(Collection);
    return (
      !!collection?.parentCollectionId &&
      !!stores.policies.abilities(collection.id).move
    );
  },
  perform: ({ getActiveModel, stores, t }) => {
    const collection = getActiveModel(Collection);
    if (!collection) {
      return;
    }
    return moveCollection({
      collection,
      parentCollectionId: null,
      stores,
      t,
    });
  },
});
