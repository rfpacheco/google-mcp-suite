/**
 * Google Drive API Client and Authentication Provider.
 *
 * Configures the authenticated Google Drive v3 API client using credentials
 * and least-privilege OAuth scopes resolved from @google-mcp/shared.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { google, drive_v3 } from 'googleapis';
import {
  DRIVE_SCOPES,
  formatSafeError,
  getAuthenticatedOAuth2Client,
  runInteractiveAuth as runSharedInteractiveAuth,
} from '@google-mcp/shared';

/**
 * Executes interactive OAuth authorization specifically for Google Drive scopes.
 *
 * @returns Promise that resolves upon successful authorization.
 */
export async function runDriveAuth(): Promise<void> {
  return runSharedInteractiveAuth({
    scopes: DRIVE_SCOPES,
    serviceName: 'Google Drive MCP Server',
    portEnvVar: 'DRIVE_AUTH_PORT',
    defaultPort: 3002,
    authCommand: 'npx google-drive-mcp auth',
  });
}

/**
 * Returns an authenticated Google Drive API v3 client instance.
 *
 * @throws Error if credentials or OAuth keys are missing.
 * @returns Authenticated Drive client.
 */
export function getAuthenticatedDriveClient(): drive_v3.Drive {
  const auth = getAuthenticatedOAuth2Client('Drive', 'npx google-drive-mcp auth');
  return google.drive({ version: 'v3', auth });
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
  runDriveAuth()
    .then(() => {
      process.exit(0);
    })
    .catch((err: unknown) => {
      const safe = formatSafeError(err, 'running Drive OAuth authentication');
      console.error(safe.content[0]?.text ?? 'Drive authentication failed.');
      process.exit(1);
    });
}
