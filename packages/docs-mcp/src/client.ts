/**
 * Google Docs API Client and Authentication Provider.
 *
 * Configures the authenticated Google Docs v1 API client using credentials
 * and least-privilege OAuth scopes resolved from @google-mcp/shared.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { google, docs_v1 } from 'googleapis';
import {
  DOCS_SCOPES,
  formatSafeError,
  getAuthenticatedOAuth2Client,
  runInteractiveAuth as runSharedInteractiveAuth,
} from '@google-mcp/shared';

/**
 * Executes interactive OAuth authorization specifically for Google Docs scopes.
 *
 * @returns Promise that resolves upon successful authorization.
 */
export async function runDocsAuth(): Promise<void> {
  return runSharedInteractiveAuth({
    scopes: DOCS_SCOPES,
    serviceName: 'Google Docs MCP Server',
    portEnvVar: 'DOCS_AUTH_PORT',
    defaultPort: 3003,
    authCommand: 'npx google-docs-mcp auth',
  });
}

/**
 * Returns an authenticated Google Docs API v1 client instance.
 *
 * @throws Error if credentials or OAuth keys are missing.
 * @returns Authenticated Docs client.
 */
export function getAuthenticatedDocsClient(): docs_v1.Docs {
  const auth = getAuthenticatedOAuth2Client('Docs', 'npx google-docs-mcp auth');
  return google.docs({ version: 'v1', auth });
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
  runDocsAuth()
    .then(() => {
      process.exit(0);
    })
    .catch((err: unknown) => {
      const safe = formatSafeError(err, 'running Docs OAuth authentication');
      console.error(safe.content[0]?.text ?? 'Docs authentication failed.');
      process.exit(1);
    });
}
