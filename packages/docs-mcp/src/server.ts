#!/usr/bin/env node
/**
 * Google Docs Model Context Protocol (MCP) Server.
 *
 * Exposes 4 coarse-grained tools for reading, creating, and modifying Google Documents
 * over Stdio transport.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { type docs_v1 } from 'googleapis';
import { z } from 'zod';
import { formatSafeError, ensureAuthenticated, type McpToolResponse } from '@google-mcp/shared';
import { getAuthenticatedDocsClient, runDocsAuth } from './client.js';

/**
 * Dependency injection hooks for unit-testing the Google Docs MCP server offline.
 */
export interface DocsMcpServerDeps {
  /** Overrides credential verification check. */
  ensureAuthenticated?: (serverTitle: string, authCommand?: string) => McpToolResponse | null;
  /** Overrides authenticated Google Docs API v1 client factory. */
  getDocsClient?: () => docs_v1.Docs;
}

/**
 * Extracts plain text recursively from Google Docs structural elements (paragraphs and table cells).
 *
 * @param content - Document body or table-cell structural elements.
 * @returns Combined plain text representation.
 */
export function extractTextFromDocument(content: readonly docs_v1.Schema$StructuralElement[]): string {
  let text = '';
  for (const element of content) {
    if (element.paragraph?.elements) {
      for (const elem of element.paragraph.elements) {
        if (elem.textRun?.content) {
          text += elem.textRun.content;
        }
      }
    }
    if (element.table?.tableRows) {
      for (const row of element.table.tableRows) {
        for (const cell of row.tableCells ?? []) {
          if (cell.content) {
            text += extractTextFromDocument(cell.content);
          }
        }
      }
    }
  }
  return text;
}

/**
 * Checks whether the current module is being executed directly as the Node.js entrypoint (symlink-safe).
 *
 * @param moduleUrl - `import.meta.url` of the module being checked.
 * @param argvEntry - Entry script path (`process.argv[1]`).
 * @returns True if this module is the active CLI entrypoint.
 */
