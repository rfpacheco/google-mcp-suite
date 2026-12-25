#!/usr/bin/env node
/**
 * Google Drive Model Context Protocol (MCP) Server.
 *
 * Exposes 6 coarse-grained tools for cloud storage search, file reading,
 * creation, organization, and deletion over Stdio transport.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { type drive_v3 } from 'googleapis';
import { z } from 'zod';
import { Readable } from 'node:stream';
import { formatSafeError, ensureAuthenticated, type McpToolResponse } from '@google-mcp/shared';
import { getAuthenticatedDriveClient, runDriveAuth } from './client.js';

/**
 * Dependency injection hooks for unit-testing the Google Drive MCP server offline.
 */
export interface DriveMcpServerDeps {
  /** Overrides credential verification check. */
  ensureAuthenticated?: (serverTitle: string, authCommand?: string) => McpToolResponse | null;
  /** Overrides authenticated Google Drive API v3 client factory. */
  getDriveClient?: () => drive_v3.Drive;
}

/**
 * Escapes backslashes and single quotes for safe interpolation into a Google Drive query string literal.
 *
 * @param value - Raw string value to embed inside single quotes in a Drive `q` expression.
 * @returns Escaped literal safe for Drive query syntax.
 */
export function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Builds a Google Drive `files.list` query string with safe `folderId` escaping and precedence grouping.
 *
 * @param q - Optional raw Google Drive search expression.
 * @param folderId - Optional parent folder ID to constrain results within.
 * @returns Combined Drive query expression.
 */
