#!/usr/bin/env node
/**
 * Google Tasks Model Context Protocol (MCP) Server.
 *
 * Exposes 8 tools for managing Google Tasks, task lists, and bidirectional
 * synchronization with Google Calendar events over Stdio transport.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { tasks_v1, calendar_v3 } from 'googleapis';
import { z } from 'zod';
import { formatSafeError, ensureAuthenticated, type McpToolResponse } from '@google-mcp/shared';
import { getAuthenticatedTasksClient, getAuthenticatedCalendarClient, runTasksAuth } from './client.js';

/**
 * Injectable dependencies for creating the Google Tasks MCP Server.
 * Allows unit tests to substitute mocked authentication, Tasks, and Calendar API clients.
 */
export interface TasksMcpServerDependencies {
  /**
   * Verifies credentials exist and returns a sanitized MCP error response if missing.
   */
  ensureAuthenticated: () => McpToolResponse | null;

  /**
   * Returns an authenticated Google Tasks API v1 client instance.
   */
  getAuthenticatedTasksClient: () => tasks_v1.Tasks;

  /**
   * Returns an authenticated Google Calendar API v3 client instance.
   */
  getAuthenticatedCalendarClient: () => calendar_v3.Calendar;
}

/**
 * Creates and configures the Google Tasks MCP Server with all 8 tools.
 *
 * @param deps - Optional dependency overrides for offline testing.
 * @returns Configured McpServer instance ready for transport connection.
 */
