import { Op, type Transaction } from "sequelize";
import Collection from "@server/models/Collection";
import Event from "@server/models/Event";
import GroupMembership from "@server/models/GroupMembership";
import UserMembership from "@server/models/UserMembership";
import type User from "@server/models/User";
import { LockHelper } from "@server/storage/LockHelper";
import { afterCommit } from "@server/storage/transaction";
import { CacheHelper } from "@server/utils/CacheHelper";
import { RedisPrefixHelper } from "@server/utils/RedisPrefixHelper";
import type { AuthenticationType } from "@server/types";

/**
 * Nested collections are a fork feature, see FORK.md.
 *
 * A nested collection inherits access from its parent. The inheritance is
 * stored, not computed on read, so that every access check in the application
 * keeps working on the rows of the collection itself:
 *
 * - the workspace permission of the child always equals that of the parent,
 * - every user and group membership of the parent is copied to the child with
 *   `sourceId` pointing at the membership of the parent.
 *
 * Memberships that were added to the child directly have no `sourceId` and
 * are left alone. The copies are kept in step with the parent in the same
 * transaction as the change to the parent, see `server/models/hooks`.
 */

/** The deepest a collection can be nested, also bounds every tree walk. */
export const MAX_NESTING_DEPTH = 10;

/** The fields of a hook or request context that the sync needs. */
export type NestingContext = {
  transaction?: Transaction | null;
  auth?: { user?: User; type?: AuthenticationType | null };
  ip?: string | null;
};

/** Marks a save made by the sync, so that the hooks do not run it again. */
export const INHERITED_SYNC = "inheritedAccessSync";

export type SaveFlags = { [INHERITED_SYNC]?: boolean };

/**
 * Returns the context fields to pass on to queries made by the sync.
 *
 * @param context the context of the hook or the request.
 * @returns the transaction, actor and ip of the context.
 */
export function pick(context: NestingContext): NestingContext {
  return {
    transaction: context.transaction,
    auth: context.auth,
    ip: context.ip,
  };
}

async function publish(
  context: NestingContext,
  collection: Collection,
  attributes: {
    name: string;
    modelId: string;
    userId?: string;
    data?: Record<string, unknown>;
    changes?: PermissionChange;
  }
) {
  await Event.create(
    {
      ...attributes,
      collectionId: collection.id,
      teamId: collection.teamId,
      actorId: context.auth?.user?.id ?? null,
      authType: context.auth?.type ?? null,
      ip: context.ip ?? null,
    },
    { transaction: context.transaction }
  );
}

type PermissionChange = {
  attributes: { permission: string };
  previous: { permission: string | null };
};

/**
 * Returns the changes of a permission in the shape of `previousChangeset`, so
 * that processors which look at `event.changes`, such as the collaboration
 * authorization, see that the access of the user changed.
 *
 * @param previous the permission before, or null for a new copy.
 * @param permission the permission after.
 * @returns the changes to store on the event.
 */
function permissionChange(
  previous: string | null,
  permission: string
): PermissionChange {
  return { attributes: { permission }, previous: { permission: previous } };
}

async function invalidateCollectionIds(
  context: NestingContext,
  userId: string
) {
  await afterCommit(context.transaction, () =>
    CacheHelper.removeData(RedisPrefixHelper.getUserCollectionIdsKey(userId))
  );
}

/**
 * Serializes the transactions that copy the memberships of a collection to
 * the collections nested under it with those that remove the memberships.
 *
 * A removed group membership is only soft deleted, which does not block the
 * foreign key of a new copy, so without the lock a concurrent sync could copy
 * a membership that is being removed and the copy would keep granting access.
 * A row lock on the memberships read by the sync is not used, as it deadlocks
 * with the row locks of two changes to different members of the same parent.
 *
 * Locks are always taken from a collection down to the collections nested
 * under it, so that they cannot deadlock with each other.
 *
 * @param context the context of the hook or the request.
 * @param collectionId the id of the collection whose memberships are copied.
 */
export async function lockMembershipsOf(
  context: NestingContext,
  collectionId: string
): Promise<void> {
  await LockHelper.acquire(
    Collection.sequelize!,
    `nestedCollectionMemberships:${collectionId}`,
    context.transaction
  );
}

/**
 * Finds the collections nested directly under a collection.
 *
 * @param parentCollectionId the id of the parent collection.
 * @param transaction the transaction to read in.
 * @returns a promise that resolves to the child collections.
 */
export async function findChildCollections(
  parentCollectionId: string,
  transaction?: Transaction | null
): Promise<Collection[]> {
  return Collection.unsafeFindAll({
    where: { parentCollectionId },
    transaction,
  });
}

