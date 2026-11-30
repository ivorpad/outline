import fractionalIndex from "fractional-index";
import { observer } from "mobx-react";
import type * as React from "react";
import { useState, useEffect, useCallback } from "react";
import styled from "styled-components";
import type Collection from "~/models/Collection";
import { useDragRef, useDropRef } from "~/components/DragAndDrop";
import CollectionIcon from "~/components/Icons/CollectionIcon";
import { useActiveSidebarContext } from "~/hooks/useActiveSidebarContext";
import { useComputed } from "~/hooks/useComputed";
import useStores from "~/hooks/useStores";
import CollectionLink from "./CollectionLink";
import DropCursor from "./DropCursor";
import SidebarDisclosureContext, {
  useSidebarDisclosureState,
} from "./SidebarDisclosureContext";
import Relative from "./Relative";
import { useSidebarContext } from "./SidebarContext";
import { childDepthFor, indentForDepth } from "./SidebarLink";
import NestedCollections from "./NestedCollections";
import {
  useChildCollections,
  useCollectionTreeMove,
  useContainsActiveCollection,
} from "../hooks/useNestedCollections";

type Props = {
  collection: Collection;
  belowCollection: Collection | void;
  /** Fork: indentation depth, set for nested collections. */
  depth?: number;
  /** Fork: the collection this row is shown under, null at the top level. */
  parentCollectionId?: string | null;
};

interface CollectionDragItem {
  id: string;
  title: string;
  icon: React.ReactNode;
}

function DraggableCollectionLink({
  collection,
  belowCollection,
  depth = 0,
  parentCollectionId = null,
}: Props) {
  const activeSidebarContext = useActiveSidebarContext() ?? "collections";
  const sidebarContext = useSidebarContext();
  const { ui } = useStores();
  // Fork: nested collections, see FORK.md.
  const childCollections = useChildCollections(collection);
  const { canMoveTo, move } = useCollectionTreeMove();
  // Computed so that only the collections that become active or inactive
  // re-render when navigating.
  const isActiveCollection = useComputed(
    () => collection.id === ui.activeCollectionId,
    [collection, ui]
  );
  const activeDocumentId = useComputed(
    () => (isActiveCollection ? ui.activeDocumentId : undefined),
    [isActiveCollection, ui]
  );
  // Fork: a collection expands when a collection nested in it is active.
  const containsActiveCollection = useContainsActiveCollection(collection);
  const [expanded, setExpanded] = useState(
    (isActiveCollection || containsActiveCollection) &&
      sidebarContext === activeSidebarContext
  );
  const belowCollectionIndex = belowCollection ? belowCollection.index : null;

  // Context-based recursive expand/collapse for descendant DocumentLinks
  const { event: disclosureEvent, onDisclosureClick } =
    useSidebarDisclosureState();

  // Drop to reorder collection
  const [
    { isCollectionDropping, isDraggingAnyCollection },
    dropToReorderCollection,
  ] = useDropRef<
    CollectionDragItem,
    { isCollectionDropping: boolean; isDraggingAnyCollection: boolean }
  >({
    accept: "collection",
    drop: (item) => {
      move(
        item.id,
        fractionalIndex(collection.index, belowCollectionIndex),
        parentCollectionId
      );
    },
    canDrop: (item) =>
      collection.id !== item.id &&
      (!belowCollection || item.id !== belowCollection.id) &&
      canMoveTo(item.id, parentCollectionId),
    collect: (monitor) => ({
      isCollectionDropping: monitor.isOver(),
      isDraggingAnyCollection: monitor.canDrop(),
    }),
  });

  // Drag to reorder collection
  const [isDragging, dragToReorderCollection] = useDragRef({
    type: "collection",
    item: () => ({
      id: collection.id,
      title: collection.displayName,
      icon: <CollectionIcon collection={collection} />,
    }),
  });

  // If the current collection is active and relevant to the sidebar section we
  // are in then expand it automatically
  useEffect(() => {
    if (
      (isActiveCollection || containsActiveCollection) &&
      sidebarContext === activeSidebarContext
    ) {
      setExpanded(true);
    }
  }, [
    isActiveCollection,
    containsActiveCollection,
    activeDocumentId,
    sidebarContext,
    activeSidebarContext,
  ]);

  const handleDisclosureClick = useCallback(
    (ev?: React.MouseEvent<HTMLElement>) => {
      ev?.preventDefault();
      setExpanded((e) => {
        const willExpand = !e;
        onDisclosureClick(willExpand, !!ev?.altKey);
        return willExpand;
      });
    },
    [onDisclosureClick]
  );

  const displayChildDocuments = expanded && !isDragging;
  const showChildCollections =
    displayChildDocuments && childCollections.length > 0;

  return (
    <SidebarDisclosureContext.Provider value={disclosureEvent}>
      <Draggable
        key={collection.id}
        ref={dragToReorderCollection}
        $isDragging={isDragging}
      >
        <CollectionLink
          collection={collection}
          expanded={displayChildDocuments}
          onDisclosureClick={handleDisclosureClick}
          isDraggingAnyCollection={isDraggingAnyCollection}
          depth={depth}
          nestedCollections={
            showChildCollections ? (
              <NestedCollections
                parent={collection}
                depth={childDepthFor(depth)}
              />
            ) : undefined
          }
        />
      </Draggable>
      <Relative>
        {isDraggingAnyCollection && (
          <DropCursor
            isActiveDrop={isCollectionDropping}
            innerRef={dropToReorderCollection}
            indent={depth ? indentForDepth(depth) : 0}
            // Without documents in between, the cursor below the last child
            // collection shares this band. Pointing right of the child
            // indent picks the child level.
            hitWidth={
              showChildCollections && !collection.hasDocuments
                ? indentForDepth(childDepthFor(depth))
                : undefined
            }
          />
        )}
      </Relative>
    </SidebarDisclosureContext.Provider>
  );
}

const Draggable = styled("div")<{ $isDragging: boolean }>`
  transition: opacity 250ms ease;
  opacity: ${(props) => (props.$isDragging ? 0.1 : 1)};
  pointer-events: ${(props) => (props.$isDragging ? "none" : "inherit")};
`;

export default observer(DraggableCollectionLink);