export function createTasksMcpServer(
  deps: Partial<TasksMcpServerDependencies> = {}
): McpServer {
  const ensureAuth =
    deps.ensureAuthenticated ??
    (() => ensureAuthenticated('Tasks', 'npx google-tasks-mcp auth'));
  const getTasksClient =
    deps.getAuthenticatedTasksClient ?? getAuthenticatedTasksClient;
  const getCalendarClient =
    deps.getAuthenticatedCalendarClient ?? getAuthenticatedCalendarClient;

  const server = new McpServer({
    name: 'google-tasks-mcp',
    version: '1.1.0',
  });

  /**
   * Tool 1: tasks_list_tasklists
   * Read-only. Lists user's task lists.
   */
  server.tool(
    'tasks_list_tasklists',
    "Lists the authenticated user's Google Tasks task lists.",
    {
      maxResults: z.number().min(1).max(100).default(20).describe('Maximum number of task lists to return'),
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
        const tasksClient = getTasksClient();
        const res = await tasksClient.tasklists.list({
          maxResults: args.maxResults,
        });

        const items = res.data.items || [];
        const tasklists = items.map((tl) => ({
          id: tl.id,
          title: tl.title,
          updated: tl.updated,
        }));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ count: tasklists.length, tasklists }, null, 2),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, 'listing task lists');
      }
    }
  );

  /**
   * Tool 2: tasks_list_tasks
   * Read-only. Lists tasks within a specified task list.
   */
  server.tool(
    'tasks_list_tasks',
    'Lists tasks within a specified task list, optionally filtering by completion status or due date.',
    {
      tasklist: z.string().default('@default').describe('Task list identifier (default: "@default")'),
      showCompleted: z.boolean().default(false).describe('Whether to include completed tasks'),
      showHidden: z.boolean().default(false).describe('Whether to include hidden tasks'),
      dueMin: z.string().optional().describe('Lower bound for a task due date (RFC 3339 timestamp)'),
      dueMax: z.string().optional().describe('Upper bound for a task due date (RFC 3339 timestamp)'),
      maxResults: z.number().min(1).max(100).default(50).describe('Maximum number of tasks to return'),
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
        const tasksClient = getTasksClient();
        const res = await tasksClient.tasks.list({
          tasklist: args.tasklist,
          showCompleted: args.showCompleted,
          showHidden: args.showHidden,
          dueMin: args.dueMin,
          dueMax: args.dueMax,
          maxResults: args.maxResults,
        });

        const items = res.data.items || [];
        const tasks = items.map((t) => ({
          id: t.id,
          title: t.title || '(No Title)',
          status: t.status,
          due: t.due,
          notes: t.notes,
          updated: t.updated,
          completed: t.completed,
          parent: t.parent,
          links: t.links,
        }));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ tasklist: args.tasklist, count: tasks.length, tasks }, null, 2),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `listing tasks in list ${args.tasklist}`);
      }
    }
  );

  /**
   * Tool 3: tasks_get_task
   * Read-only. Retrieves full details for a single task.
   */
  server.tool(
    'tasks_get_task',
    'Retrieves detailed information for a specific task by ID from a task list.',
    {
      tasklist: z.string().default('@default').describe('Task list identifier (default: "@default")'),
      taskId: z.string().describe('Unique task identifier'),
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
        const tasksClient = getTasksClient();
        const res = await tasksClient.tasks.get({
          tasklist: args.tasklist,
          task: args.taskId,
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
        return formatSafeError(err, `getting task ${args.taskId}`);
      }
    }
  );

  /**
   * Tool 4: tasks_create_task
   * Mutating (non-idempotent). Creates a new task in a specified task list.
   */
  server.tool(
    'tasks_create_task',
    'Creates a new task in a specified Google Tasks list.',
    {
      tasklist: z.string().default('@default').describe('Task list identifier (default: "@default")'),
      title: z.string().describe('Title of the task'),
      notes: z.string().optional().describe('Additional notes or details for the task'),
      due: z.string().optional().describe('Due date in RFC 3339 format (e.g. 2026-11-28T00:00:00.000Z)'),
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
        const tasksClient = getTasksClient();
        const res = await tasksClient.tasks.insert({
          tasklist: args.tasklist,
          requestBody: {
            title: args.title,
            notes: args.notes,
            due: args.due,
            status: 'needsAction',
          },
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'created',
                  taskId: res.data.id,
                  tasklist: args.tasklist,
                  title: res.data.title,
                  due: res.data.due,
                  notes: res.data.notes,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, 'creating task');
      }
    }
  );

  /**
   * Tool 5: tasks_update_task
   * Destructive (idempotent). Overwrites attributes of an existing task.
   */
  server.tool(
    'tasks_update_task',
    'Updates properties (title, notes, status, due date) of an existing task.',
    {
      tasklist: z.string().default('@default').describe('Task list identifier (default: "@default")'),
      taskId: z.string().describe('Unique task identifier to update'),
      title: z.string().optional().describe('Updated task title'),
      notes: z.string().optional().describe('Updated task notes'),
      status: z.enum(['needsAction', 'completed']).optional().describe('Task status: needsAction or completed'),
      due: z.string().optional().describe('Updated due date in RFC 3339 format'),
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
        const tasksClient = getTasksClient();
        const patchBody: tasks_v1.Schema$Task = {};
        if (args.title !== undefined) patchBody.title = args.title;
        if (args.notes !== undefined) patchBody.notes = args.notes;
        if (args.status !== undefined) patchBody.status = args.status;
        if (args.due !== undefined) patchBody.due = args.due;

        const res = await tasksClient.tasks.patch({
          tasklist: args.tasklist,
          task: args.taskId,
          requestBody: patchBody,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'updated',
                  taskId: res.data.id,
                  tasklist: args.tasklist,
                  title: res.data.title,
                  taskStatus: res.data.status,
                  due: res.data.due,
                  completed: res.data.completed,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `updating task ${args.taskId}`);
      }
    }
  );

  /**
   * Tool 6: tasks_delete_task
   * Destructive (idempotent). Permanently deletes a task.
   */
  server.tool(
    'tasks_delete_task',
    'Permanently deletes a task from a task list.',
    {
      tasklist: z.string().default('@default').describe('Task list identifier (default: "@default")'),
      taskId: z.string().describe('Unique task identifier to delete'),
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
        const tasksClient = getTasksClient();
        await tasksClient.tasks.delete({
          tasklist: args.tasklist,
          task: args.taskId,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'deleted',
                  tasklist: args.tasklist,
                  taskId: args.taskId,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `deleting task ${args.taskId}`);
      }
    }
  );

  /**
   * Tool 7: tasks_create_from_calendar_event
   * Mutating (non-idempotent). Cross-service operation creating a Task linked to a Calendar Event.
   */
  server.tool(
    'tasks_create_from_calendar_event',
    'Creates a Google Task linked to an existing Google Calendar event, populating task title, notes, and due date.',
    {
      calendarId: z.string().default('primary').describe('Calendar identifier containing the event'),
      eventId: z.string().describe('Unique identifier of the calendar event to link from'),
      tasklist: z.string().default('@default').describe('Target task list identifier (default: "@default")'),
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
        const calendar = getCalendarClient();
        const eventRes = await calendar.events.get({
          calendarId: args.calendarId,
          eventId: args.eventId,
        });

        const event = eventRes.data;
        const eventSummary = event.summary || '(Untitled Calendar Event)';
        const startRaw = event.start?.dateTime || event.start?.date;
        const parsedDue = startRaw ? new Date(startRaw) : null;
        const due = parsedDue && !Number.isNaN(parsedDue.getTime()) ? parsedDue.toISOString() : undefined;

        const notesParts = [
          `Linked from Calendar Event: ${eventSummary}`,
          event.location ? `Location: ${event.location}` : null,
          event.htmlLink ? `Link: ${event.htmlLink}` : null,
          event.description ? `\nDescription:\n${event.description}` : null,
        ].filter(Boolean).join('\n');

        const tasksClient = getTasksClient();
        const taskRes = await tasksClient.tasks.insert({
          tasklist: args.tasklist,
          requestBody: {
            title: eventSummary,
            notes: notesParts,
            due,
            status: 'needsAction',
          },
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'created_from_calendar_event',
                  taskId: taskRes.data.id,
                  tasklist: args.tasklist,
                  title: taskRes.data.title,
                  due: taskRes.data.due,
                  calendarId: args.calendarId,
                  eventId: args.eventId,
                  eventLink: event.htmlLink,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `creating task from calendar event ${args.eventId}`);
      }
    }
  );

  /**
   * Tool 8: tasks_sync_due_to_calendar
   * Mutating (non-idempotent). Schedules a new Calendar reminder event for a Task with a due date.
   */
  server.tool(
    'tasks_sync_due_to_calendar',
    'Schedules a reminder event on Google Calendar for an existing task with a due date.',
    {
      tasklist: z.string().default('@default').describe('Task list identifier (default: "@default")'),
      taskId: z.string().describe('Unique task identifier to schedule on calendar'),
      calendarId: z.string().default('primary').describe('Target calendar identifier (default: "primary")'),
      durationMinutes: z.number().min(5).max(480).default(30).describe('Event duration in minutes (default: 30)'),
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
        const tasksClient = getTasksClient();
        const taskRes = await tasksClient.tasks.get({
          tasklist: args.tasklist,
          task: args.taskId,
        });

        const task = taskRes.data;
        if (!task.due) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    isError: true,
                    error: `Task ${args.taskId} (${task.title || 'Untitled'}) does not have a due date set. Cannot schedule on calendar without a due timestamp.`,
                  },
                  null,
                  2
                ),
              },
            ],
            isError: true,
          };
        }

        const startDate = new Date(task.due);
        if (Number.isNaN(startDate.getTime())) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    isError: true,
                    error: `Task ${args.taskId} (${task.title || 'Untitled'}) has an invalid due date timestamp. Cannot schedule on calendar.`,
                  },
                  null,
                  2
                ),
              },
            ],
            isError: true,
          };
        }
        const endDate = new Date(startDate.getTime() + args.durationMinutes * 60 * 1000);

        const calendar = getCalendarClient();
        const eventRes = await calendar.events.insert({
          calendarId: args.calendarId,
          requestBody: {
            summary: `[Task] ${task.title || 'Untitled Task'}`,
            description: `Task reminder scheduled from Google Tasks.\nTask ID: ${task.id}\nTask List: ${args.tasklist}\n\nNotes:\n${task.notes || 'None'}`,
            start: { dateTime: startDate.toISOString() },
            end: { dateTime: endDate.toISOString() },
          },
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'synced_to_calendar',
                  taskId: task.id,
                  taskTitle: task.title,
                  calendarId: args.calendarId,
                  eventId: eventRes.data.id,
                  eventStart: eventRes.data.start?.dateTime,
                  eventEnd: eventRes.data.end?.dateTime,
                  htmlLink: eventRes.data.htmlLink,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `syncing task ${args.taskId} to calendar`);
      }
    }
  );

  return server;
}

