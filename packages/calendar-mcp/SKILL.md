---
name: google-calendar-mcp
description: Use when the user asks to inspect calendars, search upcoming meetings, create calendar events, reschedule events, or manage Google Calendar entries via the google-calendar-mcp server.
---

# Google Calendar Playbook (`google-calendar-mcp`)

This skill teaches AI agents (Claude Code, Cursor, Copilot, and autonomous assistants) how and when to orchestrate the 6 coarse-grained tools provided by the `google-calendar-mcp` Stdio server.

---

## 1. Prerequisites & Environment Verification

Before calling Calendar tools, verify that the server is connected and authorized:

- **Server Executable**: `npx -y google-calendar-mcp`
- **One-Time OAuth Setup**: If an MCP tool returns an authentication error, advise the user to run:
  ```bash
  npx -y google-calendar-mcp auth
  ```
- **Optional Environment Variables**:
  - `GOOGLE_OAUTH_PATH`: Custom path to `gcp-oauth.keys.json`.
  - `GOOGLE_CREDENTIALS_PATH`: Custom path to user tokens (`credentials.json`).
  - `CALENDAR_AUTH_PORT`: Custom loopback port for the OAuth callback server (default: 3001).

---

## 2. Tool Reference (6 Coarse-Grained Tools)

| Tool Name | Type | Key Parameters | Description |
| :--- | :---: | :--- | :--- |
| `calendar_list_calendars` | Read | *(none)* | Lists accessible Google Calendars (primary and secondary) with IDs, summaries, and access roles. |
| `calendar_list_events` | Read | `calendarId` (default: "primary"), `timeMin`, `timeMax`, `q`, `maxResults` (default: 50) | Queries events within a calendar by date bounds or keyword query, ordered chronologically. |
| `calendar_get_event` | Read | `calendarId` (default: "primary"), `eventId` | Retrieves complete details (attendees, description, location, recurrence) for a specific event. |
| `calendar_create_event` | Mutate | `calendarId` (default: "primary"), `summary`, `start`, `end`, `description`, `location`, `attendees` | Schedules a new event with start/end timestamps (ISO 8601), meeting links, and invitees. |
| `calendar_update_event` | Destructive | `calendarId` (default: "primary"), `eventId`, `summary`, `start`, `end`, `description`, `location` | Overwrites properties of an existing event without altering unspecified fields. |
| `calendar_delete_event` | Destructive | `calendarId` (default: "primary"), `eventId` | Removes an event permanently from the specified calendar. |

---

## 3. Standard Agent Playbooks

### Playbook A: Agenda & Meeting Schedule Audit (Read-Only)
**When**: The user asks *"What is on my schedule today?"*, *"Do I have conflicts tomorrow afternoon?"*, or *"Show my meetings this week"*.

1. Determine ISO date boundaries:
   - For today: `timeMin = "YYYY-MM-DDT00:00:00Z"`, `timeMax = "YYYY-MM-DDT23:59:59Z"`.
2. Call `calendar_list_events` with `calendarId: "primary"`, `timeMin`, and `timeMax`.
3. Format chronological output showing meeting start time, title, duration, location, and conference link.

### Playbook B: Schedule a New Meeting
**When**: The user asks *"Schedule a sync with team@company.com on Friday at 2 PM"*.

1. **Step 1 (Conflict Check)**: Call `calendar_list_events` around the desired time slot to verify availability.
2. **Step 2 (Plan Confirmation)**: Confirm the proposed title, start/end time, and attendee list with the user.
3. **Step 3 (Execute)**: Call `calendar_create_event` with:
   - `summary`: Meeting title.
   - `start`: ISO 8601 timestamp (e.g. `2026-12-05T14:00:00Z`).
   - `end`: ISO 8601 timestamp (e.g. `2026-12-05T14:30:00Z`).
   - `attendees`: Array of attendee email strings.
4. **Step 4 (Report)**: Present the confirmed event details and `htmlLink`.

### Playbook C: Reschedule or Modify an Existing Meeting
**When**: The user asks *"Move my 3 PM review to 4 PM"* or *"Add conference room B to my next meeting"*.

1. Call `calendar_list_events` with `q: "review"` to find the target `eventId`.
2. Call `calendar_update_event` passing `eventId` and the updated `start` and `end` times.
3. Confirm the revised schedule with the user.

### Playbook D: Cancel / Delete an Event
**When**: The user asks *"Cancel my 1:1 on Thursday"*.

1. Call `calendar_list_events` to locate the event and retrieve its `eventId` and title.
2. Verify with the user before executing cancellation.
3. Call `calendar_delete_event` with `calendarId: "primary"` and `eventId`.
4. Report that the event was deleted.

---

## 4. Safety Guardrails & Operational Constraints

1. **Always Check Conflicts Before Creating**:
   - Query `calendar_list_events` for the target window before scheduling new meetings to avoid double-booking.
2. **ISO 8601 Timestamp Formatting**:
   - Always format `start` and `end` as full ISO strings (e.g. `2026-11-28T14:00:00Z`) or `YYYY-MM-DD` for all-day events.
3. **Confirm Destructive Updates & Deletions**:
   - `calendar_update_event` (`destructiveHint: true`) overwrites existing event fields, and `calendar_delete_event` (`destructiveHint: true`) deletes events permanently. Always confirm event details (title, time) with the user before calling them.
4. **Sanitized Error Output**:
   - Errors returned from Google Calendar never leak local file paths or OAuth tokens.
