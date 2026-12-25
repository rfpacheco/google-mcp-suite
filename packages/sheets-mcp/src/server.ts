#!/usr/bin/env node
/**
 * Google Sheets Model Context Protocol (MCP) Server.
 *
 * Exposes 6 coarse-grained tools for spreadsheet structure inspection,
 * cell value reading, writing, appending, and clearing over Stdio transport.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { type sheets_v4 } from 'googleapis';
import { z } from 'zod';
import { formatSafeError, ensureAuthenticated, type McpToolResponse } from '@google-mcp/shared';
import { getAuthenticatedSheetsClient, runSheetsAuth } from './client.js';

/**
 * Dependency injection hooks for unit-testing the Google Sheets MCP server offline.
 */
export interface SheetsMcpServerDeps {
  /** Overrides credential verification check. */
  ensureAuthenticated?: (serverTitle: string, authCommand?: string) => McpToolResponse | null;
  /** Overrides authenticated Google Sheets API v4 client factory. */
  getSheetsClient?: () => sheets_v4.Sheets;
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
 * Constructs a configured Google Sheets MCP server instance with all 6 tools registered.
 *
 * @param deps - Optional dependency overrides for offline unit testing.
 * @returns Configured `McpServer` instance ready to connect to a transport.
 */
export function createSheetsMcpServer(deps: SheetsMcpServerDeps = {}): McpServer {
  const checkAuth = deps.ensureAuthenticated ?? ensureAuthenticated;
  const getSheetsClient = deps.getSheetsClient ?? getAuthenticatedSheetsClient;

  const server = new McpServer({
    name: 'google-sheets-mcp',
    version: '1.1.0',
  });

  /**
   * Tool 1: sheets_get_spreadsheet
   * Read-only. Inspects spreadsheet title, sheet tabs, dimensions, and named ranges.
   */
  server.tool(
    'sheets_get_spreadsheet',
    'Retrieves metadata, sheet tabs, grid properties, and named ranges for a Google Spreadsheet by spreadsheetId.',
    {
      spreadsheetId: z.string().min(1).describe('Unique identifier of the Google Spreadsheet'),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Sheets', 'npx google-sheets-mcp auth');
      if (authErr) return authErr;

      try {
        const sheets = getSheetsClient();
        const res = await sheets.spreadsheets.get({
          spreadsheetId: args.spreadsheetId,
        });

        const sheetTabs = (res.data.sheets || []).map((s) => ({
          sheetId: s.properties?.sheetId,
          title: s.properties?.title,
          index: s.properties?.index,
          rowCount: s.properties?.gridProperties?.rowCount,
          columnCount: s.properties?.gridProperties?.columnCount,
        }));

        const namedRanges = (res.data.namedRanges || []).map((nr) => ({
          namedRangeId: nr.namedRangeId,
          name: nr.name,
          range: nr.range,
        }));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  spreadsheetId: res.data.spreadsheetId,
                  title: res.data.properties?.title,
                  locale: res.data.properties?.locale,
                  timeZone: res.data.properties?.timeZone,
                  sheetsCount: sheetTabs.length,
                  sheets: sheetTabs,
                  namedRanges,
                  spreadsheetUrl: res.data.spreadsheetUrl,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `getting spreadsheet ${args.spreadsheetId}`);
      }
    }
  );

