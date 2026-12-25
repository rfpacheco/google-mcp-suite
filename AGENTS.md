# Project Instructions (`google-mcp-suite`)

TypeScript (ESM / NodeNext) `npm workspaces` monorepo housing 8 packages: shared OAuth/security utilities (`@google-mcp/shared`) and 7 standalone Model Context Protocol (MCP) servers covering 43 tools across Google Workspace services, built on `googleapis` and `@modelcontextprotocol/sdk`.

## Repository Map

- `packages/shared/` — `@google-mcp/shared` (library): loopback OAuth2 (`src/oauth/client.ts`), credential path resolver (`src/oauth/paths.ts`), canonical scope registry (`src/oauth/scopes.ts`), sanitized MCP error helpers (`src/errors/sanitizer.ts`), barrel `src/index.ts`, `tests/shared.test.ts`.
- `packages/gmail-mcp/` — `google-gmail-mcp` (8 MCP tools + 10 backward-compatible CLI scripts): `src/sorting-and-filtering/`, `src/services/`, `src/utils/config-loader.ts`, `src/mcp/hybrid-server.ts`, `src/server.ts`, `src/scripts/`, `config/*.example.json`, `SKILL.md`.
- `packages/calendar-mcp/` — `google-calendar-mcp` (6 tools): `src/client.ts`, `src/server.ts`, `SKILL.md`.
- `packages/drive-mcp/` — `google-drive-mcp` (6 tools): `src/client.ts`, `src/server.ts`, `SKILL.md`.
- `packages/docs-mcp/` — `google-docs-mcp` (4 tools): `src/client.ts`, `src/server.ts`, `SKILL.md`.
- `packages/sheets-mcp/` — `google-sheets-mcp` (6 tools): `src/client.ts`, `src/server.ts`, `SKILL.md`.
- `packages/tasks-mcp/` — `google-tasks-mcp` (8 tools, incl. Calendar↔Tasks cross-service tools): `src/client.ts`, `src/server.ts`, `SKILL.md`.
- `packages/notes-mcp/` — `google-notes-mcp` (5 Google Keep tools, Workspace only): `src/client.ts`, `src/server.ts`, `SKILL.md`.
- `docs/gmail-architecture.md` — On-demand reference for Gmail's 5-pillar engine, two-tier taxonomy, and MCP tools.
- `.github/workflows/` — `ci.yml` (cross-OS/Node matrix, audit, pack dry-run) and `release.yml` (tag version check across root + 8 workspaces, OIDC Trusted Publishing with `npm view` skip for already-published versions).

## Validation & Commands

Requires **Node.js `>= 22.0.0`** (aligned with `googleapis@^190.0.0` and `.github/workflows/{ci,release}.yml`).

