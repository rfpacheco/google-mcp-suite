#!/usr/bin/env node
/**
 * Google Notes (Keep) Model Context Protocol (MCP) Server.
 *
 * Exposes 5 tools for listing, inspecting, creating, searching, and deleting
 * Google Keep notes over Stdio transport.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { keep_v1 } from 'googleapis';
import { z } from 'zod';
import { formatSafeError, ensureAuthenticated, type McpToolResponse } from '@google-mcp/shared';
import { getAuthenticatedNotesClient, runNotesAuth } from './client.js';

/**
 * Injectable dependencies for creating the Google Notes (Keep) MCP Server.
 * Allows unit tests to substitute mocked authentication and Keep API clients.
 */
export interface NotesMcpServerDependencies {
  /**
   * Verifies credentials exist and returns a sanitized MCP error response if missing.
   */
  ensureAuthenticated: () => McpToolResponse | null;

  /**
   * Returns an authenticated Google Keep API v1 client instance.
   */
  getAuthenticatedNotesClient: () => keep_v1.Keep;
}

/**
 * Normalizes note resource name to ensure the required `notes/` prefix.
 *
 * @param raw - The input name or identifier.
 * @returns Fully-qualified resource name starting with `notes/`.
 */
export function normalizeNoteName(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith('notes/') ? trimmed : `notes/${trimmed}`;
}

/**
 * Extracts searchable plain text from a Keep note body (text or checklist items).
 *
 * @param note - Keep note schema object.
 * @returns Flattened text content for search matching and preview snippets.
 */
function extractNoteBodyText(note: keep_v1.Schema$Note): string {
  if (note.body?.text?.text) {
    return note.body.text.text;
  }
  const items = note.body?.list?.listItems;
  if (Array.isArray(items) && items.length > 0) {
    return items
      .map((item) => item.text?.text || '')
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

/**
 * Creates and configures the Google Notes (Keep) MCP Server with all 5 tools.
 *
 * @param deps - Optional dependency overrides for offline testing.
 * @returns Configured McpServer instance ready for transport connection.
 */
export function createNotesMcpServer(
  deps: Partial<NotesMcpServerDependencies> = {}
): McpServer {
  const ensureAuth =
    deps.ensureAuthenticated ??
    (() => ensureAuthenticated('Notes', 'npx google-notes-mcp auth'));
  const getClient =
    deps.getAuthenticatedNotesClient ?? getAuthenticatedNotesClient;

  const server = new McpServer({
    name: 'google-notes-mcp',
    version: '1.1.0',
  });

  /**
   * Tool 1: notes_list_notes
   * Read-only. Lists user's Google Keep notes.
   */
  server.tool(
    'notes_list_notes',
    "Lists the authenticated user's Google Keep notes with title and metadata.",
    {
      pageSize: z.number().min(1).max(100).default(50).describe('Maximum number of notes to return'),
      filter: z.string().optional().describe('Filter string for querying notes (e.g. trashed=false)'),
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
        const notesClient = getClient();
        const res = await notesClient.notes.list({
          pageSize: args.pageSize,
          filter: args.filter,
        });

        const items = res.data.notes || [];
        const notes = items.map((n) => ({
          name: n.name,
          title: n.title || '(Untitled Note)',
          trashed: Boolean(n.trashed),
          createTime: n.createTime,
          updateTime: n.updateTime,
        }));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ count: notes.length, notes }, null, 2),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, 'listing notes');
      }
    }
  );

  /**
   * Tool 2: notes_get_note
   * Read-only. Retrieves full content and details of a single note.
   */
  server.tool(
    'notes_get_note',
    'Retrieves detailed content and properties for a specific note by resource name (e.g. "notes/12345").',
    {
      name: z.string().describe('Resource name or ID of the note (e.g. "notes/12345" or "12345")'),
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
        const notesClient = getClient();
        const formattedName = normalizeNoteName(args.name);
        const res = await notesClient.notes.get({
          name: formattedName,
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
        return formatSafeError(err, `getting note ${args.name}`);
      }
    }
  );

  /**
   * Tool 3: notes_create_note
   * Mutating (non-idempotent). Creates a new note in Google Keep.
   */
  server.tool(
    'notes_create_note',
    'Creates a new text note in Google Keep with a title and text body content.',
    {
      title: z.string().describe('Title of the note'),
      text: z.string().describe('Text body content of the note'),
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
        const notesClient = getClient();
        const res = await notesClient.notes.create({
          requestBody: {
            title: args.title,
            body: {
              text: {
                text: args.text,
              },
            },
          },
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'created',
                  name: res.data.name,
                  title: res.data.title,
                  createTime: res.data.createTime,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, 'creating note');
      }
    }
  );

  /**
   * Tool 4: notes_delete_note
   * Destructive (idempotent). Permanently deletes a note.
   */
  server.tool(
    'notes_delete_note',
    'Permanently deletes a note from Google Keep by resource name.',
    {
      name: z.string().describe('Resource name or ID of the note to delete (e.g. "notes/12345" or "12345")'),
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
        const notesClient = getClient();
        const formattedName = normalizeNoteName(args.name);
        await notesClient.notes.delete({
          name: formattedName,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'deleted',
                  name: formattedName,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `deleting note ${args.name}`);
      }
    }
  );

  /**
   * Tool 5: notes_search_notes
   * Read-only. Searches notes by query term matching title or body text.
   */
  server.tool(
    'notes_search_notes',
    'Searches through Google Keep notes by matching query terms across note titles and content text.',
    {
      query: z.string().describe('Search query string to match in note title or content'),
      maxResults: z.number().min(1).max(100).default(50).describe('Maximum matching notes to return'),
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
        const notesClient = getClient();
        const res = await notesClient.notes.list({
          pageSize: 100,
        });

        const items = res.data.notes || [];
        const lowerQuery = args.query.toLowerCase();

        const matched = items
          .filter((note) => {
            const titleMatch = (note.title || '').toLowerCase().includes(lowerQuery);
            const bodyMatch = extractNoteBodyText(note).toLowerCase().includes(lowerQuery);
            return titleMatch || bodyMatch;
          })
          .slice(0, args.maxResults)
          .map((n) => ({
            name: n.name,
            title: n.title || '(Untitled Note)',
            bodyPreview: extractNoteBodyText(n).slice(0, 160),
            createTime: n.createTime,
            updateTime: n.updateTime,
          }));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ query: args.query, count: matched.length, matches: matched }, null, 2),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `searching notes for "${args.query}"`);
      }
    }
  );

  return server;
}

