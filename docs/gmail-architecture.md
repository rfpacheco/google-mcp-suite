# Gmail Sorting, Filtering & Hybrid MCP Architecture

On-demand technical reference for the 5-pillar Gmail organization engine inside the 8-package **Google MCP Suite** monorepo (43 total tools across 7 MCP servers). For suite-wide installation, OAuth 2.0 setup, and CLI usage, see [README.md](../README.md).

---

## 1. Hybrid Architecture (Monorepo Layout)

Gmail API search does not support SQL-style `ORDER BY`. `packages/gmail-mcp` layers a shared TypeScript core on top of `@google-mcp/shared` under two execution interfaces:

- **Shared infrastructure (`packages/shared/`, `@google-mcp/shared`)**: Native loopback OAuth 2.0 (`src/oauth/client.ts` with `crypto.timingSafeEqual` CSRF `state` and shell-free HTTPS browser spawn), credential path resolution (`src/oauth/paths.ts`: `~/.google-mcp/credentials.json` with fallback to `~/.gmail-mcp/credentials.json`, mode `0o600`), canonical scopes (`src/oauth/scopes.ts`), and `formatSafeError()` sanitization (`src/errors/sanitizer.ts`).
- **Pure core (`packages/gmail-mcp/src/sorting-and-filtering/`)**: `GmailQueryBuilder` (`query-builder.ts`), `GmailFilterTemplates` (`filter-manager.ts`), `GmailSorter` (`sorter.ts`), and baseline `RECOMMENDED_LABEL_TAXONOMY` (`taxonomy.ts`).
- **Gmail API service (`packages/gmail-mcp/src/services/`)**: `getAuthenticatedGmailClient` (`gmail-client.ts`, wrapping `@google-mcp/shared`) and `searchAndSortEmails`, `batchApplyTriage`, `syncTaxonomyLabels`, `createPersistentFilter` (`batch-triage-service.ts`).
- **Externalized config (`packages/gmail-mcp/src/utils/config-loader.ts`)**: Reads `packages/gmail-mcp/config/rules.local.json` and `packages/gmail-mcp/config/purge.local.json`, falling back to legacy root `config/*.local.json` and then `packages/gmail-mcp/config/*.example.json`.
- **Interfaces**:
  1. **Headless CLI scripts (`packages/gmail-mcp/src/scripts/`)** for deterministic bulk operations without LLM latency (10 backward-compatible scripts; `npm run purge` defaults to `--dry-run`).
  2. **Hybrid MCP server (`packages/gmail-mcp/src/mcp/hybrid-server.ts`)** exposing 8 coarse-grained tools over Stdio with explicit boolean annotations and sanitized error responses.

### Authentication Scope Boundary

- **Consumer Gmail (`npm run auth` / `npm run auth:gmail`)**: Uses `ALL_GOOGLE_SCOPES` (6 consumer services: Gmail, Calendar, Drive, Docs, Sheets, Tasks) or `GMAIL_SCOPES` (`gmail.modify`, `gmail.settings.basic`).
- **Workspace Google Keep (`npm run auth:notes`)**: `NOTES_SCOPES` (`keep`, `keep.readonly`) is intentionally excluded from `ALL_GOOGLE_SCOPES` so personal `@gmail.com` accounts never hit `Error 400: invalid_scope`.

---

## 2. The 5 Pillars