async function collectionOf(
  context: NestingContext,
  membership: UserMembership | GroupMembership
) {
  return Collection.unscoped().findByPk(membership.collectionId!, {
    paranoid: false,
    transaction: context.transaction,
  });
}

async function destroyUserCopy(
  context: NestingContext,
  membership: UserMembership,
  depth = 0
) {
  // Copies on collections nested further down are removed first, so that
  // an event is published for each of them.
  await removeCopiesOfUserMembership(context, membership, depth);
  await UserMembership.destroy({
    where: { id: membership.id },
    transaction: context.transaction,
    hooks: false,
  });
  const collection = await collectionOf(context, membership);
  if (collection) {
    await publish(context, collection, {
      name: "collections.remove_user",
      modelId: membership.id,
      userId: membership.userId,
    });
  }
  await invalidateCollectionIds(context, membership.userId);
}

async function destroyGroupCopy(
  context: NestingContext,
  membership: GroupMembership,
  depth = 0
) {
  await removeCopiesOfGroupMembership(context, membership, depth);
  await GroupMembership.destroy({
    where: { id: membership.id },
    transaction: context.transaction,
    hooks: false,
  });
  const collection = await collectionOf(context, membership);
  if (collection) {
    await publish(context, collection, {
      name: "collections.remove_group",
      modelId: membership.groupId,
      data: { membershipId: membership.id },
    });
  }
}

/**
 * Removes the copies of a user membership from the nested collections, at
 * every depth. Called before the membership itself is removed.
 *
 * @param context the context of the hook or the request.
 * @param membership the membership that is about to be removed.
 * @param depth the depth of the walk, bounded by MAX_NESTING_DEPTH.
 */
export async function removeCopiesOfUserMembership(
  context: NestingContext,
  membership: UserMembership,
  depth = 0
): Promise<void> {
  if (!membership.collectionId || depth > MAX_NESTING_DEPTH) {
    return;
  }

  await lockMembershipsOf(context, membership.collectionId);
  const copies = await UserMembership.findAll({
    where: {
      sourceId: membership.id,
      collectionId: { [Op.ne]: null },
    },
    transaction: context.transaction,
  });

  for (const copy of copies) {
    await destroyUserCopy(context, copy, depth + 1);
  }
}

/**
 * Removes the copies of a group membership from the nested collections, at
 * every depth. Called before the membership itself is removed.
 *
 * @param context the context of the hook or the request.
 * @param membership the membership that is about to be removed.
 * @param depth the depth of the walk, bounded by MAX_NESTING_DEPTH.
 */
export async function removeCopiesOfGroupMembership(
  context: NestingContext,
  membership: GroupMembership,
  depth = 0
): Promise<void> {
  if (!membership.collectionId || depth > MAX_NESTING_DEPTH) {
    return;
  }

  await lockMembershipsOf(context, membership.collectionId);
  const copies = await GroupMembership.findAll({
    where: {
      sourceId: membership.id,
      collectionId: { [Op.ne]: null },
    },
    transaction: context.transaction,
  });

  for (const copy of copies) {
    await destroyGroupCopy(context, copy, depth + 1);
  }
}

/**
 * Removes every inherited membership from a collection, leaving the ones
 * that were added to it directly.
 *
 * @param context the context of the hook or the request.
 * @param collection the collection to remove inherited memberships from.
 */
export async function removeInheritedMemberships(
  context: NestingContext,
  collection: Collection
): Promise<void> {
  const [userCopies, groupCopies] = await Promise.all([
    UserMembership.findAll({
      where: { collectionId: collection.id, sourceId: { [Op.ne]: null } },
      transaction: context.transaction,
    }),
    GroupMembership.findAll({
      where: { collectionId: collection.id, sourceId: { [Op.ne]: null } },
      transaction: context.transaction,
    }),
  ]);

  for (const copy of userCopies) {
    await destroyUserCopy(context, copy);
  }
  for (const copy of groupCopies) {
    await destroyGroupCopy(context, copy);
  }
}

/**
 * Makes the access of a nested collection match its parent, then does the
 * same for the collections nested under it.
 *
 * @param context the context of the hook or the request.
 * @param parent the parent collection.
 * @param child the collection nested under the parent.
 * @param depth the depth of the walk, bounded by MAX_NESTING_DEPTH.
 */
