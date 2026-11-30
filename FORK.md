# Fork notes

This is `ivorpad/outline`, a fork of `outline/outline`. This file lists everything the fork changes, so an upstream merge can be checked against it. Update it in the same commit as any fork change.

Last synced with upstream `main` at `be0e2c882` (2026-11-30). Check the current difference with:

```sh
git fetch upstream
git diff --stat upstream/main main
```

At the last sync that was 21 files, +336 / -12, before this file was added.

## Features we maintain

### Hidden collections

Admins can hide a collection from the sidebar. A toggle in the command bar shows hidden collections again. Personal collections cannot be hidden.

| Part | Where |
| --- | --- |
| Column `collections.hidden` (boolean, default false) | `server/migrations/20260527164900-add-hidden-to-collections.js`, `server/models/Collection.ts` |
| `hide` / `unhide` policy, admin only, denied on personal collections | `server/policies/collection.ts` |
| Field in API responses | `server/presenters/collection.ts` |
| `hidden` accepted by `collections.update` | `server/routes/api/collections/collections.ts`, `server/routes/api/collections/schema.ts` |
| Client model field | `app/models/Collection.ts` |
| Hide, unhide and "Show hidden collections" actions | `app/actions/definitions/collections.tsx`, `app/hooks/useCollectionMenuAction.tsx` |
| Sidebar filter and the toggle state | `app/components/Sidebar/components/Collections.tsx`, `app/stores/UiStore.ts` |
| Tests | `server/routes/api/collections/hidden.test.ts` |

Merge risk: medium. Upstream rewrites `server/models/Collection.ts`, the collection policies and the `collections.update` handler often. After a merge, run the test file and check the sidebar by hand.

### Nested collections

A collection can sit inside another collection in the sidebar. Admins nest a collection by dragging it onto another collection's row or with "Nest under" in its menu, and move it out with "Move to top level" or by dragging it between top-level collections.

Nesting changes access, so the client asks for confirmation first:

- The workspace permission of a nested collection always equals its parent's. Changing it on the child returns 400, the share dialog shows it as "Inherited from <parent>" and disables it.
- The parent's user and group memberships are copied to the child with `sourceId` set to the parent's membership. Hooks keep the copies in step when the parent's memberships change, in the same transaction. Inherited rows can only be changed on the parent. `collections.add_user`, `remove_user`, `add_group` and `remove_group` on the child only act on its own rows (`sourceId` null), so a user can have a direct and an inherited row on the same collection.
- Moving a collection to the top level removes its inherited memberships and keeps the workspace permission it had.
- Archiving or deleting a parent moves its children to the top level, with the same effect.
- A collection moved to the top level that had a manager, direct or inherited, keeps one. If it would have no manager left once the inherited rows are gone, the admin who made the change becomes a manager (through the normal membership hooks, so the usual events go out). Without an actor, for example in a background job, one inherited manager row is turned into a direct one.
- Copying and removing the memberships of a parent are serialized with a transaction-scoped advisory lock `nestedCollectionMemberships:<collectionId>`, taken from a collection down to its children so two changes cannot deadlock.
- The `collections.add_user` / `add_group` events written for copies carry the permission change in `event.changes`, so the collaboration server re-checks open connections when an inherited permission goes down.
- Only workspace admins can nest (`move` on the child, `update` on the parent). Personal and archived collections cannot be nested. No cycles, at most 10 levels.
- Other open browser sessions see the new parent through `collections.update_index` and the access changes through the standard `collections.update`, `collections.add_user` / `remove_user` and `add_group` / `remove_group` events.

In the sidebar, child collections show above the documents of their parent when it is expanded, sorted by `index`, one level further in. A collection whose parent the user cannot see, or whose parent is archived, shows at the top level. A hidden parent hides its children too, unless hidden collections are shown.

| Part | Where |
| --- | --- |
| Column `collections.parentCollectionId` (nullable uuid) | `server/migrations/20261130120000-add-parent-collection-id-to-collections.js`, `server/models/Collection.ts` |
| Nesting, un-nesting, depth and cycle checks | `server/commands/collectionNester.ts` |
| Copying memberships and the permission to children | `server/commands/collectionAccessInheritor.ts` (design notes in its header comment) |
| Hooks that keep copies in step and reject permission changes on a child | `server/models/hooks/nestedCollections.ts`, registered in `server/storage/database.ts` |
| `parentCollectionId` on `collections.move`, response field | `server/routes/api/collections/collections.ts`, `server/routes/api/collections/schema.ts` |
| Field in API responses | `server/presenters/collection.ts` |
| Websocket payload of `collections.update_index` | `server/queues/processors/WebsocketsProcessor.ts` |
| Membership lookups that skip inherited rows | `server/models/UserMembership.ts`, `server/models/GroupMembership.ts` (`findOneForUpdate`), the `owner` lookup in `collections.add_user` |
| Webhook payloads load the membership named by the event | `plugins/webhooks/server/tasks/DeliverWebhookTask.ts` |
| Tree logic (roots, children, cycle and descendant checks) | `app/utils/nestedCollections.ts` |
| Client model field, `move` with a parent, `rootCollections` and `childCollections` | `app/models/Collection.ts`, `app/stores/CollectionsStore.ts` |
| Websocket handler and event type | `app/components/WebsocketProvider.tsx`, `app/types.ts` |
| Sidebar tree and drag and drop | `app/components/Sidebar/components/NestedCollections.tsx`, `app/components/Sidebar/hooks/useNestedCollections.tsx`, `app/components/Sidebar/components/Collections.tsx`, `DraggableCollectionLink.tsx`, `CollectionLink.tsx` |
| "Nest under" and "Move to top level" actions, confirmation dialogs | `app/actions/definitions/nestedCollections.tsx`, `app/hooks/useCollectionMenuAction.tsx` |
| Inherited permission and memberships in the share dialog | `app/components/Sharing/Collection/InheritedAccess.tsx`, `app/components/Sharing/Collection/AccessControlList.tsx` |
| Removing a direct membership keeps the inherited row in the store | `app/stores/MembershipsStore.ts`, `app/stores/GroupMembershipsStore.ts`, `app/models/Membership.ts` (`sourceId`) |
| Tests | `server/routes/api/collections/nested.test.ts`, `server/routes/api/collections/nested.regressions.test.ts`, `plugins/webhooks/server/tasks/DeliverWebhookTask.nested.test.ts`, `app/utils/nestedCollections.test.ts`, `app/stores/CollectionsStore.test.ts` |

