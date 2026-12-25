/**
 * Google Calendar API Client and Authentication Provider.
 *
 * Configures the authenticated Google Calendar v3 API client using credentials
 * and least-privilege OAuth scopes resolved from @google-mcp/shared.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { google, calendar_v3 } from 'googleapis';
import {
  CALENDAR_SCOPES,
  getAuthenticatedOAuth2Client,
  runInteractiveAuth as runSharedInteractiveAuth,
} from '@google-mcp/shared';

/**
 * Executes interactive OAuth authorization specifically for Google Calendar scopes.
 *
 * @returns Promise that resolves upon successful authorization.
 */
export async function runCalendarAuth(): Promise<void> {
  return runSharedInteractiveAuth({
    scopes: CALENDAR_SCOPES,
    serviceName: 'Google Calendar MCP Server',
    portEnvVar: 'CALENDAR_AUTH_PORT',
    defaultPort: 3001,
    authCommand: 'npx google-calendar-mcp auth',
  });
}

/**
 * Returns an authenticated Google Calendar API v3 client instance.
 *
 * @throws Error if credentials or OAuth keys are missing.
 * @returns Authenticated Calendar client.
 */
export function getAuthenticatedCalendarClient(): calendar_v3.Calendar {
  const auth = getAuthenticatedOAuth2Client('Calendar', 'npx google-calendar-mcp auth');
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
  runCalendarAuth().catch((err: unknown) => {
    console.error('Calendar auth error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
