---
name: google-notes-mcp
description: Use when the user asks to inspect Google Keep notes, search note contents, create new notes, read note bodies, or delete notes via google-notes-mcp.
---

# Google Notes / Keep Playbook (`google-notes-mcp`)

This skill teaches AI agents (Claude Code, Cursor, Copilot, and autonomous assistants) how and when to orchestrate the 5 coarse-grained tools provided by the `google-notes-mcp` Stdio server.

---

## 1. Prerequisites & Environment Verification

> [!IMPORTANT]
> **Google Workspace Enterprise Requirement**:
> The Google Keep API (`keep.googleapis.com`) is only accessible to Google Workspace enterprise domains with service accounts or domain-wide delegation. Personal consumer Google accounts (`@gmail.com`) cannot grant `keep` scopes and will receive an `Error 400: invalid_scope` from Google. For this reason, `auth:notes` is kept strictly separate from the unified `npm run auth` command.

Before calling Notes tools, verify that the server is connected and authorized:

- **Server Executable**: `npx -y google-notes-mcp`
- **One-Time OAuth Setup**: If an MCP tool returns an authentication error, advise the user to run:
  ```bash
  npx -y google-notes-mcp auth
  ```
- **Optional Environment Variables**:
  - `GOOGLE_OAUTH_PATH`: Custom path to `gcp-oauth.keys.json`.
  - `GOOGLE_CREDENTIALS_PATH`: Custom path to user tokens (`credentials.json`).
  - `NOTES_AUTH_PORT`: Custom loopback port for the OAuth callback server (default: 3006).

---

## 2. Tool Reference (5 Coarse-Grained Tools)

| Tool Name | Type | Key Parameters | Description |
| :--- | :---: | :--- | :--- |
| `notes_list_notes` | Read | `pageSize` (default: 50), `filter` | Lists user's Google Keep notes with resource name, title, trashed state, and timestamps. |
| `notes_get_note` | Read | `name` (e.g. "notes/12345" or "12345") | Retrieves complete note content, text body, and metadata for a specific note. |
| `notes_create_note` | Mutate | `title`, `text` | Creates a new note in Google Keep with title and text body content. |
| `notes_delete_note` | Destructive | `name` (e.g. "notes/12345" or "12345") | Permanently removes a note from Google Keep. |
| `notes_search_notes` | Read | `query`, `maxResults` (default: 50) | Searches notes by matching search terms across note titles and body content. |

---

## 3. Standard Agent Playbooks

### Playbook A: Search and Browse Notes (Read-Only)
**When**: The user asks *"Find my notes about project alpha"*, *"What did I write down about meeting ideas?"*, or *"List my notes"*.

1. If searching for specific topics, call `notes_search_notes` with `query: "alpha"`.
2. If listing all recent notes, call `notes_list_notes` with `pageSize: 20`.
3. Format output showing note title, preview snippet, and resource name.

### Playbook B: Create a Note or Quick Memo
**When**: The user asks *"Save a note with title 'Ideas for Q1' and bullet points for features"*.

1. Confirm the title and body text structure.
2. Call `notes_create_note` with:
   - `title`: `"Ideas for Q1"`.
   - `text`: Formatted note text body.
3. Report created note name and confirmation to the user.

### Playbook C: Inspect Full Note Content
**When**: The user asks *"Read the full content of my 'Shopping List' note"*.

1. Call `notes_search_notes` or `notes_list_notes` to locate the target note's `name`.
2. Call `notes_get_note` with `name: noteName`.
3. Extract and display `body.text.text`, title, and last modified date.

### Playbook D: Delete a Note
**When**: The user asks *"Delete the note with ID 12345"*.

1. Call `notes_get_note` first to confirm title and content of the note being deleted.
2. Verify deletion with the user.
3. Call `notes_delete_note` with `name: noteName`.
4. Report that the note was removed.

---

## 4. Safety Guardrails & Operational Constraints

1. **Resource Name Normalization**:
   - The server automatically accepts both raw IDs (e.g. `"12345"`) and fully qualified resource names (e.g. `"notes/12345"`).
2. **Explicit Confirmation for Deletion**:
   - Always confirm the note title with the user before calling `notes_delete_note`.
3. **Sanitized Error Output**:
   - Error messages never expose local tokens, file paths, or credentials.
