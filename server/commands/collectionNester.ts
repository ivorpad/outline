import type { Transaction } from "sequelize";
import { ValidationError } from "@server/errors";
import Collection from "@server/models/Collection";
import {
  INHERITED_SYNC,
  MAX_NESTING_DEPTH,
  findChildCollections,
  lockMembershipsOf,
  pick,
  removeInheritedMemberships,
  syncNestedCollections,
  type NestingContext,
  type SaveFlags,
} from "./collectionAccessInheritor";

/**
 * Moves the collections nested under a collection to the top level. They
 * keep their workspace permission and lose their inherited memberships. Used
 * when the parent is archived or deleted.
 *
 * @param context the context of the hook or the request.
 * @param collectionId the id of the parent collection.
 */
export async function detachNestedCollections(
  context: NestingContext,
  collectionId: string
): Promise<void> {
  const children = await findChildCollections(
    collectionId,
    context.transaction
  );

  for (const child of children) {
    await detach(context, child);
  }
}

async function detach(context: NestingContext, collection: Collection) {
  collection.parentCollectionId = null;
  const flags: SaveFlags = { [INHERITED_SYNC]: true };
  await collection.save({
    ...pick(context),
    ...flags,
    event: { name: "move", publish: true },
  } as Parameters<Collection["save"]>[0]);

  await removeInheritedMemberships(context, collection);
  // Collections nested under this one copied the memberships that were just
  // removed, so they are brought back in step.
  await syncNestedCollections(context, collection.id);
}

/**
 * Counts the levels of collections nested under a collection.
 *
 * @param collectionId the id of the collection.
 * @param transaction the transaction to read in.
 * @param depth the depth of the walk, bounded by MAX_NESTING_DEPTH.
 * @returns a promise that resolves to the height of the tree below it.
 */
async function heightBelow(
  collectionId: string,
  transaction: Transaction | null | undefined,
  depth = 0
): Promise<number> {
  if (depth > MAX_NESTING_DEPTH) {
    return depth;
  }

  let height = 0;
  for (const child of await findChildCollections(collectionId, transaction)) {
    height = Math.max(
      height,
      1 + (await heightBelow(child.id, transaction, depth + 1))
    );
  }
  return height;
}

/**
 * Nests a collection under another collection, or moves it back to the top
 * level. The caller is responsible for checking that the actor may move the
 * collection and may update the parent.
 *
 * @param context the context of the request.
 * @param collection the collection to move.
 * @param parent the collection to nest it under, or null for the top level.
 * @returns a promise that resolves to the moved collection.
 * @throws ValidationError when the collection cannot be nested there.
 */
export default async function collectionNester(
  context: NestingContext,
  collection: Collection,
  parent: Collection | null
): Promise<Collection> {
  const { transaction } = context;

  if ((parent?.id ?? null) === collection.parentCollectionId) {
    return collection;
  }

  if (!parent) {
    await detach(context, collection);
    return collection;
  }

  if (collection.isPersonal || parent.isPersonal) {
    throw ValidationError("A personal collection cannot be nested");
  }
  if (parent.teamId !== collection.teamId) {
    throw ValidationError(
      "The parent collection must be in the same workspace"
    );
  }
  if (!parent.isActive || !collection.isActive) {
    throw ValidationError("Only active collections can be nested");
  }
  if (parent.id === collection.id) {
    throw ValidationError("A collection cannot be nested under itself");
  }

  // Walk up from the parent to reject cycles and to find its depth.
  let ancestors = 1;
  let ancestorId = parent.parentCollectionId;
  while (ancestorId) {
    if (ancestorId === collection.id) {
      throw ValidationError(
        "A collection cannot be nested under a collection inside it"
      );
    }
    ancestors += 1;
    if (ancestors > MAX_NESTING_DEPTH) {
      break;
    }
    const ancestor: Collection | null = await Collection.unscoped().findByPk(
      ancestorId,
      { attributes: ["id", "parentCollectionId"], transaction }
    );
    ancestorId = ancestor?.parentCollectionId ?? null;
  }

  const height = await heightBelow(collection.id, transaction);
  if (ancestors + height > MAX_NESTING_DEPTH) {
    throw ValidationError(
      `Collections can be nested at most ${MAX_NESTING_DEPTH} levels deep`
    );
  }

  // Taken before the locks on the collection itself, see lockMembershipsOf.
  await lockMembershipsOf(context, parent.id);

  // Memberships inherited from a previous parent do not apply any more.
  if (collection.parentCollectionId) {
    await removeInheritedMemberships(context, collection);
  }

  collection.parentCollectionId = parent.id;
  const flags: SaveFlags = { [INHERITED_SYNC]: true };
  await collection.save({
    ...pick(context),
    ...flags,
    event: { name: "move", publish: true },
  } as Parameters<Collection["save"]>[0]);

  await syncNestedCollections(context, parent.id);
  return collection;
}
