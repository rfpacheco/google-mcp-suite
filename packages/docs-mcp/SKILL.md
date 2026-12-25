---
name: google-docs-mcp
description: Use when the user asks to read, inspect, create, append, edit, or perform find-and-replace in Google Docs via the google-docs-mcp server.
---

# Google Docs Playbook (`google-docs-mcp`)

This skill teaches AI agents (Claude Code, Cursor, Copilot, and autonomous assistants) how and when to orchestrate the 4 coarse-grained tools provided by the `google-docs-mcp` Stdio server.

---

## 1. Prerequisites & Environment Verification

Before calling Docs tools, verify that the server is connected and authorized:

- **Server Executable**: `npx -y google-docs-mcp`
- **One-Time OAuth Setup**: If an MCP tool returns an authentication error, advise the user to run:
  ```bash
  npx -y google-docs-mcp auth
  # or: npx -y google-docs-mcp --auth
  # or (from monorepo): npm --workspace google-docs-mcp run auth
  ```
- **OAuth Scope (`DOCS_SCOPES` from `@google-mcp/shared`)**:
  - `https://www.googleapis.com/auth/documents`
- **Optional Environment Variables**:
  - `GOOGLE_OAUTH_PATH`: Custom path to `gcp-oauth.keys.json`.
  - `GOOGLE_CREDENTIALS_PATH`: Custom path to user tokens (`credentials.json`).
  - `DOCS_AUTH_PORT`: Custom loopback port for the OAuth callback server (default: 3003).

---

## 2. Tool Reference (4 Coarse-Grained Tools)

| Tool Name | Annotations (`readOnly` / `destructive` / `idempotent` / `openWorld`) | Parameters | Description |
| :--- | :---: | :--- | :--- |
| `docs_get_document` | `true` / `false` / `true` / `true` | `documentId` (required) | Retrieves document title, plain text body (including paragraphs and nested tables), body length, and revision ID. |
| `docs_create_document` | `false` / `false` / `false` / `true` | `title` (required), `initialContent?` | Creates a new blank or pre-populated Google Document in Google Drive. |
| `docs_insert_text` | `false` / `false` / `false` / `true` | `documentId` (required), `text` (required, non-empty), `index?` (int >= 1, default: `1`) | Inserts text at a specified character index (default: `1` for beginning of document). |
| `docs_replace_text` | `false` / `true` / `false` / `true` | `documentId` (required), `targetText` (required), `replacementText` (required, empty string allowed), `matchCase?` (default: `true`) | Finds and replaces all occurrences of a target substring across the entire document. |

---

## 3. Standard Agent Playbooks

### Playbook A: Document Content Inspection (Read-Only)
**When**: The user asks *"What is inside my design spec doc?"* or *"Summarize the meeting notes doc"*.

1. Resolve the `documentId` (e.g. via `google-drive-mcp` search or from user URL).
2. Call `docs_get_document` with `documentId`.
3. Process the returned `plainText` and present the structured summary or analysis.

### Playbook B: Draft and Create a New Document
**When**: The user asks *"Create a project kickoff doc with an agenda"*.

1. Draft the initial content outline.
2. Call `docs_create_document` with:
   - `title`: e.g. `"Project Kickoff - Agenda"`
   - `initialContent`: Formatted outline text.
3. Report the created `documentId` and direct edit link (`documentUrl`).

### Playbook C: Prepend or Insert Content
**When**: The user asks *"Add action items to my meeting notes doc"*.

1. **To prepend safely (works on all docs)**: call `docs_insert_text` with `index: 1`.
2. **To insert at a specific position**: note that `docs_get_document`'s `bodyLength` counts extracted plain text (including nested table cells), **not** the Docs API's structural UTF-16 `endIndex`. When tables, headers, or section breaks are present, `bodyLength` will not match the true end of the document — do **not** pass `index: bodyLength` to append when tables may exist.
   - Instead, prefer replacing an explicit marker/placeholder (e.g. `{{ACTION_ITEMS}}`) via `docs_replace_text`, or only use a computed index after verifying the document contains plain paragraphs only.
3. Confirm the inserted character count or replaced occurrences.

### Playbook D: Template Placeholder Replacement
**When**: The user asks *"Update {{CLIENT_NAME}} and {{DATE}} in the contract template"*.

1. Call `docs_replace_text` with `targetText: "{{CLIENT_NAME}}"`, `replacementText: "Acme Corp"`.
2. Call `docs_replace_text` with `targetText: "{{DATE}}"`, `replacementText: "2026-11-28"`.
3. Report the number of occurrences updated for each placeholder.

---

## 4. Safety Guardrails & Operational Constraints

1. **Character Index Bounds**:
   - In Google Docs, index `1` represents the beginning of the body. Never pass index `0`.
   - `bodyLength` from `docs_get_document` is the length of extracted plain text (including tables), not the Docs API structural `endIndex`. Do not pass it blindly as an append index when tables exist.
2. **Destructive, Non-Idempotent Find-and-Replace**:
   - `docs_replace_text` is marked `destructiveHint: true` and `idempotentHint: false` because it overwrites or removes matching text document-wide (passing `""` deletes matches), and repeating a replacement whose `replacementText` contains `targetText` expands text on every call. Confirm broad replacements with the user and prefer specific placeholders (e.g. `{{VARIABLE}}`).
3. **Redacted Error Reporting**:
   - Errors returned from Google Docs pass through `formatSafeError` and never leak local file paths, stack traces, or OAuth tokens.