  /**
   * Tool 2: sheets_read_values
   * Read-only. Reads rows and columns of cell values from a specified range.
   */
  server.tool(
    'sheets_read_values',
    'Reads cell values from a specified range (e.g. "Sheet1!A1:D10") in a Google Spreadsheet.',
    {
      spreadsheetId: z.string().min(1).describe('Unique identifier of the Google Spreadsheet'),
      range: z.string().min(1).describe('A1 notation range to read (e.g. "Sheet1!A1:D10" or "A1:Z")'),
      valueRenderOption: z
        .enum(['FORMATTED_VALUE', 'UNFORMATTED_VALUE', 'FORMULA'])
        .default('FORMATTED_VALUE')
        .describe('How values should be represented in the output (default: "FORMATTED_VALUE")'),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Sheets', 'npx google-sheets-mcp auth');
      if (authErr) return authErr;

      try {
        const sheets = getSheetsClient();
        const res = await sheets.spreadsheets.values.get({
          spreadsheetId: args.spreadsheetId,
          range: args.range,
          valueRenderOption: args.valueRenderOption,
        });

        const rows = res.data.values || [];

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  spreadsheetId: args.spreadsheetId,
                  range: res.data.range,
                  majorDimension: res.data.majorDimension,
                  rowCount: rows.length,
                  values: rows,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `reading values from ${args.range}`);
      }
    }
  );

  /**
   * Tool 3: sheets_create_spreadsheet
   * Mutating (non-idempotent). Creates a new Google Spreadsheet.
   */
  server.tool(
    'sheets_create_spreadsheet',
    'Creates a new blank Google Spreadsheet with a specified title and optional initial sheet tab names.',
    {
      title: z.string().min(1).describe('Title of the spreadsheet to create'),
      sheetNames: z.array(z.string()).optional().describe('Optional list of initial sheet tab titles'),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Sheets', 'npx google-sheets-mcp auth');
      if (authErr) return authErr;

      try {
        const sheets = getSheetsClient();
        const requestBody: { properties: { title: string }; sheets?: Array<{ properties: { title: string } }> } = {
          properties: { title: args.title },
        };

        if (args.sheetNames && args.sheetNames.length > 0) {
          requestBody.sheets = args.sheetNames.map((name) => ({ properties: { title: name } }));
        }

        const res = await sheets.spreadsheets.create({
          requestBody,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'created',
                  spreadsheetId: res.data.spreadsheetId,
                  title: res.data.properties?.title,
                  spreadsheetUrl: res.data.spreadsheetUrl,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `creating spreadsheet "${args.title}"`);
      }
    }
  );

  /**
   * Tool 4: sheets_update_values
   * Destructive (idempotent). Overwrites cells in a specified range with provided values.
   */
  server.tool(
    'sheets_update_values',
    'Updates or overwrites cell values in a specified range of a Google Spreadsheet.',
    {
      spreadsheetId: z.string().min(1).describe('Unique identifier of the Google Spreadsheet'),
      range: z.string().min(1).describe('A1 notation range to update (e.g. "Sheet1!A1:B2")'),
      values: z
        .array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
        .describe('Two-dimensional matrix of row data values to write'),
      valueInputOption: z
        .enum(['USER_ENTERED', 'RAW'])
        .default('USER_ENTERED')
        .describe('How the input data should be interpreted (USER_ENTERED parses formulas and numbers)'),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Sheets', 'npx google-sheets-mcp auth');
      if (authErr) return authErr;

      try {
        const sheets = getSheetsClient();
        const res = await sheets.spreadsheets.values.update({
          spreadsheetId: args.spreadsheetId,
          range: args.range,
          valueInputOption: args.valueInputOption,
          requestBody: {
            values: args.values,
          },
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'updated',
                  spreadsheetId: args.spreadsheetId,
                  updatedRange: res.data.updatedRange,
                  updatedRows: res.data.updatedRows,
                  updatedColumns: res.data.updatedColumns,
                  updatedCells: res.data.updatedCells,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `updating values in ${args.range}`);
      }
    }
  );

  /**
   * Tool 5: sheets_append_values
   * Mutating (non-idempotent). Appends rows to the end of a data table.
   */
  server.tool(
    'sheets_append_values',
    'Appends rows of values after the existing data table in a Google Spreadsheet.',
    {
      spreadsheetId: z.string().min(1).describe('Unique identifier of the Google Spreadsheet'),
      range: z.string().min(1).describe('A1 notation table range to append to (e.g. "Sheet1!A1")'),
      values: z
        .array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
        .describe('Two-dimensional matrix of row data values to append'),
      valueInputOption: z
        .enum(['USER_ENTERED', 'RAW'])
        .default('USER_ENTERED')
        .describe('How the input data should be interpreted (default: "USER_ENTERED")'),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Sheets', 'npx google-sheets-mcp auth');
      if (authErr) return authErr;

      try {
        const sheets = getSheetsClient();
        const res = await sheets.spreadsheets.values.append({
          spreadsheetId: args.spreadsheetId,
          range: args.range,
          valueInputOption: args.valueInputOption,
          requestBody: {
            values: args.values,
          },
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'appended',
                  spreadsheetId: args.spreadsheetId,
                  updatedRange: res.data.updates?.updatedRange,
                  updatedRows: res.data.updates?.updatedRows,
                  updatedCells: res.data.updates?.updatedCells,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `appending values to ${args.range}`);
      }
    }
  );

  /**
   * Tool 6: sheets_clear_values
   * Destructive (idempotent). Clears values from a cell range.
   */
  server.tool(
    'sheets_clear_values',
    'Clears all values from a specified range of cells in a Google Spreadsheet without deleting rows or columns.',
    {
      spreadsheetId: z.string().min(1).describe('Unique identifier of the Google Spreadsheet'),
      range: z.string().min(1).describe('A1 notation range to clear (e.g. "Sheet1!B2:D10")'),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    async (args): Promise<McpToolResponse> => {
      const authErr = checkAuth('Sheets', 'npx google-sheets-mcp auth');
      if (authErr) return authErr;

      try {
        const sheets = getSheetsClient();
        const res = await sheets.spreadsheets.values.clear({
          spreadsheetId: args.spreadsheetId,
          range: args.range,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'cleared',
                  spreadsheetId: args.spreadsheetId,
                  clearedRange: res.data.clearedRange,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return formatSafeError(err, `clearing values in ${args.range}`);
      }
    }
  );

  return server;
}

/**
 * Initializes and starts the Google Sheets MCP Server over Stdio.
 *
 * @param deps - Optional dependency overrides for testing.
 * @returns Promise that resolves once the server transport connects.
 */
export async function startSheetsMcpServer(deps?: SheetsMcpServerDeps): Promise<void> {
  const server = createSheetsMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Auto-start server or run OAuth setup when executed directly (symlink-safe for npx)
if (isDirectExecution(import.meta.url)) {
  if (isAuthCliInvocation(process.argv)) {
    runSheetsAuth()
      .then(() => {
        process.exit(0);
      })
      .catch((err: unknown) => {
        const safe = formatSafeError(err, 'running Sheets OAuth authentication');
        console.error(safe.content[0]?.text ?? 'Sheets authentication failed.');
        process.exit(1);
      });
  } else {
    startSheetsMcpServer().catch((err: unknown) => {
      const safe = formatSafeError(err, 'starting Google Sheets MCP Server');
      console.error(safe.content[0]?.text ?? 'Fatal error starting Google Sheets MCP Server.');
      process.exit(1);
    });
  }
}
