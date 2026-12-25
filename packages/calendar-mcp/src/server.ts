#!/usr/bin/env node
/**
 * Google Calendar Model Context Protocol (MCP) Server.
 *
 * Exposes 6 coarse-grained tools for calendar discovery, event querying,
 * creation, updating, and deletion over Stdio transport.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { calendar_v3 } from 'googleapis';
import { z } from 'zod';
import { formatSafeError, ensureAuthenticated, type McpToolResponse } from '@google-mcp/shared';
import { getAuthenticatedCalendarClient, runCalendarAuth } from './client.js';

/**
 * Injectable dependencies for creating the Google Calendar MCP Server.
 * Allows unit tests to substitute mocked authentication and Calendar API clients.
 */
export interface CalendarMcpServerDependencies {
  /**
   * Verifies credentials exist and returns a sanitized MCP error response if missing.
   */
  ensureAuthenticated: () => McpToolResponse | null;

  /**
   * Returns an authenticated Google Calendar API v3 client instance.
   */
  getAuthenticatedCalendarClient: () => calendar_v3.Calendar;
}

/**
 * Creates and configures the Google Calendar MCP Server with all 6 tools.
 *
 * @param deps - Optional dependency overrides for offline testing.
 * @returns Configured McpServer instance ready for transport connection.
 */