export function isDirectExecution(moduleUrl: string, argvEntry: string | undefined = process.argv[1]): boolean {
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

/**
 * Determines whether CLI arguments request interactive OAuth setup rather than starting the MCP server.
 *
 * @param argv - Process argument vector (`process.argv`).
 * @returns True when invoked with `auth` subcommand or `--auth` flag.
 */
export function isAuthCliInvocation(argv: readonly string[] = process.argv): boolean {
  return argv[2] === 'auth' || argv.includes('--auth');
}

/**
 * Constructs a configured Google Docs MCP server instance with all 4 tools registered.
 *
 * @param deps - Optional dependency overrides for offline unit testing.
 * @returns Configured `McpServer` instance ready to connect to a transport.
 */
export function createDocsMcpServer(deps: DocsMcpServerDeps = {}): McpServer {
  const checkAuth = deps.ensureAuthenticated ?? ensureAuthenticated;
  const getDocsClient = deps.getDocsClient ?? getAuthenticatedDocsClient;

  const server = new McpServer({
    name: 'google-docs-mcp',
    version: '1.1.0',
  });

  /**
   * Tool 1: docs_get_document
   * Read-only. Retrieves document title, plain text body, body length, and revision ID.
   */
  server.tool(
    'docs_get_document',
    'Retrieves document title, plain text body, body length, and revision ID for a Google Doc by documentId.',
    {
      documentId: z.string().min(1).describe('Unique identifier of the Google Document'),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Docs', 'npx google-docs-mcp auth');
      if (authErr) return authErr;

      try {
        const docs = getDocsClient();
        const res = await docs.documents.get({
          documentId: args.documentId,
        });

        const bodyElements = res.data.body?.content ?? [];
        const plainText = extractTextFromDocument(bodyElements);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  documentId: res.data.documentId,
                  title: res.data.title,
                  revisionId: res.data.revisionId,
                  bodyLength: plainText.length,
                  plainText,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `getting document ${args.documentId}`);
      }
    }
  );

  /**
   * Tool 2: docs_create_document
   * Mutating (non-idempotent). Creates a new Google Document with optional initial content.
   */
  server.tool(
    'docs_create_document',
    'Creates a new blank or pre-populated Google Document in Google Drive.',
    {
      title: z.string().min(1).describe('Title of the document to create'),
      initialContent: z.string().optional().describe('Optional initial text to insert into the document'),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Docs', 'npx google-docs-mcp auth');
      if (authErr) return authErr;

      try {
        const docs = getDocsClient();
        const createRes = await docs.documents.create({
          requestBody: {
            title: args.title,
          },
        });

        const documentId = createRes.data.documentId;
        if (!documentId) {
          throw new Error('Google Docs API returned a created document without a documentId.');
        }

        if (args.initialContent) {
          await docs.documents.batchUpdate({
            documentId,
            requestBody: {
              requests: [
                {
                  insertText: {
                    location: { index: 1 },
                    text: args.initialContent,
                  },
                },
              ],
            },
          });
        }

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'created',
                  documentId,
                  title: createRes.data.title,
                  documentUrl: `https://docs.google.com/document/d/${documentId}/edit`,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `creating document "${args.title}"`);
      }
    }
  );

  /**
   * Tool 3: docs_insert_text
   * Mutating (non-idempotent). Inserts text at a given character position.
   */
  server.tool(
    'docs_insert_text',
    'Inserts text at a specified character index in an existing Google Document.',
    {
      documentId: z.string().min(1).describe('Unique identifier of the Google Document'),
      text: z.string().min(1).describe('Text string to insert into the document'),
      index: z.number().int().min(1).default(1).describe('Character index where text should be inserted (default: 1 for beginning)'),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Docs', 'npx google-docs-mcp auth');
      if (authErr) return authErr;

      try {
        const docs = getDocsClient();
        await docs.documents.batchUpdate({
          documentId: args.documentId,
          requestBody: {
            requests: [
              {
                insertText: {
                  location: { index: args.index },
                  text: args.text,
                },
              },
            ],
          },
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'inserted',
                  documentId: args.documentId,
                  insertedLength: args.text.length,
                  index: args.index,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `inserting text into document ${args.documentId}`);
      }
    }
  );

  /**
   * Tool 4: docs_replace_text
   * Destructive (non-idempotent). Overwrites or removes all matching occurrences across the document.
   */
  server.tool(
    'docs_replace_text',
    'Finds and replaces all occurrences of a target string across an entire Google Document.',
    {
      documentId: z.string().min(1).describe('Unique identifier of the Google Document'),
      targetText: z.string().min(1).describe('Target substring to search for and replace'),
      replacementText: z.string().describe('Replacement text string'),
      matchCase: z.boolean().default(true).describe('True to enforce case-sensitive matching (default: true)'),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Docs', 'npx google-docs-mcp auth');
      if (authErr) return authErr;

      try {
        const docs = getDocsClient();
        const res = await docs.documents.batchUpdate({
          documentId: args.documentId,
          requestBody: {
            requests: [
              {
                replaceAllText: {
                  containsText: {
                    text: args.targetText,
                    matchCase: args.matchCase,
                  },
                  replaceText: args.replacementText,
                },
              },
            ],
          },
        });

        const occurrences = res.data.replies?.[0]?.replaceAllText?.occurrencesChanged ?? 0;

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'replaced',
                  documentId: args.documentId,
                  occurrencesChanged: occurrences,
                  targetText: args.targetText,
                  replacementText: args.replacementText,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `replacing text in document ${args.documentId}`);
      }
    }
  );

  return server;
}

/**
 * Initializes and starts the Google Docs MCP Server over Stdio.
 *
 * @param deps - Optional dependency overrides for testing.
 * @returns Promise that resolves once the server transport connects.
 */
export async function startDocsMcpServer(deps?: DocsMcpServerDeps): Promise<void> {
  const server = createDocsMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Auto-start server or run OAuth setup when executed directly (symlink-safe for npx)
if (isDirectExecution(import.meta.url)) {
  if (isAuthCliInvocation(process.argv)) {
    runDocsAuth()
      .then(() => {
        process.exit(0);
      })
      .catch((err: unknown) => {
        const safe = formatSafeError(err, 'running Docs OAuth authentication');
        console.error(safe.content[0]?.text ?? 'Docs authentication failed.');
        process.exit(1);
      });
  } else {
    startDocsMcpServer().catch((err: unknown) => {
      const safe = formatSafeError(err, 'starting Google Docs MCP Server');
      console.error(safe.content[0]?.text ?? 'Fatal error starting Google Docs MCP Server.');
      process.exit(1);
    });
  }
}