/**
 * Initializes and starts the Google Tasks MCP Server over Stdio.
 *
 * @param deps - Optional dependency overrides for offline testing.
 * @returns Promise that resolves once the server transport connects.
 */
export async function startTasksMcpServer(
  deps: Partial<TasksMcpServerDependencies> = {}
): Promise<void> {
  const server = createTasksMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

/**
 * Main entrypoint for Google Tasks CLI command execution (`auth`, `--help`, or Stdio MCP server).
 *
 * @param argv - CLI arguments excluding node executable and script path.
 * @returns Promise that resolves when the requested CLI action completes.
 */
export async function runTasksCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  if (argv.includes('auth') || argv.includes('--auth')) {
    await runTasksAuth();
    return;
  }

  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`
google-tasks-mcp - Stdio MCP Server for Google Tasks & Calendar Integration

Usage:
  google-tasks-mcp               Start Stdio MCP server (default)
  google-tasks-mcp auth          Run interactive OAuth authorization flow
  google-tasks-mcp --help        Show this help message

Environment Variables:
  GOOGLE_OAUTH_PATH        Path to gcp-oauth.keys.json
  GOOGLE_CREDENTIALS_PATH  Path to credentials.json
  TASKS_AUTH_PORT          Custom loopback port for OAuth callback (default: 3005)
`);
    return;
  }

  await startTasksMcpServer();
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
  runTasksCli().catch((err: unknown) => {
    console.error('Fatal error starting Google Tasks MCP Server:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
