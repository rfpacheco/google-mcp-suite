---
name: google-sheets-mcp
description: Use when the user asks to inspect spreadsheets, read table rows, create sheets, update ranges, append data, or clear values in Google Sheets via the google-sheets-mcp server.
---

# Google Sheets Playbook (`google-sheets-mcp`)

This skill teaches AI agents (Claude Code, Cursor, Copilot, and autonomous assistants) how and when to orchestrate the 6 coarse-grained tools provided by the `google-sheets-mcp` Stdio server.

---

## 1. Prerequisites & Environment Verification

Before calling Sheets tools, verify that the server is connected and authorized:

- **Server Executable**: `npx -y google-sheets-mcp`
- **One-Time OAuth Setup**: If an MCP tool returns an authentication error, advise the user to run:
  ```bash
  npx -y google-sheets-mcp auth
  # or: npx -y google-sheets-mcp --auth
  # or (from monorepo): npm --workspace google-sheets-mcp run auth
  ```
- **OAuth Scope (`SHEETS_SCOPES` from `@google-mcp/shared`)**:
  - `https://www.googleapis.com/auth/spreadsheets`
- **Optional Environment Variables**:
  - `GOOGLE_OAUTH_PATH`: Custom path to `gcp-oauth.keys.json`.
  - `GOOGLE_CREDENTIALS_PATH`: Custom path to user tokens (`credentials.json`).
  - `SHEETS_AUTH_PORT`: Custom loopback port for the OAuth callback server (default: 3004).

---

## 2. Tool Reference (6 Coarse-Grained Tools)

| Tool Name | Annotations (`readOnly` / `destructive` / `idempotent` / `openWorld`) | Parameters | Description |
| :--- | :---: | :--- | :--- |
| `sheets_get_spreadsheet` | `true` / `false` / `true` / `true` | `spreadsheetId` (required) | Retrieves metadata, sheet tabs, grid properties, and named ranges for a Google Spreadsheet. |
| `sheets_read_values` | `true` / `false` / `true` / `true` | `spreadsheetId` (required), `range` (required), `valueRenderOption?` (`FORMATTED_VALUE` \| `UNFORMATTED_VALUE` \| `FORMULA`, default: `"FORMATTED_VALUE"`) | Reads cell values from a specified A1 notation range (e.g. `"Sheet1!A1:D10"`). |
| `sheets_create_spreadsheet` | `false` / `false` / `false` / `true` | `title` (required), `sheetNames?` (`string[]`) | Creates a new blank Google Spreadsheet with optional initial sheet tab titles. |
| `sheets_update_values` | `false` / `true` / `true` / `true` | `spreadsheetId` (required), `range` (required), `values` (required, 2D matrix), `valueInputOption?` (`USER_ENTERED` \| `RAW`, default: `"USER_ENTERED"`) | Updates or overwrites cell values in a specified range. |
| `sheets_append_values` | `false` / `false` / `false` / `true` | `spreadsheetId` (required), `range` (required), `values` (required, 2D matrix), `valueInputOption?` (`USER_ENTERED` \| `RAW`, default: `"USER_ENTERED"`) | Appends rows of values after the existing data table in a spreadsheet. |
| `sheets_clear_values` | `false` / `true` / `true` / `true` | `spreadsheetId` (required), `range` (required) | Clears all values from a specified cell range without deleting rows or columns. |

---

## 3. Standard Agent Playbooks

### Playbook A: Spreadsheet Inspection & Data Reading (Read-Only)
**When**: The user asks *"Check the values in the sales pipeline sheet"* or *"Show me the summary tab"*.

1. Call `sheets_get_spreadsheet` to identify sheet tab titles and grid boundaries.
2. Call `sheets_read_values` with the target range (e.g. `range: "Pipeline!A1:F50"`).
3. Present the structured tabular data or compute analytical summaries.

### Playbook B: Create a Structured Spreadsheet
**When**: The user asks *"Create a tracking sheet for Q1 milestones"*.

1. Call `sheets_create_spreadsheet` with:
   - `title`: `"Q1 Milestones Tracker"`
   - `sheetNames`: `["Overview", "Milestones", "Backlog"]`
2. Populate the header row by calling `sheets_update_values`:
   - `range`: `"Milestones!A1:D1"`
   - `values`: `[["ID", "Task", "Owner", "Due Date"]]`
3. Report the `spreadsheetId` and `spreadsheetUrl`.

### Playbook C: Append Rows to an Existing Table
**When**: The user asks *"Add three new expense receipts to my tracker"*.

1. Call `sheets_append_values` with:
   - `range`: `"Expenses!A1"`
   - `values`: `[["2026-11-28", "Lunch", "45.00", "Meals"], ["2026-11-28", "Taxi", "22.50", "Transport"]]`
   - `valueInputOption`: `"USER_ENTERED"`
2. Confirm the number of appended rows and updated cell range.

### Playbook D: Clear Outdated Data Range
**When**: The user asks *"Clear out the draft calculations in cells B10:E20"*.

1. Confirm the target range and spreadsheet with the user.
2. Call `sheets_clear_values` with `spreadsheetId` and `range: "Sheet1!B10:E20"`.
3. Confirm that the range was cleared.

---

## 4. Safety Guardrails & Operational Constraints

1. **Explicit A1 Range Notation**:
   - Always prefix ranges with tab names when multi-tab workbooks are involved (e.g. `'Q1 Data'!A1:D10`).
2. **Formula Parsing Safety**:
   - `USER_ENTERED` automatically evaluates formulas beginning with `=`. Use `RAW` if literal text strings starting with `=` should not be calculated.
3. **Overwrites & Safe Clear vs Delete**:
   - `sheets_update_values` is marked `destructiveHint: true` (and `idempotentHint: true`) because it overwrites existing cell values in the target range (writing `""` clears cells similarly to `sheets_clear_values`).
   - `sheets_clear_values` removes cell contents but preserves grid layout, formatting, and row heights.
4. **Redacted Error Reporting**:
   - Errors returned from Google Sheets pass through `formatSafeError` and never leak local file paths, stack traces, or OAuth tokens.
