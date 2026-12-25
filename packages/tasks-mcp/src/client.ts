/**
 * Google Tasks and Calendar API Client and Authentication Provider.
 *
 * Configures authenticated Google Tasks v1 and Calendar v3 API clients using credentials
 * and least-privilege OAuth scopes resolved from @google-mcp/shared.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { google, tasks_v1, calendar_v3 } from 'googleapis';
import {
  TASKS_SCOPES,
  getAuthenticatedOAuth2Client,
  runInteractiveAuth as runSharedInteractiveAuth,
} from '@google-mcp/shared';

/**
 * Executes interactive OAuth authorization specifically for Google Tasks and Calendar scopes.
 *
 * @returns Promise that resolves upon successful authorization.
 */
export async function runTasksAuth(): Promise<void> {
  return runSharedInteractiveAuth({
    scopes: TASKS_SCOPES,
    serviceName: 'Google Tasks MCP Server',
    portEnvVar: 'TASKS_AUTH_PORT',
    defaultPort: 3005,
    authCommand: 'npx google-tasks-mcp auth',
  });
}

/**
 * Returns an authenticated Google Tasks API v1 client instance.
 *
 * @throws Error if credentials or OAuth keys are missing.
 * @returns Authenticated Tasks client.
 */
export function getAuthenticatedTasksClient(): tasks_v1.Tasks {
  const auth = getAuthenticatedOAuth2Client('Tasks', 'npx google-tasks-mcp auth');
  return google.tasks({ version: 'v1', auth });
}

/**
 * Returns an authenticated Google Calendar API v3 client instance for cross-service task operations.
 *
 * @throws Error if credentials or OAuth keys are missing.
 * @returns Authenticated Calendar client.
 */
export function getAuthenticatedCalendarClient(): calendar_v3.Calendar {
  const auth = getAuthenticatedOAuth2Client('Tasks', 'npx google-tasks-mcp auth');
  return google.calendar({ version: 'v3', auth });
}

/**
 * Checks whether this client module was invoked directly (resolving symlinks).
 * Prevents duplicate auth execution when imported by `server.ts`.
 *
 * @returns True if executed directly as a CLI entrypoint.
 */
function isDirectClientExecution(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === `file://${process.argv[1]}`;
  }
}

// Allow direct CLI invocation with `tsx src/client.ts --auth`
if (isDirectClientExecution() && (process.argv.includes('--auth') || process.argv[2] === 'auth')) {
  runTasksAuth().catch((err: unknown) => {
    console.error('Tasks auth error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
