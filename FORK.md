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
