import fractionalIndex from "fractional-index";
import { observer } from "mobx-react";
import type Collection from "~/models/Collection";
import { useDropRef } from "~/components/DragAndDrop";
import type { DragItem } from "~/components/DragAndDrop/DragDropManager";
import {
  useChildCollections,
  useCollectionTreeMove,
} from "../hooks/useNestedCollections";
import DraggableCollectionLink from "./DraggableCollectionLink";
import DropCursor from "./DropCursor";
import Relative from "./Relative";
import { indentForDepth } from "./SidebarLink";

type Props = {
  /** The collection whose child collections are shown. */
  parent: Collection;
  /** Indentation depth of the child collections. */
  depth: number;
};

/**
 * Fork: the collections nested under a collection in the sidebar, shown
 * above its documents when it is expanded. See FORK.md.
 */
function NestedCollections({ parent, depth }: Props) {
  const children = useChildCollections(parent);
  const { canMoveTo, move } = useCollectionTreeMove();
  const first = children[0];

  // Drop above the first child to move a collection to the start of the list.
  const [{ isOver, isDraggingAnyCollection }, dropToStart] = useDropRef<
    DragItem,
    { isOver: boolean; isDraggingAnyCollection: boolean }
  >({
    accept: "collection",
    drop: (item) => {
      if (first) {
        move(item.id, fractionalIndex(null, first.index), parent.id);
      }
    },
    canDrop: (item) =>
      !!first && item.id !== first.id && canMoveTo(item.id, parent.id),
    collect: (monitor) => ({
      isOver: monitor.isOver(),
      isDraggingAnyCollection: monitor.canDrop(),
    }),
  });

  if (!children.length) {
    return null;
  }

  return (
    <>
      <Relative>
        {isDraggingAnyCollection && (
          <DropCursor
            isActiveDrop={isOver}
            innerRef={dropToStart}
            position="top"
            indent={indentForDepth(depth)}
          />
        )}
      </Relative>
      {children.map((child, index) => (
        <DraggableCollectionLink
          key={child.id}
          collection={child}
          belowCollection={children[index + 1]}
          depth={depth}
          parentCollectionId={parent.id}
        />
      ))}
    </>
  );
}

export default observer(NestedCollections);