Merge risk: high. The upstream touch points are small but sit in code upstream changes often:

- `findOneForUpdate` in `server/models/UserMembership.ts` and `server/models/GroupMembership.ts` adds `sourceId: null` for collections.
- In `server/routes/api/collections/collections.ts`, the `$get("memberships")` lookup in `remove_user`, the `$get("groupMemberships")` lookup in `remove_group` and the `owner` membership lookup in `add_user` add `sourceId: null`, and the `collections.move` handler calls `collectionNester`.
- `plugins/webhooks/server/tasks/DeliverWebhookTask.ts` loads the membership of a collection user or group event by the id on the event (`event.modelId`, `event.data.membershipId`) instead of the first one for that user or group.
- The migration adds the column only when missing and builds the partial index `collections_parent_collection_id` concurrently, so it can be retried after a failed index build.
- `server/storage/database.ts` registers the hooks after the models are created.
- `server/queues/processors/WebsocketsProcessor.ts` adds `parentCollectionId` to the `collections.update_index` payload.
- Client: `Collections.tsx` renders `rootCollections` instead of `allActive`. `DraggableCollectionLink.tsx` takes `depth` and `parentCollectionId`, renders the children and routes reorder drops through `useCollectionTreeMove`. `CollectionLink.tsx` takes `nestedCollections` and merges a second drop target into the row. `AccessControlList.tsx` disables the workspace permission and inherited rows. `CollectionsStore.move` takes a third argument. The `collections.update_index` handler skips an undefined `index`. `MembershipsStore.delete` and `GroupMembershipsStore.delete` remove only direct rows for collections.

If upstream adds its own nested collections, compare before merging: the column name may collide. After a merge, run the five test files, then nest, un-nest and reorder by hand in the sidebar and check the share dialog of a nested collection.

### Excalidraw embed

Excalidraw appears in the embed picker, and pasted `https://excalidraw.com/#room=…` or `#json=…` links become embeds.

| Part | Where |
| --- | --- |
| Embed descriptor | `shared/editor/embeds/index.tsx` |
| Icon | `public/images/excalidraw.png` |

Merge risk: low. No test covers it.

## Build and dependencies

| Change | Where | Why |
| --- | --- | --- |
| GHCR build workflow | `.github/workflows/build-ghcr.yml` | Builds `ghcr.io/ivorpad/outline` and `outline-base` on pushes to `main` and `feat/**`. Tags: branch name, `sha-<short>`, and `latest` on `main`. Its last step calls a Coolify URL that no longer answers and is allowed to fail |
| Node base images pinned by digest | `Dockerfile`, `Dockerfile.base` | Same node version as upstream (26.13.1), on trixie, pinned to the index digest. Re-pin when upstream bumps node: `docker buildx imagetools inspect node:<version>-trixie-slim` |
| Three security resolutions | `package.json`, `yarn.lock` | `decode-uri-component ^0.5.1`, `follow-redirects ^1.16.2`, `systeminformation ^5.33.16`. Drop each one once upstream's own lockfile resolves to that version or newer |
| Ignore line | `.gitignore` | `docker-compose.local.yml` |

A global `undici` resolution was dropped on 2026-11-30 because it forced upstream's 8.x down to 7.30.1.

## Removed features

### AI answers (removed 2026-11-30)

Semantic search and an Ask AI panel backed by a vector store and an LLM proxy. Removed in commit `1f9847496` because upstream removed the server APIs it used and it was no longer in use. The last commit that contains it is `425118d3f`.

What is left on purpose:

- `server/migrations/20260527200500-add-ai-indexed-at-to-documents.js`. Databases that ran it record it as applied, so the file stays.
- The column `documents.aiIndexedAt` it created. No code reads it. Do not add a migration that drops it without a backup first.

The "search fallback" (fall back to full-text search when semantic search fails) went with it. Search is upstream's.

## Merging upstream

1. `git fetch upstream && git merge upstream/main` on a branch. Use a merge commit, not a rebase.
2. Expect conflicts in `Dockerfile`, `Dockerfile.base`, `package.json`, `yarn.lock` and sometimes `server/routes/api/collections/collections.ts`. For `yarn.lock`, take upstream's file and run `yarn install`.
3. Run `yarn tsc`, `yarn lint`, `yarn test`, `NODE_ENV=production yarn build`.
4. Read every new file under `server/migrations/` before deploying. A migration that drops a column makes switching back to the older image fail, so the rollback is a database restore, not an image swap.
5. Test the new image against a restored copy of the database before production.
6. Update the sync line at the top of this file.

The built-in scheduler only runs when `SERVICES` includes `cron`. With it on, documents trashed more than 30 days ago are permanently deleted, with their revisions and attachments.
