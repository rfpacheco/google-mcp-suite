/**
 * Zero-Network Mocked Unit Tests for Google Sheets MCP Server Tools.
 *
 * Connects an in-memory MCP Client to `createSheetsMcpServer` with mocked Sheets v4 APIs,
 * exercising happy paths (including `namedRanges`), `formatSafeError` redaction,
 * least-privilege scopes, and 1:1 `SKILL.md` parity for all 6 tools.
 *
 * @packageDocumentation
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { type sheets_v4 } from 'googleapis';
import { SHEETS_SCOPES } from '@google-mcp/shared';
import { createSheetsMcpServer } from '../src/server.js';

interface TextToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

async function withMockSheetsServer(
  mockSheets: unknown,
  fn: (client: Client) => Promise<void>
): Promise<void> {
  const server = createSheetsMcpServer({
    ensureAuthenticated: () => null,
    getSheetsClient: () => mockSheets as sheets_v4.Sheets,
  });
  const client = new Client({ name: 'sheets-unit-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    await fn(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

describe('Google Sheets MCP Server Mocked Unit Tests', () => {
  it('should declare least-privilege Sheets scope and keep 1:1 SKILL.md tool parity', () => {
    assert.deepEqual(SHEETS_SCOPES, ['https://www.googleapis.com/auth/spreadsheets']);
    const skillPath = new URL('../SKILL.md', import.meta.url);
    const skillContent = fs.readFileSync(skillPath, 'utf8');
    const expectedTools = [
      'sheets_get_spreadsheet',
      'sheets_read_values',
      'sheets_create_spreadsheet',
      'sheets_update_values',
      'sheets_append_values',
      'sheets_clear_values',
    ];
    for (const toolName of expectedTools) {
      assert.ok(skillContent.includes(`\`${toolName}\``), `SKILL.md missing tool ${toolName}`);
    }
    assert.ok(skillContent.includes('SHEETS_SCOPES'));
    assert.ok(skillContent.includes('npx -y google-sheets-mcp auth'));
    assert.ok(
      skillContent.includes('| `sheets_update_values` | `false` / `true` / `true` / `true` |'),
      'SKILL.md missing updated sheets_update_values annotations'
    );
  });

  it('should return sheet tabs and namedRanges via sheets_get_spreadsheet', async () => {
    const mockSheets = {
      spreadsheets: {
        get: async () => ({
          data: {
            spreadsheetId: 'ss-1',
            properties: { title: 'Budget', locale: 'en_US', timeZone: 'UTC' },
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/ss-1/edit',
            sheets: [
              {
                properties: {
                  sheetId: 0,
                  title: 'Sheet1',
                  index: 0,
                  gridProperties: { rowCount: 100, columnCount: 26 },
                },
              },
            ],
            namedRanges: [
              {
                namedRangeId: 'nr-1',
                name: 'Totals',
                range: { sheetId: 0, startRowIndex: 0, endRowIndex: 10 },
              },
            ],
          },
        }),
      },
    };

    await withMockSheetsServer(mockSheets, async (client) => {
      const res = (await client.callTool({
        name: 'sheets_get_spreadsheet',
        arguments: { spreadsheetId: 'ss-1' },
      })) as TextToolResult;

      assert.strictEqual(res.isError, undefined);
      const parsed = JSON.parse(res.content[0].text) as {
        spreadsheetId: string;
        sheetsCount: number;
        namedRanges: Array<{ namedRangeId: string; name: string }>;
      };
      assert.equal(parsed.spreadsheetId, 'ss-1');
      assert.equal(parsed.sheetsCount, 1);
      assert.equal(parsed.namedRanges.length, 1);
      assert.equal(parsed.namedRanges[0].name, 'Totals');
    });
  });

  it('should read values with default FORMATTED_VALUE and FORMULA options', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const mockSheets = {
      spreadsheets: {
        values: {
          get: async (params: Record<string, unknown>) => {
            calls.push(params);
            return {
              data: {
                range: params.range,
                majorDimension: 'ROWS',
                values: [['A', 'B'], [1, 2]],
              },
            };
          },
        },
      },
    };

    await withMockSheetsServer(mockSheets, async (client) => {
      const r1 = (await client.callTool({
        name: 'sheets_read_values',
        arguments: { spreadsheetId: 'ss-1', range: 'Sheet1!A1:B2' },
      })) as TextToolResult;
      assert.equal(JSON.parse(r1.content[0].text).rowCount, 2);
      assert.equal(calls[0].valueRenderOption, 'FORMATTED_VALUE');

      await client.callTool({
        name: 'sheets_read_values',
        arguments: { spreadsheetId: 'ss-1', range: 'Sheet1!A1:B2', valueRenderOption: 'FORMULA' },
      });
      assert.equal(calls[1].valueRenderOption, 'FORMULA');
    });
  });

  it('should create spreadsheets with and without sheetNames via sheets_create_spreadsheet', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const mockSheets = {
      spreadsheets: {
        create: async (params: Record<string, unknown>) => {
          calls.push(params);
          const body = params.requestBody as { properties: { title: string } };
          return {
            data: {
              spreadsheetId: `ss-${calls.length}`,
              properties: { title: body.properties.title },
              spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/ss/edit',
            },
          };
        },
      },
    };

    await withMockSheetsServer(mockSheets, async (client) => {
      const r1 = (await client.callTool({
        name: 'sheets_create_spreadsheet',
        arguments: { title: 'Default Sheet' },
      })) as TextToolResult;
      assert.equal(JSON.parse(r1.content[0].text).status, 'created');
      assert.equal((calls[0].requestBody as { sheets?: unknown }).sheets, undefined);

      await client.callTool({
        name: 'sheets_create_spreadsheet',
        arguments: { title: 'Named Tabs', sheetNames: ['Q1', 'Q2'] },
      });
      assert.deepEqual((calls[1].requestBody as { sheets: Array<{ properties: { title: string } }> }).sheets, [
        { properties: { title: 'Q1' } },
        { properties: { title: 'Q2' } },
      ]);
    });
  });

  it('should update values with USER_ENTERED and RAW options via sheets_update_values', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const mockSheets = {
      spreadsheets: {
        values: {
          update: async (params: Record<string, unknown>) => {
            calls.push(params);
            return {
              data: {
                updatedRange: params.range,
                updatedRows: 1,
                updatedColumns: 2,
                updatedCells: 2,
              },
            };
          },
        },
      },
    };

    await withMockSheetsServer(mockSheets, async (client) => {
      const r1 = (await client.callTool({
        name: 'sheets_update_values',
        arguments: { spreadsheetId: 'ss-1', range: 'A1:B1', values: [['x', 1]] },
      })) as TextToolResult;
      assert.equal(JSON.parse(r1.content[0].text).status, 'updated');
      assert.equal(calls[0].valueInputOption, 'USER_ENTERED');

      await client.callTool({
        name: 'sheets_update_values',
        arguments: {
          spreadsheetId: 'ss-1',
          range: 'A1:B1',
          values: [['=literal', true]],
          valueInputOption: 'RAW',
        },
      });
      assert.equal(calls[1].valueInputOption, 'RAW');
    });
  });

  it('should append and clear values via sheets_append_values and sheets_clear_values', async () => {
    const mockSheets = {
      spreadsheets: {
        values: {
          append: async () => ({
            data: { updates: { updatedRange: 'Sheet1!A3:B3', updatedRows: 1, updatedCells: 2 } },
          }),
          clear: async () => ({
            data: { clearedRange: 'Sheet1!A2:B5' },
          }),
        },
      },
    };

    await withMockSheetsServer(mockSheets, async (client) => {
      const appendRes = (await client.callTool({
        name: 'sheets_append_values',
        arguments: { spreadsheetId: 'ss-1', range: 'Sheet1!A1', values: [['row', 3]] },
      })) as TextToolResult;
      assert.equal(JSON.parse(appendRes.content[0].text).status, 'appended');
      assert.equal(JSON.parse(appendRes.content[0].text).updatedRange, 'Sheet1!A3:B3');

      const clearRes = (await client.callTool({
        name: 'sheets_clear_values',
        arguments: { spreadsheetId: 'ss-1', range: 'Sheet1!A2:B5' },
      })) as TextToolResult;
      assert.equal(JSON.parse(clearRes.content[0].text).status, 'cleared');
      assert.equal(JSON.parse(clearRes.content[0].text).clearedRange, 'Sheet1!A2:B5');
    });
  });

  const leakyError = new Error(
    'API failed with ya29.secretAccessToken and 1//refreshSecretToken reading /home/alice/.google-mcp/credentials.json and C:\\Users\\alice\\gcp-oauth.keys.json\n    at internalFn (/home/alice/project/server.ts:42:7)'
  );

  const errorCases: Array<{ name: string; args: Record<string, unknown> }> = [
    { name: 'sheets_get_spreadsheet', args: { spreadsheetId: 'ss-1' } },
    { name: 'sheets_read_values', args: { spreadsheetId: 'ss-1', range: 'A1:B2' } },
    { name: 'sheets_create_spreadsheet', args: { title: 'Test' } },
    { name: 'sheets_update_values', args: { spreadsheetId: 'ss-1', range: 'A1', values: [['v']] } },
    { name: 'sheets_append_values', args: { spreadsheetId: 'ss-1', range: 'A1', values: [['v']] } },
    { name: 'sheets_clear_values', args: { spreadsheetId: 'ss-1', range: 'A1:B2' } },
  ];

  for (const { name, args } of errorCases) {
    it(`should redact tokens, paths, and stacks via formatSafeError in ${name}`, async () => {
      const failingSheets = {
        spreadsheets: {
          get: async () => {
            throw leakyError;
          },
          create: async () => {
            throw leakyError;
          },
          values: {
            get: async () => {
              throw leakyError;
            },
            update: async () => {
              throw leakyError;
            },
            append: async () => {
              throw leakyError;
            },
            clear: async () => {
              throw leakyError;
            },
          },
        },
      };

      await withMockSheetsServer(failingSheets, async (client) => {
        const res = (await client.callTool({ name, arguments: args })) as TextToolResult;
        assert.strictEqual(res.isError, true);
        const text = res.content[0].text;
        assert.ok(text.includes('[REDACTED_TOKEN]'));
        assert.ok(text.includes('[REDACTED_PATH]'));
        assert.ok(!text.includes('ya29.secretAccessToken'));
        assert.ok(!text.includes('1//refreshSecretToken'));
        assert.ok(!text.includes('/home/alice'));
        assert.ok(!text.includes('C:\\Users\\alice'));
        assert.ok(!text.includes('\n    at '));
      });
    });
  }
});
