/**
 * Google OAuth 2.0 Scopes for Google MCP Suite.
 *
 * Defines granular, least-privilege scope sets for each Google service in the suite.
 * All scopes are declared once here to ensure consistency and prevent scope duplication.
 *
 * @packageDocumentation
 */

/**
 * Scopes required by the Gmail MCP Server (`google-gmail-mcp`).
 * Covers email searching, sorting, batch triage, label management, and persistent filter creation.
 */
export const GMAIL_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.settings.basic',
] as const;

/**
 * Scopes required by the Calendar MCP Server (`google-calendar-mcp`).
 * Covers calendar discovery, event listing, event creation, modification, and deletion.
 */
export const CALENDAR_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
] as const;

/**
 * Scopes required by the Drive MCP Server (`google-drive-mcp`).
 * Covers file search, file creation/upload, reading contents, moving, and trash/deletion.
 */
export const DRIVE_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/drive',
] as const;

/**
 * Scopes required by the Docs MCP Server (`google-docs-mcp`).
 * Covers creating documents, reading content structure, text insertion, and find-and-replace.
 */
export const DOCS_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/documents',
] as const;

/**
 * Scopes required by the Sheets MCP Server (`google-sheets-mcp`).
 * Covers creating spreadsheets, reading cell values, updating ranges, and appending rows.
 */
export const SHEETS_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/spreadsheets',
] as const;

/**
 * Scopes required by the Tasks MCP Server (`google-tasks-mcp`).
 * Covers task lists, task management, and cross-service interaction with Google Calendar events.
 */
export const TASKS_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/tasks.readonly',
  'https://www.googleapis.com/auth/calendar.events',
] as const;

/**
 * Scopes required by the Notes MCP Server (`google-notes-mcp`).
 * Covers listing, creating, reading, and organizing Google Notes / Keep entries.
 */
export const NOTES_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/keep',
  'https://www.googleapis.com/auth/keep.readonly',
] as const;

/**
 * Combined scope set for the standard Google MCP Suite.
 * Contains all unique scopes across consumer-supported services:
 * Gmail, Calendar, Drive, Docs, Sheets, and Tasks.
 *
 * NOTE: Google Keep (Notes) scopes (NOTES_SCOPES) are intentionally excluded
 * from ALL_GOOGLE_SCOPES because the Google Keep API requires Google Workspace
 * enterprise accounts with domain-wide delegation and cannot be granted to
 * personal (@gmail.com) Google accounts. Keep scopes must be authorized
 * separately via `npm run auth:notes`.
 */
export const ALL_GOOGLE_SCOPES: readonly string[] = Array.from(
  new Set([
    ...GMAIL_SCOPES,
    ...CALENDAR_SCOPES,
    ...DRIVE_SCOPES,
    ...DOCS_SCOPES,
    ...SHEETS_SCOPES,
    ...TASKS_SCOPES,
  ])
);

/**
 * Supported Google MCP services.
 */
export type GoogleService = 'gmail' | 'calendar' | 'drive' | 'docs' | 'sheets' | 'tasks' | 'notes' | 'suite';

/**
 * Mapping of service identifiers to their canonical OAuth scope lists.
 */
export const SERVICE_SCOPES: Record<GoogleService, readonly string[]> = {
  gmail: GMAIL_SCOPES,
  calendar: CALENDAR_SCOPES,
  drive: DRIVE_SCOPES,
  docs: DOCS_SCOPES,
  sheets: SHEETS_SCOPES,
  tasks: TASKS_SCOPES,
  notes: NOTES_SCOPES,
  suite: ALL_GOOGLE_SCOPES,
};