async function syncChild(
  context: NestingContext,
  parent: Collection,
  child: Collection,
  depth: number
): Promise<void> {
  const { transaction } = context;

  if (child.permission !== parent.permission) {
    child.permission = parent.permission;
    const flags: SaveFlags = { [INHERITED_SYNC]: true };
    await child.save({
      ...pick(context),
      ...flags,
      event: { name: "update", publish: true },
    } as Parameters<Collection["save"]>[0]);
  }

  // Read after the lock, so that memberships removed by a transaction that
  // held it are seen as removed.
  await lockMembershipsOf(context, parent.id);
  const [userSources, userCopies, groupSources, groupCopies] =
    await Promise.all([
      UserMembership.findAll({
        where: { collectionId: parent.id },
        transaction,
      }),
      UserMembership.findAll({
        where: { collectionId: child.id, sourceId: { [Op.ne]: null } },
        transaction,
      }),
      GroupMembership.findAll({
        where: { collectionId: parent.id },
        transaction,
      }),
      GroupMembership.findAll({
        where: { collectionId: child.id, sourceId: { [Op.ne]: null } },
        transaction,
      }),
    ]);

  // Users
  const userCopyBySource = new Map(
    userCopies.map((copy) => [copy.sourceId!, copy])
  );
  const userSourceIds = new Set(userSources.map((source) => source.id));

  for (const copy of userCopies) {
    if (!userSourceIds.has(copy.sourceId!)) {
      await destroyUserCopy(context, copy);
    }
  }

  for (const source of userSources) {
    const copy = userCopyBySource.get(source.id);

    if (!copy) {
      const created = await UserMembership.create(
        {
          collectionId: child.id,
          userId: source.userId,
          permission: source.permission,
          sourceId: source.id,
          createdById: source.createdById,
        },
        { transaction, hooks: false }
      );
      await publish(context, child, {
        name: "collections.add_user",
        modelId: created.id,
        userId: created.userId,
        // Not new, so that no "added to collection" notification is sent
        // for every nested collection. The changes make the collaboration
        // server re-check connections, as it does for a new membership.
        data: { isNew: false },
        changes: permissionChange(null, created.permission),
      });
      await invalidateCollectionIds(context, created.userId);
    } else if (copy.permission !== source.permission) {
      const previous = copy.permission;
      copy.permission = source.permission;
      await copy.save({ transaction, hooks: false });
      await publish(context, child, {
        name: "collections.add_user",
        modelId: copy.id,
        userId: copy.userId,
        data: { isNew: false },
        // Without the changes a downgrade would leave open collaboration
        // connections able to edit, see CollaborationAuthorizationProcessor.
        changes: permissionChange(previous, copy.permission),
      });
      await invalidateCollectionIds(context, copy.userId);
    }
  }

  // Groups
  const groupCopyBySource = new Map(
    groupCopies.map((copy) => [copy.sourceId!, copy])
  );
  const groupSourceIds = new Set(groupSources.map((source) => source.id));

  for (const copy of groupCopies) {
    if (!groupSourceIds.has(copy.sourceId!)) {
      await destroyGroupCopy(context, copy);
    }
  }

  for (const source of groupSources) {
    const copy = groupCopyBySource.get(source.id);

    if (!copy) {
      const created = await GroupMembership.create(
        {
          collectionId: child.id,
          groupId: source.groupId,
          permission: source.permission,
          sourceId: source.id,
          createdById: source.createdById,
        },
        { transaction, hooks: false }
      );
      await publish(context, child, {
        name: "collections.add_group",
        modelId: created.groupId,
        data: { membershipId: created.id, isNew: false },
        changes: permissionChange(null, created.permission),
      });
    } else if (copy.permission !== source.permission) {
      const previous = copy.permission;
      copy.permission = source.permission;
      await copy.save({ transaction, hooks: false });
      await publish(context, child, {
        name: "collections.add_group",
        modelId: copy.groupId,
        data: { membershipId: copy.id, isNew: false },
        changes: permissionChange(previous, copy.permission),
      });
    }
  }

  if (depth >= MAX_NESTING_DEPTH) {
    return;
  }

  for (const grandchild of await findChildCollections(child.id, transaction)) {
    await syncChild(context, child, grandchild, depth + 1);
  }
}

/**
 * Makes the access of every collection nested under a collection match it.
 * Does nothing when the collection has no nested collections.
 *
 * @param context the context of the hook or the request.
 * @param collectionId the id of the parent collection.
 */
export async function syncNestedCollections(
  context: NestingContext,
  collectionId: string
): Promise<void> {
  const children = await findChildCollections(
    collectionId,
    context.transaction
  );
  if (!children.length) {
    return;
  }

  const parent = await Collection.unscoped().findByPk(collectionId, {
    paranoid: false,
    transaction: context.transaction,
  });
  if (!parent) {
    return;
  }

  for (const child of children) {
    await syncChild(context, parent, child, 0);
  }
}
