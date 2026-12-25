---
name: google-drive-mcp
description: Use when the user asks to search, read, create, organize, move, or delete files and folders in Google Drive via the google-drive-mcp server.
---

# Google Drive Playbook (`google-drive-mcp`)

This skill teaches AI agents (Claude Code, Cursor, Copilot, and autonomous assistants) how and when to orchestrate the 6 coarse-grained tools provided by the `google-drive-mcp` Stdio server.

---

## 1. Prerequisites & Environment Verification

Before calling Drive tools, verify that the server is connected and authorized:

- **Server Executable**: `npx -y google-drive-mcp`
- **One-Time OAuth Setup**: If an MCP tool returns an authentication error, advise the user to run:
  ```bash
  npx -y google-drive-mcp auth
  # or: npx -y google-drive-mcp --auth
  # or (from monorepo): npm --workspace google-drive-mcp run auth
  ```
- **OAuth Scope (`DRIVE_SCOPES` from `@google-mcp/shared`)**:
  - `https://www.googleapis.com/auth/drive`
- **Optional Environment Variables**:
  - `GOOGLE_OAUTH_PATH`: Custom path to `gcp-oauth.keys.json`.
  - `GOOGLE_CREDENTIALS_PATH`: Custom path to user tokens (`credentials.json`).
  - `DRIVE_AUTH_PORT`: Custom loopback port for the OAuth callback server (default: 3002).

---

## 2. Tool Reference (6 Coarse-Grained Tools)

| Tool Name | Annotations (`readOnly` / `destructive` / `idempotent` / `openWorld`) | Parameters | Description |
| :--- | :---: | :--- | :--- |
| `drive_list_files` | `true` / `false` / `true` / `true` | `q?`, `folderId?`, `pageSize?` (int 1–250, default: `50`), `orderBy?` (default: `"modifiedTime desc"`) | Searches and lists files in Google Drive with safe `folderId` literal escaping and grouped query precedence. |
| `drive_get_file_metadata` | `true` / `false` / `true` / `true` | `fileId` (required) | Retrieves detailed file metadata (size, MIME type, links, parents, ownership, sharing state). |
| `drive_read_file_content` | `true` / `false` / `true` / `true` | `fileId` (required), `mimeType?` | Reads raw text content or exports Google Workspace docs/sheets as plain text or CSV (`text/csv` default for Sheets, `text/plain` otherwise). |
| `drive_create_file` | `false` / `false` / `false` / `true` | `name` (required), `mimeType?` (default: `"text/plain"`), `content?`, `parentFolderId?` | Creates or uploads a file or folder (`application/vnd.google-apps.folder`) in Drive without creating external sharing permissions. |
| `drive_move_file` | `false` / `false` / `true` / `true` | `fileId` (required), `addParents` (required), `removeParents?` | Moves a file between folders by updating parent references (auto-detects current parents when omitted, excluding `addParents` for idempotency). |
| `drive_delete_file` | `false` / `true` / `true` / `true` | `fileId` (required), `permanent?` (default: `false`) | Moves a file or folder to Trash (default) or deletes it permanently when `permanent: true`. |

---

## 3. Standard Agent Playbooks

### Playbook A: Cloud File Search & Metadata Inspection
**When**: The user asks *"Find the latest marketing slides in Drive"* or *"Where is my quarterly budget file?"*.

1. Call `drive_list_files` with a targeted query (e.g. `q: "name contains 'marketing'"`) or folder boundary.
2. If further details are needed, call `drive_get_file_metadata` with the returned `fileId`.
3. Report the matching files with name, size, last modified date, and direct web link.

### Playbook B: Read Document or Export Spreadsheet
**When**: The user asks *"Read the notes from project-spec.txt in Drive"* or *"Export the data from my Drive sheet"*.

1. Call `drive_list_files` to resolve the `fileId`.
2. Call `drive_read_file_content` with `fileId`:
   - For Google Docs: `mimeType: "text/plain"`.
   - For Google Sheets: `mimeType: "text/csv"`.
3. Parse and present the extracted content to the user.

### Playbook C: Create File or Folder Hierarchy
**When**: The user asks *"Create a folder named Project Apollo in Drive and add a readme inside it"*.

1. **Step 1 (Create Folder)**: Call `drive_create_file` with:
   - `name: "Project Apollo"`
   - `mimeType: "application/vnd.google-apps.folder"`
2. **Step 2 (Save Folder ID)**: Extract the `fileId` of the created folder.
3. **Step 3 (Create File)**: Call `drive_create_file` with:
   - `name: "README.md"`
   - `content: "# Project Apollo\nInitial project documentation."`
   - `parentFolderId: <folderId>`
4. **Step 4 (Confirm)**: Report the created file and folder links to the user.

### Playbook D: File Organization & Cleanup
**When**: The user asks *"Move old reports to Archive"* or *"Clean up draft files"*.

1. Search files using `drive_list_files`.
2. To move: call `drive_move_file` with `fileId` and target `addParents`.
3. To delete: call `drive_delete_file` with `fileId` (defaults to safe Trashing).

---

## 4. Safety Guardrails & Operational Constraints

1. **Safe Trashing by Default**:
   - `drive_delete_file` defaults to `permanent: false` (moving items to Trash). Only set `permanent: true` when explicitly demanded by the user.
2. **No External Sharing by Default**:
   - `drive_create_file` never creates public or external sharing permissions.
3. **Query Literal Escaping**:
   - `drive_list_files` escapes backslashes and single quotes in `folderId` and wraps `q` in parentheses so operator precedence cannot escape the folder filter.
4. **Folder Discovery Before Move**:
   - Confirm target folder IDs using `drive_list_files` before invoking `drive_move_file`.
5. **Redacted Error Reporting**:
   - Errors returned from Google Drive pass through `formatSafeError` and never leak local file paths, stack traces, or OAuth tokens.
