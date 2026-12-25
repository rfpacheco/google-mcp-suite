#!/usr/bin/env node
/**
 * Canonical entrypoint for Google Gmail MCP Server.
 *
 * Re-exports and executes the hybrid MCP server implementation.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runGmailCli } from './mcp/hybrid-server.js';

export {
  createHybridMcpServer,
  startHybridMcpServer,
  runGmailCli,
  type GmailMcpServerDependencies,
} from './mcp/hybrid-server.js';

/**
 * Checks whether this canonical wrapper module was invoked directly (resolving symlinks).
 *
 * @returns True when executed directly as a CLI entrypoint.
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

if (isEntrypoint()) {
  runGmailCli().catch((err: unknown) => {
    console.error('Fatal MCP Server Error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