export function createCalendarMcpServer(
  deps: Partial<CalendarMcpServerDependencies> = {}
): McpServer {
  const ensureAuth =
    deps.ensureAuthenticated ??
    (() => ensureAuthenticated('Calendar', 'npx google-calendar-mcp auth'));
  const getClient =
    deps.getAuthenticatedCalendarClient ?? getAuthenticatedCalendarClient;

  const server = new McpServer({
    name: 'google-calendar-mcp',
    version: '1.1.0',
  });

  /**
   * Tool 1: calendar_list_calendars
   * Read-only. Lists user's accessible Google Calendars.
   */
  server.tool(
    'calendar_list_calendars',
    "Lists the user's Google Calendars (primary and secondary) with their IDs, summaries, and access roles.",
    {},
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (): Promise<McpToolResponse> => {
      const authErr = ensureAuth();
      if (authErr) return authErr;

      try {
        const calendar = getClient();
        const res = await calendar.calendarList.list();
        const items = res.data.items || [];

        const calendars = items.map((c) => ({
          id: c.id,
          summary: c.summary,
          primary: Boolean(c.primary),
          timeZone: c.timeZone,
          accessRole: c.accessRole,
        }));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ count: calendars.length, calendars }, null, 2),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, 'listing calendars');
      }
    }
  );

  /**
   * Tool 2: calendar_list_events
   * Read-only. Queries events within a calendar by date range or keyword.
   */
  server.tool(
    'calendar_list_events',
    'Lists events from a Google Calendar within an optional time range or search query.',
    {
      calendarId: z.string().default('primary').describe('Calendar identifier (default: "primary")'),
      timeMin: z.string().optional().describe('Lower bound for an event end time (ISO 8601 string, e.g. 2026-11-28T00:00:00Z)'),
      timeMax: z.string().optional().describe('Upper bound for an event start time (ISO 8601 string)'),
      q: z.string().optional().describe('Free text search query terms to filter events'),
      maxResults: z.number().min(1).max(250).default(50).describe('Maximum number of events to return'),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = ensureAuth();
      if (authErr) return authErr;

      try {
        const calendar = getClient();
        const res = await calendar.events.list({
          calendarId: args.calendarId,
          timeMin: args.timeMin,
          timeMax: args.timeMax,
          q: args.q,
          maxResults: args.maxResults,
          singleEvents: true,
          orderBy: 'startTime',
        });

        const items = (res.data.items || []).map((e) => ({
          id: e.id,
          summary: e.summary || '(No Title)',
          start: e.start?.dateTime || e.start?.date,
          end: e.end?.dateTime || e.end?.date,
          location: e.location,
          status: e.status,
          htmlLink: e.htmlLink,
        }));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ calendarId: args.calendarId, count: items.length, events: items }, null, 2),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, 'listing calendar events');
      }
    }
  );

  /**
   * Tool 3: calendar_get_event
   * Read-only. Retrieves full details for a single calendar event.
   */
  server.tool(
    'calendar_get_event',
    'Retrieves detailed information for a specific calendar event by unique event ID.',
    {
      calendarId: z.string().default('primary').describe('Calendar identifier (default: "primary")'),
      eventId: z.string().describe('Unique identifier of the calendar event'),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = ensureAuth();
      if (authErr) return authErr;

      try {
        const calendar = getClient();
        const res = await calendar.events.get({
          calendarId: args.calendarId,
          eventId: args.eventId,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(res.data, null, 2),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `getting event ${args.eventId}`);
      }
    }
  );

  /**
   * Tool 4: calendar_create_event
   * Mutating (non-idempotent). Schedules a new event on a calendar.
   */
  server.tool(
    'calendar_create_event',
    'Creates a new calendar event with summary, time range, description, location, and optional attendees.',
    {
      calendarId: z.string().default('primary').describe('Calendar identifier (default: "primary")'),
      summary: z.string().describe('Title or summary of the event'),
      start: z.string().describe('Start time in ISO 8601 format (e.g. 2026-11-28T14:00:00Z) or YYYY-MM-DD for all-day'),
      end: z.string().describe('End time in ISO 8601 format (e.g. 2026-11-28T15:00:00Z) or YYYY-MM-DD for all-day'),
      description: z.string().optional().describe('Detailed description or agenda for the event'),
      location: z.string().optional().describe('Geographic location or meeting link URL'),
      attendees: z.array(z.string().email()).optional().describe('List of attendee email addresses'),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = ensureAuth();
      if (authErr) return authErr;

      try {
        const calendar = getClient();
        const isAllDay = !args.start.includes('T');

        const requestBody = {
          summary: args.summary,
          description: args.description,
          location: args.location,
          start: isAllDay ? { date: args.start } : { dateTime: args.start },
          end: isAllDay ? { date: args.end } : { dateTime: args.end },
          attendees: args.attendees ? args.attendees.map((email) => ({ email })) : undefined,
        };

        const res = await calendar.events.insert({
          calendarId: args.calendarId,
          requestBody,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'created',
                  eventId: res.data.id,
                  summary: res.data.summary,
                  start: res.data.start,
                  end: res.data.end,
                  htmlLink: res.data.htmlLink,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, 'creating calendar event');
      }
    }
  );

  /**
   * Tool 5: calendar_update_event
   * Destructive (idempotent). Overwrites attributes of an existing calendar event.
   */
  server.tool(
    'calendar_update_event',
    'Updates properties (summary, start, end, description, location) of an existing calendar event.',
    {
      calendarId: z.string().default('primary').describe('Calendar identifier (default: "primary")'),
      eventId: z.string().describe('Unique identifier of the event to update'),
      summary: z.string().optional().describe('Updated event title'),
      start: z.string().optional().describe('Updated start time in ISO 8601 format'),
      end: z.string().optional().describe('Updated end time in ISO 8601 format'),
      description: z.string().optional().describe('Updated event description'),
      location: z.string().optional().describe('Updated event location'),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = ensureAuth();
      if (authErr) return authErr;

      try {
        const calendar = getClient();
        const patchBody: calendar_v3.Schema$Event = {};
        if (args.summary !== undefined) patchBody.summary = args.summary;
        if (args.description !== undefined) patchBody.description = args.description;
        if (args.location !== undefined) patchBody.location = args.location;
        if (args.start !== undefined) {
          patchBody.start = args.start.includes('T') ? { dateTime: args.start } : { date: args.start };
        }
        if (args.end !== undefined) {
          patchBody.end = args.end.includes('T') ? { dateTime: args.end } : { date: args.end };
        }

        const res = await calendar.events.patch({
          calendarId: args.calendarId,
          eventId: args.eventId,
          requestBody: patchBody,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'updated',
                  eventId: res.data.id,
                  summary: res.data.summary,
                  start: res.data.start,
                  end: res.data.end,
                  htmlLink: res.data.htmlLink,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `updating event ${args.eventId}`);
      }
    }
  );

  /**
   * Tool 6: calendar_delete_event
   * Destructive (idempotent). Deletes an event from a calendar.
   */
  server.tool(
    'calendar_delete_event',
    'Deletes an event from a Google Calendar by event ID.',
    {
      calendarId: z.string().default('primary').describe('Calendar identifier (default: "primary")'),
      eventId: z.string().describe('Unique identifier of the event to delete'),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = ensureAuth();
      if (authErr) return authErr;

      try {
        const calendar = getClient();
        await calendar.events.delete({
          calendarId: args.calendarId,
          eventId: args.eventId,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'deleted',
                  calendarId: args.calendarId,
                  eventId: args.eventId,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `deleting event ${args.eventId}`);
      }
    }
  );

  return server;
}

/**
 * Initializes and starts the Google Calendar MCP Server over Stdio.
 *
 * @param deps - Optional dependency overrides for offline testing.
 * @returns Promise that resolves once the server transport connects.
 */
export async function startCalendarMcpServer(
  deps: Partial<CalendarMcpServerDependencies> = {}
): Promise<void> {
  const server = createCalendarMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

/**
 * Main entrypoint for Google Calendar CLI command execution (`auth`, `--help`, or Stdio MCP server).
 *
 * @param argv - CLI arguments excluding node executable and script path.
 * @returns Promise that resolves when the requested CLI action completes.
 */
export async function runCalendarCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  if (argv.includes('auth') || argv.includes('--auth')) {
    await runCalendarAuth();
    return;
  }

  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`
google-calendar-mcp - Stdio MCP Server for Google Calendar

Usage:
  google-calendar-mcp               Start Stdio MCP server (default)
  google-calendar-mcp auth          Run interactive OAuth authorization flow
  google-calendar-mcp --help        Show this help message

Environment Variables:
  GOOGLE_OAUTH_PATH        Path to gcp-oauth.keys.json
  GOOGLE_CREDENTIALS_PATH  Path to credentials.json
  CALENDAR_AUTH_PORT       Custom loopback port for OAuth callback (default: 3001)
`);
    return;
  }

  await startCalendarMcpServer();
}

/**
 * Determines whether the current module was executed directly as the CLI entrypoint.
 * Safely resolves symlinks (e.g. npx cache, node_modules/.bin shims, global npm links) via realpathSync.
 *
 * @returns True if executed directly as the CLI entrypoint.
 */
function isEntrypoint(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === `file://${process.argv[1]}`;
  }
}

// Auto-start server when executed directly as entrypoint
if (isEntrypoint()) {
  runCalendarCli().catch((err: unknown) => {
    console.error('Fatal error starting Google Calendar MCP Server:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
