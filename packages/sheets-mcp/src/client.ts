/**
 * Google Sheets API Client and Authentication Provider.
 *
 * Configures the authenticated Google Sheets v4 API client using credentials
 * and least-privilege OAuth scopes resolved from @google-mcp/shared.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { google, sheets_v4 } from 'googleapis';
import {
  SHEETS_SCOPES,
  formatSafeError,
  getAuthenticatedOAuth2Client,
  runInteractiveAuth as runSharedInteractiveAuth,
} from '@google-mcp/shared';

/**
 * Executes interactive OAuth authorization specifically for Google Sheets scopes.
 *
 * @returns Promise that resolves upon successful authorization.
 */
export async function runSheetsAuth(): Promise<void> {
  return runSharedInteractiveAuth({
    scopes: SHEETS_SCOPES,
    serviceName: 'Google Sheets MCP Server',
    portEnvVar: 'SHEETS_AUTH_PORT',
    defaultPort: 3004,
    authCommand: 'npx google-sheets-mcp auth',
  });
}

/**
 * Returns an authenticated Google Sheets API v4 client instance.
 *
 * @throws Error if credentials or OAuth keys are missing.
 * @returns Authenticated Sheets client.
 */
export function getAuthenticatedSheetsClient(): sheets_v4.Sheets {
  const auth = getAuthenticatedOAuth2Client('Sheets', 'npx google-sheets-mcp auth');
  return google.sheets({ version: 'v4', auth });
}

/**
 * Checks whether this module was executed directly as the Node.js entrypoint (symlink-safe).
 *
 * @param moduleUrl - The `import.meta.url` of the module.
 * @param argvEntry - The CLI script path (`process.argv[1]`).
 * @returns True if this module is the active entrypoint.
 */
function isDirectExecution(moduleUrl: string, argvEntry: string | undefined = process.argv[1]): boolean {
  if (!argvEntry) {
    return false;
  }
  const modulePath = fileURLToPath(moduleUrl);
  try {
    return fs.realpathSync(modulePath) === fs.realpathSync(argvEntry);
  } catch {
    return path.resolve(modulePath) === path.resolve(argvEntry);
  }
}

// Allow direct CLI invocation with `tsx src/client.ts auth` or `tsx src/client.ts --auth`
if (isDirectExecution(import.meta.url) && (process.argv[2] === 'auth' || process.argv.includes('--auth'))) {
  runSheetsAuth()
    .then(() => {
      process.exit(0);
    })
    .catch((err: unknown) => {
      const safe = formatSafeError(err, 'running Sheets OAuth authentication');
      console.error(safe.content[0]?.text ?? 'Sheets authentication failed.');
      process.exit(1);
    });
}