- **Typecheck (all workspaces)**: `npm run typecheck` (builds `@google-mcp/shared` first, then runs `tsc --noEmit` across all workspaces)
- **Build (all workspaces)**: `npm run build` (emits each workspace's `dist/`)
- **Offline unit tests (all workspaces)**: `npm test` (zero network calls)
- **Production dependency audit**: `npm audit --omit=dev --audit-level=moderate` (0 vulnerabilities gate)
- **Tarball verification**: `npm pack --workspace <pkg> --dry-run` (verify only `dist/` and intended docs/examples ship)

### 43-Tool MCP Server Overview

| Workspace | Package / Bin | Tools | Scopes (`@google-mcp/shared`) | Auth Boundary |
| :--- | :--- | :---: | :--- | :--- |
| `packages/gmail-mcp` | `google-gmail-mcp` | 8 | `gmail.modify`, `gmail.settings.basic` | Consumer (`npm run auth` / `auth:gmail`) |
| `packages/calendar-mcp` | `google-calendar-mcp` | 6 | `calendar.events`, `calendar.readonly` | Consumer (`npm run auth` / `auth:calendar`) |
| `packages/drive-mcp` | `google-drive-mcp` | 6 | `drive` | Consumer (`npm run auth` / `auth:drive`) |
| `packages/docs-mcp` | `google-docs-mcp` | 4 | `documents` | Consumer (`npm run auth` / `auth:docs`) |
| `packages/sheets-mcp` | `google-sheets-mcp` | 6 | `spreadsheets` | Consumer (`npm run auth` / `auth:sheets`) |
| `packages/tasks-mcp` | `google-tasks-mcp` | 8 | `tasks`, `tasks.readonly`, `calendar.events` | Consumer (`npm run auth` / `auth:tasks`) |
| `packages/notes-mcp` | `google-notes-mcp` | 5 | `keep`, `keep.readonly` | **Workspace only** (`npm run auth:notes`; excluded from `ALL_GOOGLE_SCOPES`) |

### Live Google Scripts — Safety Boundaries

All CLI scripts authenticate against real user credentials (`~/.google-mcp/credentials.json` with fallback to `~/.gmail-mcp/credentials.json`). **Never run mutating scripts unless explicitly requested.**

| Safety | Commands | Notes |
| :--- | :--- | :--- |
| **Read-only / Dry-run** | `npm run audit`, `npm run purge` | `purge` defaults to `--dry-run`; only trashes with `-- --execute`. |
| **Mostly read-only** | `npm run storage` | Scans >10MB / >5MB emails; calls `syncTaxonomyLabels()` which can create missing baseline labels. |
| **Mutates Gmail** | `sync-labels`, `triage`, `sweep`, `organize`, `reorder`, `inbox-zero`, `purge -- --execute` | Creates/renames labels, registers filters, archives, or trashes real emails. |
| **Interactive OAuth** | `npm run auth`, `npm run auth:<service>` | `npm run auth` requests `ALL_GOOGLE_SCOPES` (6 consumer services; excludes Keep). `npm run auth:notes` is Workspace-only. |
| **Stdio MCP Servers** | `npm run start`, `npm run start:<service>`, `npm run mcp-hybrid` | Runs the corresponding MCP server over Stdio. |

## Non-Obvious Conventions & Pitfalls

1. **ESM `.js` extensions required**: Root and all workspace `package.json` files use `"type": "module"` and `tsconfig.json` uses `"module": "NodeNext"`. Every relative import in `src/**/*.ts` **must** end with `.js`.
2. **Strict TypeScript + TSDoc**: `strict: true` is enforced across all workspaces without unsafe `any`. Match existing TSDoc comments (`@packageDocumentation`, `@param`, `@returns`) on exported modules, types, and functions.
3. **Consumer vs. Workspace Keep auth boundary**: `ALL_GOOGLE_SCOPES` (`packages/shared/src/oauth/scopes.ts`) intentionally excludes `NOTES_SCOPES` (`keep`, `keep.readonly`) so personal `@gmail.com` accounts never hit `Error 400: invalid_scope`. Authorize Google Keep separately via `npm run auth:notes` on Google Workspace domains. All services share `~/.google-mcp/credentials.json`; Google Desktop OAuth does not combine separate runs, so use `npm run auth` to authorize all 6 consumer services together (`npm run auth:<service>` writes a single-service token).
4. **Explicit MCP tool annotations & sanitized errors**: Every one of the 43 registered tools must set explicit boolean `readOnlyHint`, `destructiveHint`, and `idempotentHint` (e.g. `docs_replace_text` sets `destructiveHint: true, idempotentHint: false`; `tasks_sync_due_to_calendar` sets `idempotentHint: false` since each call inserts a reminder event; `sheets_update_values`, `calendar_update_event`, and `tasks_update_task` set `destructiveHint: true`). All tool error paths must go through `formatSafeError()` from `@google-mcp/shared` (zero tokens, paths, or stack traces leaked).
5. **Symlink-safe `bin` entrypoints & `auth` CLI routing**: Every MCP server `bin` entrypoint resolves symlinks via `fs.realpathSync` so `npx google-<service>-mcp` works reliably and handles `auth` / `--auth` before connecting Stdio.
6. **Two-tier Gmail label taxonomy**: Baseline 7 labels live in `RECOMMENDED_LABEL_TAXONOMY` (`packages/gmail-mcp/src/sorting-and-filtering/taxonomy.ts`). User-specific renames, filters, and triage mappings live in `packages/gmail-mcp/config/rules.local.json` (and purge whitelists in `packages/gmail-mcp/config/purge.local.json`), falling back to legacy root `config/*.local.json` and then `*.example.json`. Upgraders from single-package v1.0.1 should migrate legacy root `config/*.local.json` files into `packages/gmail-mcp/config/`.
7. **OAuth credential locations**: Client secrets at `./gcp-oauth.keys.json` (or parent dirs), `~/.google-mcp/gcp-oauth.keys.json`, or `~/.gmail-mcp/gcp-oauth.keys.json`; tokens at `~/.google-mcp/credentials.json` (mode `0o600`, dir `0o700`) with fallback to `~/.gmail-mcp/credentials.json`.

## Do Not Read, Edit, or Commit

- **Secrets & personal config**: `gcp-oauth.keys.json`, `config/*.local.json`, `packages/*/config/*.local.json`, `~/.google-mcp/credentials.json`, `~/.gmail-mcp/credentials.json`.
- **Generated / noisy / unrelated files**: `package-lock.json` (only update via intentional dependency sync), `dist/`, `node_modules/`, `GITHUB_REPOS_AUDIT.md`, `.agentsroom/`, `.agents/`, `.claude/`, `.mcp.json`.