export function buildDriveListQuery(q?: string, folderId?: string): string {
  const baseQuery = q?.trim() ? q.trim() : 'trashed = false';
  if (folderId) {
    return `'${escapeDriveQueryLiteral(folderId)}' in parents and (${baseQuery})`;
  }
  return baseQuery;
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
 * Constructs a configured Google Drive MCP server instance with all 6 tools registered.
 *
 * @param deps - Optional dependency overrides for offline unit testing.
 * @returns Configured `McpServer` instance ready to connect to a transport.
 */
export function createDriveMcpServer(deps: DriveMcpServerDeps = {}): McpServer {
  const checkAuth = deps.ensureAuthenticated ?? ensureAuthenticated;
  const getDriveClient = deps.getDriveClient ?? getAuthenticatedDriveClient;

  const server = new McpServer({
    name: 'google-drive-mcp',
    version: '1.1.0',
  });

  /**
   * Tool 1: drive_list_files
   * Read-only. Searches and lists files matching structured criteria.
   */
  server.tool(
    'drive_list_files',
    'Searches and lists files in Google Drive with query filters (name, mimeType, folder, modified time).',
    {
      q: z.string().optional().describe('Google Drive search query expression (e.g. "name contains \'Q4 Report\'")'),
      folderId: z.string().optional().describe('Folder ID to restrict search within'),
      pageSize: z.number().int().min(1).max(250).default(50).describe('Maximum number of files to return'),
      orderBy: z.string().default('modifiedTime desc').describe('Sort order of results'),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Drive', 'npx google-drive-mcp auth');
      if (authErr) return authErr;

      try {
        const drive = getDriveClient();
        const query = buildDriveListQuery(args.q, args.folderId);

        const res = await drive.files.list({
          q: query,
          pageSize: args.pageSize,
          orderBy: args.orderBy,
          fields: 'files(id, name, mimeType, size, modifiedTime, webViewLink, parents)',
        });

        const files = (res.data.files || []).map((f) => {
          const parsedSize = f.size ? parseInt(f.size, 10) : NaN;
          return {
            id: f.id,
            name: f.name,
            mimeType: f.mimeType,
            size: Number.isFinite(parsedSize) ? `${(parsedSize / 1024).toFixed(1)} KB` : undefined,
            modifiedTime: f.modifiedTime,
            webViewLink: f.webViewLink,
            parents: f.parents,
          };
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ count: files.length, files }, null, 2),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, 'listing Drive files');
      }
    }
  );

  /**
   * Tool 2: drive_get_file_metadata
   * Read-only. Retrieves complete metadata for a specific file.
   */
  server.tool(
    'drive_get_file_metadata',
    'Retrieves detailed metadata (id, name, mimeType, size, webViewLink, parents, createdTime, modifiedTime) for a specific file.',
    {
      fileId: z.string().min(1).describe('Unique identifier of the file in Google Drive'),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Drive', 'npx google-drive-mcp auth');
      if (authErr) return authErr;

      try {
        const drive = getDriveClient();
        const res = await drive.files.get({
          fileId: args.fileId,
          fields: 'id, name, mimeType, description, size, createdTime, modifiedTime, webViewLink, webContentLink, parents, owners, shared',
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
        return formatSafeError(err, `getting metadata for file ${args.fileId}`);
      }
    }
  );

  /**
   * Tool 3: drive_read_file_content
   * Read-only. Reads text content or exports a Workspace document from Google Drive.
   */
  server.tool(
    'drive_read_file_content',
    'Reads text content or exports a Google Workspace document (Docs, Sheets, Slides) as plain text or CSV.',
    {
      fileId: z.string().min(1).describe('Unique identifier of the file to read'),
      mimeType: z.string().optional().describe('Target MIME type for Google Docs/Sheets export (e.g. "text/plain", "text/csv")'),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Drive', 'npx google-drive-mcp auth');
      if (authErr) return authErr;

      try {
        const drive = getDriveClient();
        const meta = await drive.files.get({
          fileId: args.fileId,
          fields: 'id, name, mimeType',
        });

        const isGoogleDoc = meta.data.mimeType?.startsWith('application/vnd.google-apps.');
        let content: string;

        if (isGoogleDoc) {
          const exportMime =
            args.mimeType ||
            (meta.data.mimeType === 'application/vnd.google-apps.spreadsheet'
              ? 'text/csv'
              : 'text/plain');

          const exportRes = await drive.files.export(
            {
              fileId: args.fileId,
              mimeType: exportMime,
            },
            { responseType: 'text' }
          );
          content = typeof exportRes.data === 'string' ? exportRes.data : JSON.stringify(exportRes.data);
        } else {
          const getRes = await drive.files.get(
            {
              fileId: args.fileId,
              alt: 'media',
            },
            { responseType: 'text' }
          );
          content = typeof getRes.data === 'string' ? getRes.data : JSON.stringify(getRes.data);
        }

        return {
          content: [
            {
              type: 'text',
              text: content,
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `reading content of file ${args.fileId}`);
      }
    }
  );

  /**
   * Tool 4: drive_create_file
   * Mutating (non-idempotent). Creates a new file or folder in Google Drive.
   */
  server.tool(
    'drive_create_file',
    'Creates or uploads a file or folder in Google Drive with specified name, content, and parent folder.',
    {
      name: z.string().min(1).describe('Name of the file or folder to create'),
      mimeType: z.string().default('text/plain').describe('MIME type (use "application/vnd.google-apps.folder" to create a folder)'),
      content: z.string().optional().describe('Text content of the file (omit when creating a folder)'),
      parentFolderId: z.string().optional().describe('Optional parent folder ID where the file should be created'),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Drive', 'npx google-drive-mcp auth');
      if (authErr) return authErr;

      try {
        const drive = getDriveClient();
        const requestBody: { name: string; mimeType: string; parents?: string[] } = {
          name: args.name,
          mimeType: args.mimeType,
        };
        if (args.parentFolderId) {
          requestBody.parents = [args.parentFolderId];
        }

        const media =
          args.content !== undefined
            ? {
                mimeType: args.mimeType,
                body: Readable.from([args.content]),
              }
            : undefined;

        const res = await drive.files.create({
          requestBody,
          media,
          fields: 'id, name, mimeType, webViewLink',
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'created',
                  fileId: res.data.id,
                  name: res.data.name,
                  mimeType: res.data.mimeType,
                  webViewLink: res.data.webViewLink,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `creating file "${args.name}"`);
      }
    }
  );

  /**
   * Tool 5: drive_move_file
   * Mutating (idempotent). Moves a file to another folder in Google Drive.
   */
  server.tool(
    'drive_move_file',
    'Moves a file between folders in Google Drive by updating its parent folder references.',
    {
      fileId: z.string().min(1).describe('Unique identifier of the file to move'),
      addParents: z.string().min(1).describe('Destination folder ID to add to file parents'),
      removeParents: z.string().optional().describe('Source folder ID to remove from file parents (omit to auto-detect current parents)'),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Drive', 'npx google-drive-mcp auth');
      if (authErr) return authErr;

      try {
        const drive = getDriveClient();
        let remove = args.removeParents;
        if (!remove) {
          const file = await drive.files.get({
            fileId: args.fileId,
            fields: 'parents',
          });
          remove = (file.data.parents || []).filter((p) => p !== args.addParents).join(',');
        }

        const updateParams: drive_v3.Params$Resource$Files$Update = {
          fileId: args.fileId,
          addParents: args.addParents,
          fields: 'id, name, parents',
        };
        if (remove) {
          updateParams.removeParents = remove;
        }

        const res = await drive.files.update(updateParams);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'moved',
                  fileId: res.data.id,
                  name: res.data.name,
                  parents: res.data.parents,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `moving file ${args.fileId}`);
      }
    }
  );

  /**
   * Tool 6: drive_delete_file
   * Destructive (idempotent). Trashes or permanently deletes a file or folder.
   */
  server.tool(
    'drive_delete_file',
    'Trashes or permanently deletes a file or folder from Google Drive by file ID.',
    {
      fileId: z.string().min(1).describe('Unique identifier of the file or folder to delete'),
      permanent: z.boolean().default(false).describe('True to delete permanently, false to move to Trash (default: false)'),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Drive', 'npx google-drive-mcp auth');
      if (authErr) return authErr;

      try {
        const drive = getDriveClient();
        if (args.permanent) {
          await drive.files.delete({ fileId: args.fileId });
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ status: 'permanently_deleted', fileId: args.fileId }, null, 2),
              },
            ],
          };
        } else {
          await drive.files.update({
            fileId: args.fileId,
            requestBody: { trashed: true },
          });
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ status: 'trashed', fileId: args.fileId }, null, 2),
              },
            ],
          };
        }
      } catch (err: unknown) {
        return formatSafeError(err, `deleting file ${args.fileId}`);
      }
    }
  );

  return server;
}

/**
 * Initializes and starts the Google Drive MCP Server over Stdio.
 *
 * @param deps - Optional dependency overrides for testing.
 * @returns Promise that resolves once the server transport connects.
 */
export async function startDriveMcpServer(deps?: DriveMcpServerDeps): Promise<void> {
  const server = createDriveMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Auto-start server or run OAuth setup when executed directly (symlink-safe for npx)
if (isDirectExecution(import.meta.url)) {
  if (isAuthCliInvocation(process.argv)) {
    runDriveAuth()
      .then(() => {
        process.exit(0);
      })
      .catch((err: unknown) => {
        const safe = formatSafeError(err, 'running Drive OAuth authentication');
        console.error(safe.content[0]?.text ?? 'Drive authentication failed.');
        process.exit(1);
      });
  } else {
    startDriveMcpServer().catch((err: unknown) => {
      const safe = formatSafeError(err, 'starting Google Drive MCP Server');
      console.error(safe.content[0]?.text ?? 'Fatal error starting Google Drive MCP Server.');
      process.exit(1);
    });
  }
}
