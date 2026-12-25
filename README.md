# Google Model Context Protocol (MCP) Multi-Server Suite

[![CI](https://github.com/rfpacheco/google-mcp-suite/actions/workflows/ci.yml/badge.svg)](https://github.com/rfpacheco/google-mcp-suite/actions/workflows/ci.yml)
[![M8ven Verified](https://m8ven.ai/badge/mcp/rfpacheco-google-gmail-mcp-1c1q8h?variant=verified&v=12b11c3e76ad085fa50522e0f081c0f0)](https://m8ven.ai/mcp/rfpacheco-google-gmail-mcp-1c1q8h?s=readme)

A high-performance TypeScript monorepo providing standalone Model Context Protocol (MCP) servers for Google Workspace services: **Gmail**, **Google Calendar**, **Google Drive**, **Google Docs**, **Google Sheets**, **Google Tasks**, and **Google Notes (Keep)**.

Built with `@modelcontextprotocol/sdk` and `googleapis` following strict least-privilege OAuth scopes, explicit tool behavior annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`), and safe error sanitization.

---

## Suite Packages

The repository is organized as an `npm workspaces` monorepo under `packages/`:

| Package | Service | Bin Executable | Tool Count | Primary Scopes | SKILL Guide |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `packages/gmail-mcp` | **Gmail** | `google-gmail-mcp` | 8 | `gmail.modify`, `gmail.settings.basic` | [`SKILL.md`](./packages/gmail-mcp/SKILL.md) |
| `packages/calendar-mcp` | **Calendar** | `google-calendar-mcp` | 6 | `calendar.events`, `calendar.readonly` | [`SKILL.md`](./packages/calendar-mcp/SKILL.md) |
| `packages/drive-mcp` | **Drive** | `google-drive-mcp` | 6 | `drive` | [`SKILL.md`](./packages/drive-mcp/SKILL.md) |
| `packages/docs-mcp` | **Docs** | `google-docs-mcp` | 4 | `documents` | [`SKILL.md`](./packages/docs-mcp/SKILL.md) |
| `packages/sheets-mcp` | **Sheets** | `google-sheets-mcp` | 6 | `spreadsheets` | [`SKILL.md`](./packages/sheets-mcp/SKILL.md) |
| `packages/tasks-mcp` | **Tasks** | `google-tasks-mcp` | 8 | `tasks`, `tasks.readonly`, `calendar.events` | [`SKILL.md`](./packages/tasks-mcp/SKILL.md) |
| `packages/notes-mcp` | **Notes** *(Workspace)* | `google-notes-mcp` | 5 | `keep`, `keep.readonly` (Workspace only) | [`SKILL.md`](./packages/notes-mcp/SKILL.md) |
| `packages/shared` | **Shared** | *(library)* | — | Unified OAuth loopback & credentials | [`README.md`](./packages/shared/README.md) |

---

## Tool Reference (43 Total Tools)

### 1. Gmail (`google-gmail-mcp`)
- `gmail_inbox_summary`: Read inbox counts and category distribution.
- `gmail_list_filters`: List active server-side Google filter rules.
- `gmail_search_and_sort`: Client-side multi-attribute sort (date, size, sender, importance).
- `gmail_sync_taxonomy_labels`: Idempotent setup for structured taxonomy labels.
- `gmail_batch_triage`: High-throughput batch label modification (up to 1,000 messages).
- `gmail_create_filter`: Registers persistent incoming filter rules with Skip Inbox enforcement.
- `gmail_delete_filter`: Deletes a server-side filter rule by ID.
- `gmail_storage_audit`: Scans for heavy messages exceeding size threshold.

### 2. Calendar (`google-calendar-mcp`)
- `calendar_list_calendars`: Lists user's accessible primary and secondary calendars.
- `calendar_list_events`: Queries calendar events by time window or keyword.
- `calendar_get_event`: Retrieves complete event details by event ID.
- `calendar_create_event`: Creates new calendar events with attendees and location.
- `calendar_update_event`: Modifies summary, time bounds, or description of existing events.
- `calendar_delete_event`: Deletes an event by event ID.

### 3. Drive (`google-drive-mcp`)
- `drive_list_files`: Searches and lists files matching query expressions.
- `drive_get_file_metadata`: Retrieves complete metadata (size, MIME type, links, owners).
- `drive_read_file_content`: Reads file text or exports Docs/Sheets to plain text or CSV.
- `drive_create_file`: Creates a file or folder in Google Drive.
- `drive_move_file`: Moves files between parent folders.
- `drive_delete_file`: Moves files to Trash or deletes permanently.

### 4. Docs (`google-docs-mcp`)
- `docs_get_document`: Retrieves title, plain text body (paragraphs and nested tables), revision ID, and structure.
- `docs_create_document`: Creates a new Google Document with optional initial content.
- `docs_insert_text`: Inserts text at a specific character index in a document.
- `docs_replace_text`: Replaces all occurrences of a target string across the document.

### 5. Sheets (`google-sheets-mcp`)
- `sheets_get_spreadsheet`: Inspects spreadsheet metadata, sheet tabs, dimensions, and named ranges.
- `sheets_read_values`: Reads 2D table of values from specified A1 notation range.
- `sheets_create_spreadsheet`: Creates a new Google Spreadsheet with custom sheet tabs.
- `sheets_update_values`: Overwrites cell values in a specified range.
- `sheets_append_values`: Appends rows of values after existing data tables.
- `sheets_clear_values`: Clears cell values within specified range.

### 6. Tasks (`google-tasks-mcp`)
- `tasks_list_tasklists`: Lists user's task lists with IDs and titles.
- `tasks_list_tasks`: Lists tasks within a task list, with completion and due date filters.
- `tasks_get_task`: Retrieves complete details for a specific task.
- `tasks_create_task`: Creates a new task with title, notes, and RFC 3339 due date.
- `tasks_update_task`: Updates task title, notes, status (`needsAction` / `completed`), or due date.
- `tasks_delete_task`: Permanently deletes a task by ID.
- `tasks_create_from_calendar_event`: Cross-service tool linking a Calendar event to a new Task.
- `tasks_sync_due_to_calendar`: Cross-service tool scheduling a Calendar reminder event from a Task due date.

### 7. Notes (`google-notes-mcp`)
- `notes_list_notes`: Lists Google Keep notes with title and timestamps.
- `notes_get_note`: Retrieves complete note details and body text by resource name.
- `notes_create_note`: Creates a new text note in Google Keep.
- `notes_delete_note`: Permanently deletes a note by resource name.
- `notes_search_notes`: Searches notes matching query terms in title, body text, or checklist items.

---

## Authentication & Setup

> **Prerequisites:** Node.js `>= 22.0.0` (aligned with `googleapis@^190.0.0` and `google-auth-library`).

### 1. Google Cloud OAuth Keys
1. Go to [Google Cloud Console](https://console.cloud.google.com/).
2. Enable the required APIs: **Gmail API**, **Google Calendar API**, **Google Drive API**, **Google Docs API**, **Google Sheets API**, **Google Tasks API**, and **Google Keep API**.
3. Create an **OAuth 2.0 Client ID** (Application type: `Desktop app` or `Web application` with redirect URI `http://localhost:3000/oauth2callback`).
4. Download the client secrets JSON and save it as `./gcp-oauth.keys.json` in the project root, or in `~/.google-mcp/gcp-oauth.keys.json` (or `~/.gmail-mcp/gcp-oauth.keys.json`).

### 2. Authorization
Run the interactive loopback flow to authorize the suite for consumer accounts:
```bash
npm run auth
```
This requests consent for all 6 consumer-accessible Google services: Gmail, Calendar, Drive, Docs, Sheets, and Tasks.

Or authorize individual services (from the monorepo or via `npx -y google-<service>-mcp auth`):
```bash
npm run auth:gmail
npm run auth:calendar
npm run auth:drive
npm run auth:docs
npm run auth:sheets
npm run auth:tasks
```

Tokens are saved securely with `0600` permissions in `~/.google-mcp/credentials.json` (or `~/.gmail-mcp/credentials.json`).

> [!NOTE]
> All services share one `~/.google-mcp/credentials.json` token file, and Google Desktop OAuth does not combine scopes across separate authorization runs. Use `npm run auth` to authorize all 6 consumer services together; running `npm run auth:<service>` writes a single-service token that replaces the previously stored scopes.

> [!IMPORTANT]
> **Google Notes (`google-notes-mcp`) & Workspace Accounts**:
> The Google Keep API is restricted to Google Workspace accounts (requiring service accounts or domain-wide delegation) and cannot be granted to personal `@gmail.com` accounts. To prevent `Error 400: invalid_scope` on consumer accounts, Notes scopes are excluded from `npm run auth`. If you are using a Workspace domain, authorize Notes separately via:
> ```bash
> npm run auth:notes
> ```

> [!NOTE]
> If upgrading from single-package `google-gmail-mcp` v1.0.1, run `npm run auth` to re-consent for the new Calendar, Drive, Docs, Sheets, and Tasks scopes, and move your personal `config/rules.local.json` and `config/purge.local.json` (especially custom purge whitelists) into `packages/gmail-mcp/config/` (legacy root `config/*.local.json` is kept as a backward-compatible fallback).

---

## MCP Client Configuration

Connect the suite servers to your favorite MCP clients (Claude Code, Cursor, Copilot):

```json
{
  "mcpServers": {
    "gmail": {
      "command": "npx",
      "args": ["-y", "google-gmail-mcp"]
    },
    "calendar": {
      "command": "npx",
      "args": ["-y", "google-calendar-mcp"]
    },
    "drive": {
      "command": "npx",
      "args": ["-y", "google-drive-mcp"]
    },
    "docs": {
      "command": "npx",
      "args": ["-y", "google-docs-mcp"]
    },
    "sheets": {
      "command": "npx",
      "args": ["-y", "google-sheets-mcp"]
    },
    "tasks": {
      "command": "npx",
      "args": ["-y", "google-tasks-mcp"]
    },
    "notes": {
      "command": "npx",
      "args": ["-y", "google-notes-mcp"]
    }
  }
}
```

---

## CLI Commands & Scripts

All legacy `google-gmail-mcp` scripts run directly from the repository root:

| Command | Workspace | Description |
| :--- | :--- | :--- |
| `npm run typecheck` | All | Builds `@google-mcp/shared` and typechecks TypeScript across all workspaces (`tsc --noEmit`). |
| `npm test` | All | Runs offline unit tests across all workspaces without network calls. |
| `npm run build` | All | Builds all packages to their respective `dist/` directories. |
| `npm run auth` | Root | Interactive OAuth flow requesting consent for all 6 consumer suite services (excludes Keep). |
| `npm run auth:<service>` | Service | Authorize an individual service (`gmail`, `calendar`, `drive`, `docs`, `sheets`, `tasks`, or Workspace-only `notes`). |
| `npm run start` | Gmail | Starts `google-gmail-mcp` over Stdio transport. |
| `npm run start:<service>` | Service | Starts any MCP server over Stdio (`gmail`, `calendar`, `drive`, `docs`, `sheets`, `tasks`, `notes`). |
| `npm run mcp-hybrid` | Gmail | Runs Gmail MCP server directly via `tsx`. |
| `npm run audit` | Gmail | Read-only audit of inbox status and server-side filters. |
| `npm run sync-labels` | Gmail | Synchronizes recommended baseline taxonomy labels. |
| `npm run triage` | Gmail | Sample promotional batch triage sweep. |
| `npm run inbox-zero` | Gmail | Complete sweep to triage all incoming backlog to 0 messages. |
| `npm run sweep` | Gmail | Category-specific inbox sweeper (promotions, updates, social). |
| `npm run organize` | Gmail | Restructures labels and updates server-side filter rules. |
| `npm run reorder` | Gmail | Reorders and batch-triages incoming inbox. |
| `npm run storage` | Gmail | Scans for heavy messages exceeding size threshold. |
| `npm run purge` | Gmail | Safe dry-run storage purge engine (`-- --execute` to trash). |

---

## Security & Architectural Standards

1. **Strict ESM & TSDoc**: Every relative import ends in `.js`. Strict TypeScript is enforced without any implicit `any`. All exported APIs feature complete TSDoc.
2. **Granular Scopes**: Each MCP server only requests the minimum scopes required for its operations. Scopes are declared centrally in `@google-mcp/shared`.
3. **Explicit Annotations**: Every MCP tool defines `readOnlyHint`, `destructiveHint`, and `idempotentHint` matching its exact behavior.
4. **Error Sanitization & Hardened OAuth**: Errors returned to MCP clients pass through `formatSafeError()` to scrub bearer/OAuth tokens, JSON secrets, filesystem paths, `file://` URIs, and stack traces. Loopback OAuth enforces `0o600` credentials (`0o700` dirs), `crypto.timingSafeEqual()` CSRF `state`, shell-free HTTPS browser spawn, and `0` production vulnerabilities (`npm audit --omit=dev --audit-level=moderate`).
5. **Zero-Network Offline Tests**: Complete test suites execute offline using isolated subprocesses and mocked APIs.

---

## License

See [LICENSE](./LICENSE).