1. **Dynamic Query Building (`query-builder.ts`)**: Compiles structured `GmailSearchCriteria` (`from`, `to`, `subject`, `afterDate`, `beforeDate`, `newerThan`, `olderThan`, `hasAttachment`, `largerThan`, `smallerThan`, `isUnread`, `category`, `label`, etc.) into native Gmail `q` syntax.
2. **Persistent Server-Side Filters (`filter-manager.ts`, `createPersistentFilter`)**: Registers incoming rules via `users.settings.filters.create` with Skip Inbox (`removeLabelIds: ['INBOX']`) enforced. Configured declaratively in `packages/gmail-mcp/config/rules.*.json`.
3. **Two-Tier Label Taxonomy (`taxonomy.ts` + `config/rules.*.json`)**:
   - **Baseline (`RECOMMENDED_LABEL_TAXONOMY`)**: 7 core labels synced idempotently by `syncTaxonomyLabels()` — `Action/Today`, `Action/Waiting`, `Projects`, `Finance/Invoices`, `Newsletters`, `System/Alerts`, `Reference/Archive`.
   - **User-configured hierarchy (`packages/gmail-mcp/config/rules.*.json`)**: Custom label renames (`labelRenameMap`), automated filter targets (`automatedRules`, e.g., `Dev/*`, `Finance/*`, `Jobs/*`, `Transport/*`, `Social`), and sender triage rules (`senderTriageMappings`).
4. **Client-Side Sorting (`sorter.ts`)**: `searchAndSortEmails()` fetches message metadata in chunks of 10 and sorts in-memory via `GmailSorter.sort()` by `date`, `size`, `from`, `subject`, `unreadPriority`, or `importance` (with optional secondary tie-breaker).
5. **Retroactive Batch Triage (`batch-triage-service.ts`)**: Gmail filters only apply to new mail. `batchApplyTriage()` applies/removes labels retroactively via `users.messages.batchModify` in atomic chunks of up to **1,000 IDs per request**.

---

## 3. MCP Server Reference (`google-gmail-mcp`)

Implemented in `packages/gmail-mcp/src/mcp/hybrid-server.ts` (built to `packages/gmail-mcp/dist/mcp/hybrid-server.js`, Stdio transport). Exposes 8 coarse-grained tools backed by `batch-triage-service.ts` and `gmail-client.ts`, with explicit `readOnlyHint`, `destructiveHint`, and `idempotentHint` annotations and `formatSafeError()` sanitization:

| Tool | Purpose | Key Inputs |
| :--- | :--- | :--- |
| `gmail_search_and_sort` | Search with native operators + client-side sort | `from`, `to`, `subject`, `text`, `hasAttachment`, `afterDate`, `beforeDate`, `isUnread`, `label`, `category`, `sortField`, `sortDirection`, `maxResults` (1–250) |
| `gmail_batch_triage` | Atomic bulk label add/archive/mark-read (auto-creates missing labels) | `messageIds`, `addLabelNames`, `archiveInbox`, `markAsRead` |
| `gmail_sync_taxonomy_labels` | Idempotently creates baseline taxonomy labels and returns `name -> id` map | *(none)* |
| `gmail_create_filter` | Creates a persistent server-side Gmail filter rule with Skip Inbox option | `from`, `subject`, `query`, `targetLabelName`, `archiveInbox` |
| `gmail_list_filters` | Lists all existing automated filter rules in Gmail settings | *(none)* |
| `gmail_delete_filter` | Deletes a server-side filter rule by unique filter ID | `filterId` |
| `gmail_inbox_summary` | Read-only breakdown of INBOX status and category metrics | *(none)* |
| `gmail_storage_audit` | Read-only scan for heavy emails exceeding a threshold (MB) | `minSizeMb` (min: 1, default: 5), `maxResults` (1–100, default: 25) |

### Validation Commands (Monorepo)

```bash
npm run typecheck
npm run build
npm test
npm audit --omit=dev --audit-level=moderate
```

MCP client configuration example (local checkout):

```json
{
  "mcpServers": {
    "gmail-hybrid": {
      "command": "node",
      "args": ["packages/gmail-mcp/dist/mcp/hybrid-server.js"],
      "cwd": "/path/to/google-gmail-mcp"
    }
  }
}
```

Or run via `npx`:

```json
{
  "mcpServers": {
    "gmail-hybrid": {
      "command": "npx",
      "args": ["-y", "google-gmail-mcp"]
    }
  }
}
```
