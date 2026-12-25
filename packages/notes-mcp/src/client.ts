/**
 * Google Keep (Notes) API Client and Authentication Provider.
 *
 * Configures authenticated Google Keep v1 API clients using credentials
 * and least-privilege OAuth scopes resolved from @google-mcp/shared.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { google, keep_v1 } from 'googleapis';
import {
  NOTES_SCOPES,
  getAuthenticatedOAuth2Client,
  runInteractiveAuth as runSharedInteractiveAuth,
} from '@google-mcp/shared';

/**
 * Executes interactive OAuth authorization specifically for Google Notes / Keep scopes.
 *
 * @returns Promise that resolves upon successful authorization.
 */
export async function runNotesAuth(): Promise<void> {
  return runSharedInteractiveAuth({
    scopes: NOTES_SCOPES,
    serviceName: 'Google Notes MCP Server',
    portEnvVar: 'NOTES_AUTH_PORT',
    defaultPort: 3006,
    authCommand: 'npx google-notes-mcp auth',
  });
}

/**
 * Returns an authenticated Google Keep API v1 client instance.
 *
 * @throws Error if credentials or OAuth keys are missing.
 * @returns Authenticated Keep client.
 */
export function getAuthenticatedNotesClient(): keep_v1.Keep {
  const auth = getAuthenticatedOAuth2Client('Notes', 'npx google-notes-mcp auth');
  return google.keep({ version: 'v1', auth });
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
  runNotesAuth().catch((err: unknown) => {
    console.error('Notes auth error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
