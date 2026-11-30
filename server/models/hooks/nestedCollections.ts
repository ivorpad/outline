import { ValidationError } from "@server/errors";
import {
  INHERITED_SYNC,
  removeCopiesOfGroupMembership,
  removeCopiesOfUserMembership,
  removeInheritedMemberships,
  syncNestedCollections,
  type NestingContext,
} from "@server/commands/collectionAccessInheritor";
import { detachNestedCollections } from "@server/commands/collectionNester";
import Collection from "../Collection";
import GroupMembership from "../GroupMembership";
import UserMembership from "../UserMembership";

/**
 * Hooks that keep the access of nested collections in step with their parent,
 * in the transaction of the change to the parent. Nested collections are a
 * fork feature, see FORK.md and `collectionAccessInheritor`.
 *
 * The hooks are registered here and not as decorators on the models, so that
 * the models stay close to upstream.
 */

type HookOptions = NestingContext & { [INHERITED_SYNC]?: boolean };

const name = "nestedCollections";

/**
 * Registers the hooks. Called once, after the models are added to the
 * database instance.
 */
export function registerNestedCollectionHooks() {
  // A membership on a collection changed, the collections nested under it
  // copy the change. Copies are written without hooks, so this only runs for
  // the membership that was changed by a user.
  UserMembership.addHook(
    "afterSave",
    name,
    async (model: UserMembership, options: HookOptions) => {
      if (model.collectionId) {
        await syncNestedCollections(options, model.collectionId);
      }
    }
  );

  GroupMembership.addHook(
    "afterSave",
    name,
    async (model: GroupMembership, options: HookOptions) => {
      if (model.collectionId) {
        await syncNestedCollections(options, model.collectionId);
      }
    }
  );

  // Copies are removed before the membership they copy, so that an event is
  // published for each nested collection the user or group loses access to.
  UserMembership.addHook(
    "beforeDestroy",
    name,
    async (model: UserMembership, options: HookOptions) => {
      await removeCopiesOfUserMembership(options, model);
    }
  );

  GroupMembership.addHook(
    "beforeDestroy",
    name,
    async (model: GroupMembership, options: HookOptions) => {
      await removeCopiesOfGroupMembership(options, model);
    }
  );

  Collection.addHook(
    "beforeSave",
    name,
    (model: Collection, options: HookOptions) => {
      if (
        !model.isNewRecord &&
        model.parentCollectionId &&
        model.changed("permission") &&
        !model.changed("parentCollectionId") &&
        !options[INHERITED_SYNC]
      ) {
        throw ValidationError(
          "The permission of a nested collection is inherited from its parent"
        );
      }
    }
  );

  Collection.addHook(
    "afterUpdate",
    name,
    async (model: Collection, options: HookOptions) => {
      if (options[INHERITED_SYNC]) {
        return;
      }

      // An archived collection leaves the sidebar, so the collections nested
      // under it move to the top level.
      if (model.changed("archivedAt") && model.archivedAt) {
        await detachNestedCollections(options, model.id);
        return;
      }

      if (model.changed("permission")) {
        await syncNestedCollections(options, model.id);
      }
    }
  );

  Collection.addHook(
    "afterDestroy",
    name,
    async (model: Collection, options: HookOptions) => {
      await detachNestedCollections(options, model.id);

      if (model.parentCollectionId) {
        await removeInheritedMemberships(options, model);
        await Collection.unscoped().update(
          { parentCollectionId: null },
          {
            where: { id: model.id },
            paranoid: false,
            transaction: options.transaction,
            hooks: false,
          }
        );
      }
    }
  );
}