/**
 * Initializes and starts the Google Notes MCP Server over Stdio.
 *
 * @param deps - Optional dependency overrides for offline testing.
 * @returns Promise that resolves once the server transport connects.
 */
export async function startNotesMcpServer(
  deps: Partial<NotesMcpServerDependencies> = {}
): Promise<void> {
  const server = createNotesMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

/**
 * Main entrypoint for Google Notes CLI command execution (`auth`, `--help`, or Stdio MCP server).
 *
 * @param argv - CLI arguments excluding node executable and script path.
 * @returns Promise that resolves when the requested CLI action completes.
 */
export async function runNotesCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  if (argv.includes('auth') || argv.includes('--auth')) {
    await runNotesAuth();
    return;
  }

  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`
google-notes-mcp - Stdio MCP Server for Google Keep (Google Workspace only)

Note: Google Keep API requires a Google Workspace enterprise account with
domain-wide delegation. Consumer @gmail.com accounts cannot grant Keep scopes.

Usage:
  google-notes-mcp               Start Stdio MCP server (default)
  google-notes-mcp auth          Run interactive OAuth authorization flow
  google-notes-mcp --help        Show this help message

Environment Variables:
  GOOGLE_OAUTH_PATH        Path to gcp-oauth.keys.json
  GOOGLE_CREDENTIALS_PATH  Path to credentials.json
  NOTES_AUTH_PORT          Custom loopback port for OAuth callback (default: 3006)
`);
    return;
  }

  await startNotesMcpServer();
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
  runNotesCli().catch((err: unknown) => {
    console.error('Fatal error starting Google Notes MCP Server:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
