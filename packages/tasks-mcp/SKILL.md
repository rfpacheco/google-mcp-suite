---
name: google-tasks-mcp
description: Use when the user asks to manage Google Tasks, inspect task lists, create or update to-do items, link calendar events to tasks, or schedule task reminders onto Google Calendar via google-tasks-mcp.
---

# Google Tasks Playbook (`google-tasks-mcp`)

This skill teaches AI agents (Claude Code, Cursor, Copilot, and autonomous assistants) how and when to orchestrate the 8 coarse-grained tools provided by the `google-tasks-mcp` Stdio server, including its deep bidirectional integration with Google Calendar.

---

## 1. Prerequisites & Environment Verification

Before calling Tasks tools, verify that the server is connected and authorized:

- **Server Executable**: `npx -y google-tasks-mcp`
- **One-Time OAuth Setup**: If an MCP tool returns an authentication error, advise the user to run:
  ```bash
  npx -y google-tasks-mcp auth
  ```
- **Optional Environment Variables**:
  - `GOOGLE_OAUTH_PATH`: Custom path to `gcp-oauth.keys.json`.
  - `GOOGLE_CREDENTIALS_PATH`: Custom path to user tokens (`credentials.json`).
  - `TASKS_AUTH_PORT`: Custom loopback port for the OAuth callback server (default: 3005).

---

## 2. Tool Reference (8 Coarse-Grained Tools)

| Tool Name | Type | Key Parameters | Description |
| :--- | :---: | :--- | :--- |
| `tasks_list_tasklists` | Read | `maxResults` (default: 20) | Lists user's task lists with IDs, titles, and last update timestamps. |
| `tasks_list_tasks` | Read | `tasklist` (default: "@default"), `showCompleted`, `showHidden`, `dueMin`, `dueMax`, `maxResults` (default: 50) | Lists tasks within a task list, optionally filtering by completion status or due date range. |
| `tasks_get_task` | Read | `tasklist` (default: "@default"), `taskId` | Retrieves complete details (title, notes, due date, status, completion date) for a specific task. |
| `tasks_create_task` | Mutate | `tasklist` (default: "@default"), `title`, `notes`, `due` (RFC 3339 timestamp) | Creates a new task with title, notes, and optional due date. |
| `tasks_update_task` | Destructive | `tasklist` (default: "@default"), `taskId`, `title`, `notes`, `status` ("needsAction" \| "completed"), `due` | Overwrites attributes of an existing task or marks it completed. |
| `tasks_delete_task` | Destructive | `tasklist` (default: "@default"), `taskId` | Permanently deletes a task from the specified task list. |
| `tasks_create_from_calendar_event` | Mutate | `calendarId` (default: "primary"), `eventId`, `tasklist` (default: "@default") | Imports an existing Google Calendar event into Google Tasks, setting summary as title and start time as due date. |
| `tasks_sync_due_to_calendar` | Mutate | `tasklist` (default: "@default"), `taskId`, `calendarId` (default: "primary"), `durationMinutes` (default: 30) | Schedules a reminder event on Google Calendar for an existing task with a due timestamp. |

---

## 3. Standard Agent Playbooks

### Playbook A: Task List & Due Date Audit (Read-Only)
**When**: The user asks *"What tasks do I have due today?"*, *"Show my open tasks"*, or *"List my task lists"*.

1. Call `tasks_list_tasklists` to discover available task list IDs if working with non-default lists.
2. Call `tasks_list_tasks` with `tasklist: "@default"` and `showCompleted: false`.
3. If filtering by date, supply `dueMin` and `dueMax` in RFC 3339 timestamp format.
4. Format response listing title, due date, status, and notes.

### Playbook B: Create a New Task
**When**: The user asks *"Add a task to prepare Q4 budget report due next Monday"*.

1. Compute RFC 3339 timestamp for target due date.
2. Call `tasks_create_task` with:
   - `tasklist`: `"@default"` (or custom list ID).
   - `title`: `"Prepare Q4 budget report"`.
   - `due`: `"2026-12-07T09:00:00.000Z"`.
3. Report created task ID and due date confirmation to the user.

### Playbook C: Turn a Calendar Event into an Actionable Task
**When**: The user asks *"Turn my 'Product Review' meeting into a task"* or *"Create a task for event evt-123"*.

1. If event ID is not known, call `calendar_list_events` (from `google-calendar-mcp`) to locate the event.
2. Call `tasks_create_from_calendar_event` with:
   - `calendarId`: `"primary"`
   - `eventId`: `eventId`
   - `tasklist`: `"@default"`
3. The tool fetches the event details, extracts title, location, description, and sets the event start time as the task due date.
4. Report the created task details and link back to the user.

### Playbook D: Schedule Task Due Date onto Google Calendar
**When**: The user asks *"Put my task 'Write documentation' on my Google Calendar"*.

1. Call `tasks_list_tasks` or `tasks_get_task` to confirm the task has a `due` date.
2. Call `tasks_sync_due_to_calendar` with:
   - `taskId`: `taskId`
   - `calendarId`: `"primary"`
   - `durationMinutes`: 30
3. The tool schedules a calendar reminder block at the task's due timestamp with task notes in description.
4. Return the calendar event confirmation link.

### Playbook E: Complete or Update a Task
**When**: The user asks *"Mark the budget task as done"* or *"Postpone task due date to Friday"*.

1. Locate task using `tasks_list_tasks` with query or scan.
2. Call `tasks_update_task` with:
   - `taskId`: `taskId`
   - `status`: `"completed"` (to mark done) or `due`: updated ISO timestamp.
3. Confirm status update with the user.

---

## 4. Safety Guardrails & Operational Constraints

1. **Verify Due Dates**:
   - Google Tasks accepts RFC 3339 timestamps for due dates (e.g. `2026-11-28T00:00:00.000Z`).
2. **Calendar Sync Precondition & Non-Idempotency**:
   - `tasks_sync_due_to_calendar` requires a task with a valid `due` date. If the task has no due date, alert the user or set a due date before syncing.
   - `tasks_sync_due_to_calendar` is non-idempotent (`idempotentHint: false`): it inserts a new Google Calendar reminder event each time it is called. Check existing events first to avoid duplicates.
3. **Explicit Destructive Confirmation**:
   - `tasks_update_task` (`destructiveHint: true`) overwrites existing task fields, and `tasks_delete_task` (`destructiveHint: true`) permanently deletes tasks. Always confirm with the user before calling them.
4. **Sanitized Error Output**:
   - Error messages never expose local tokens, paths, or credentials.
