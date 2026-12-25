/**
 * Zero-Network Mocked Unit Tests for Google Drive MCP Server Tools.
 *
 * Connects an in-memory MCP Client to `createDriveMcpServer` with mocked Drive v3 APIs,
 * exercising happy paths, query escaping, idempotency, `formatSafeError` redaction,
 * least-privilege scopes, and 1:1 `SKILL.md` parity for all 6 tools.
 *
 * @packageDocumentation
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { type drive_v3 } from 'googleapis';
import { DRIVE_SCOPES } from '@google-mcp/shared';
import {
  buildDriveListQuery,
  createDriveMcpServer,
  escapeDriveQueryLiteral,
} from '../src/server.js';

interface TextToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

async function withMockDriveServer(
  mockDrive: unknown,
  fn: (client: Client) => Promise<void>
): Promise<void> {
  const server = createDriveMcpServer({
    ensureAuthenticated: () => null,
    getDriveClient: () => mockDrive as drive_v3.Drive,
  });
  const client = new Client({ name: 'drive-unit-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    await fn(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

describe('Google Drive MCP Server Mocked Unit Tests', () => {
  it('should declare least-privilege Drive scope and keep 1:1 SKILL.md tool parity', () => {
    assert.deepEqual(DRIVE_SCOPES, ['https://www.googleapis.com/auth/drive']);
    const skillPath = new URL('../SKILL.md', import.meta.url);
    const skillContent = fs.readFileSync(skillPath, 'utf8');
    const expectedTools = [
      'drive_list_files',
      'drive_get_file_metadata',
      'drive_read_file_content',
      'drive_create_file',
      'drive_move_file',
      'drive_delete_file',
    ];
    for (const toolName of expectedTools) {
      assert.ok(skillContent.includes(`\`${toolName}\``), `SKILL.md missing tool ${toolName}`);
    }
    assert.ok(skillContent.includes('DRIVE_SCOPES'));
    assert.ok(skillContent.includes('npx -y google-drive-mcp auth'));
  });

  it('should escape backslashes and single quotes and group query precedence in buildDriveListQuery', () => {
    assert.equal(escapeDriveQueryLiteral(`a'b\\c`), `a\\'b\\\\c`);
    assert.equal(buildDriveListQuery(), 'trashed = false');
    assert.equal(
      buildDriveListQuery(`name contains 'Q4' or name contains 'Q3'`, `fld'1\\2`),
      `'fld\\'1\\\\2' in parents and (name contains 'Q4' or name contains 'Q3')`
    );
  });

  it('should list files with escaped folderId and formatted sizes via drive_list_files', async () => {
    let capturedParams: Record<string, unknown> | undefined;
    const mockDrive = {
      files: {
        list: async (params: Record<string, unknown>) => {
          capturedParams = params;
          return {
            data: {
              files: [
                {
                  id: 'f1',
                  name: 'Report.txt',
                  mimeType: 'text/plain',
                  size: '2048',
                  modifiedTime: '2026-11-28T10:00:00Z',
                  webViewLink: 'https://drive.google.com/file/d/f1/view',
                  parents: ['parent-1'],
                },
                {
                  id: 'f2',
                  name: 'Folder',
                  mimeType: 'application/vnd.google-apps.folder',
                  size: 'not-a-number',
                },
              ],
            },
          };
        },
      },
    };

    await withMockDriveServer(mockDrive, async (client) => {
      const res = (await client.callTool({
        name: 'drive_list_files',
        arguments: {
          q: `name contains 'A' or name contains 'B'`,
          folderId: `dir'1\\x`,
          pageSize: 10,
        },
      })) as TextToolResult;

      assert.strictEqual(res.isError, undefined);
      assert.equal(
        capturedParams?.q,
        `'dir\\'1\\\\x' in parents and (name contains 'A' or name contains 'B')`
      );
      assert.equal(capturedParams?.pageSize, 10);
      const parsed = JSON.parse(res.content[0].text) as {
        count: number;
        files: Array<{ id: string; size?: string }>;
      };
      assert.equal(parsed.count, 2);
      assert.equal(parsed.files[0].size, '2.0 KB');
      assert.equal(parsed.files[1].size, undefined);
    });
  });

  it('should retrieve metadata via drive_get_file_metadata', async () => {
    const mockDrive = {
      files: {
        get: async () => ({
          data: {
            id: 'file-42',
            name: 'Spec.md',
            mimeType: 'text/markdown',
            shared: false,
          },
        }),
      },
    };

    await withMockDriveServer(mockDrive, async (client) => {
      const res = (await client.callTool({
        name: 'drive_get_file_metadata',
        arguments: { fileId: 'file-42' },
      })) as TextToolResult;

      assert.strictEqual(res.isError, undefined);
      const parsed = JSON.parse(res.content[0].text) as { id: string; shared: boolean };
      assert.equal(parsed.id, 'file-42');
      assert.equal(parsed.shared, false);
    });
  });

  it('should read raw files and export Google Docs/Sheets via drive_read_file_content', async () => {
    const exportCalls: Array<Record<string, unknown>> = [];
    const mediaCalls: Array<Record<string, unknown>> = [];
    const mimeById: Record<string, string> = {
      'doc-1': 'application/vnd.google-apps.document',
      'sheet-1': 'application/vnd.google-apps.spreadsheet',
      'txt-1': 'text/plain',
    };

    const mockDrive = {
      files: {
        get: async (params: Record<string, unknown>) => {
          if (params.alt === 'media') {
            mediaCalls.push(params);
            return { data: 'raw text content' };
          }
          return {
            data: {
              id: params.fileId,
              name: 'item',
              mimeType: mimeById[String(params.fileId)],
            },
          };
        },
        export: async (params: Record<string, unknown>) => {
          exportCalls.push(params);
          return { data: `exported:${String(params.mimeType)}` };
        },
      },
    };

    await withMockDriveServer(mockDrive, async (client) => {
      const docRes = (await client.callTool({
        name: 'drive_read_file_content',
        arguments: { fileId: 'doc-1' },
      })) as TextToolResult;
      assert.equal(docRes.content[0].text, 'exported:text/plain');

      const sheetRes = (await client.callTool({
        name: 'drive_read_file_content',
        arguments: { fileId: 'sheet-1' },
      })) as TextToolResult;
      assert.equal(sheetRes.content[0].text, 'exported:text/csv');

      const customRes = (await client.callTool({
        name: 'drive_read_file_content',
        arguments: { fileId: 'doc-1', mimeType: 'text/html' },
      })) as TextToolResult;
      assert.equal(customRes.content[0].text, 'exported:text/html');

      const rawRes = (await client.callTool({
        name: 'drive_read_file_content',
        arguments: { fileId: 'txt-1' },
      })) as TextToolResult;
      assert.equal(rawRes.content[0].text, 'raw text content');

      assert.equal(exportCalls.length, 3);
      assert.equal(mediaCalls.length, 1);
    });
  });

  it('should create files and folders without external sharing via drive_create_file', async () => {
    const createCalls: Array<Record<string, unknown>> = [];
    const mockDrive = {
      files: {
        create: async (params: Record<string, unknown>) => {
          createCalls.push(params);
          const body = params.requestBody as { name: string; mimeType: string };
          return {
            data: {
              id: `created-${createCalls.length}`,
              name: body.name,
              mimeType: body.mimeType,
              webViewLink: 'https://drive.google.com/view',
            },
          };
        },
      },
    };

    await withMockDriveServer(mockDrive, async (client) => {
      const folderRes = (await client.callTool({
        name: 'drive_create_file',
        arguments: {
          name: 'Apollo',
          mimeType: 'application/vnd.google-apps.folder',
        },
      })) as TextToolResult;
      const folder = JSON.parse(folderRes.content[0].text) as { status: string; fileId: string };
      assert.equal(folder.status, 'created');
      assert.equal(createCalls[0].media, undefined);

      const fileRes = (await client.callTool({
        name: 'drive_create_file',
        arguments: {
          name: 'README.md',
          content: '# Hello',
          parentFolderId: folder.fileId,
        },
      })) as TextToolResult;
      const file = JSON.parse(fileRes.content[0].text) as { status: string; mimeType: string };
      assert.equal(file.status, 'created');
      assert.equal(file.mimeType, 'text/plain');
      assert.deepEqual((createCalls[1].requestBody as { parents?: string[] }).parents, [folder.fileId]);
      assert.ok(createCalls[1].media);
    });
  });

  it('should move files idempotently without removing destination parent via drive_move_file', async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const mockDrive = {
      files: {
        get: async () => ({
          data: {
            parents: ['old-parent', 'dest-folder'],
          },
        }),
        update: async (params: Record<string, unknown>) => {
          updateCalls.push(params);
          return {
            data: {
              id: params.fileId,
              name: 'Moved.txt',
              parents: [params.addParents],
            },
          };
        },
      },
    };

    await withMockDriveServer(mockDrive, async (client) => {
      await client.callTool({
        name: 'drive_move_file',
        arguments: { fileId: 'f1', addParents: 'dest-folder' },
      });
      assert.equal(updateCalls[0].removeParents, 'old-parent');

      await client.callTool({
        name: 'drive_move_file',
        arguments: { fileId: 'f1', addParents: 'dest-folder', removeParents: 'src-folder' },
      });
      assert.equal(updateCalls[1].removeParents, 'src-folder');
    });
  });

  it('should omit removeParents when file is already only in destination folder', async () => {
    let capturedUpdate: Record<string, unknown> | undefined;
    const mockDrive = {
      files: {
        get: async () => ({ data: { parents: ['dest-only'] } }),
        update: async (params: Record<string, unknown>) => {
          capturedUpdate = params;
          return { data: { id: 'f1', name: 'Stay.txt', parents: ['dest-only'] } };
        },
      },
    };

    await withMockDriveServer(mockDrive, async (client) => {
      await client.callTool({
        name: 'drive_move_file',
        arguments: { fileId: 'f1', addParents: 'dest-only' },
      });
      assert.ok(capturedUpdate);
      assert.strictEqual('removeParents' in capturedUpdate, false);
    });
  });

  it('should trash by default and permanently delete only when permanent is true', async () => {
    let trashedCalled = false;
    let deletedCalled = false;
    const mockDrive = {
      files: {
        update: async (params: Record<string, unknown>) => {
          trashedCalled = (params.requestBody as { trashed?: boolean })?.trashed === true;
          return { data: {} };
        },
        delete: async () => {
          deletedCalled = true;
          return { data: {} };
        },
      },
    };

    await withMockDriveServer(mockDrive, async (client) => {
      const trashRes = (await client.callTool({
        name: 'drive_delete_file',
        arguments: { fileId: 'f1' },
      })) as TextToolResult;
      assert.equal(JSON.parse(trashRes.content[0].text).status, 'trashed');
      assert.strictEqual(trashedCalled, true);
      assert.strictEqual(deletedCalled, false);

      const permRes = (await client.callTool({
        name: 'drive_delete_file',
        arguments: { fileId: 'f1', permanent: true },
      })) as TextToolResult;
      assert.equal(JSON.parse(permRes.content[0].text).status, 'permanently_deleted');
      assert.strictEqual(deletedCalled, true);
    });
  });

  const leakyError = new Error(
    'API failed with ya29.secretAccessToken and 1//refreshSecretToken reading /home/alice/.google-mcp/credentials.json and C:\\Users\\alice\\gcp-oauth.keys.json\n    at internalFn (/home/alice/project/server.ts:42:7)'
  );

  const errorCases: Array<{ name: string; args: Record<string, unknown> }> = [
    { name: 'drive_list_files', args: {} },
    { name: 'drive_get_file_metadata', args: { fileId: 'f1' } },
    { name: 'drive_read_file_content', args: { fileId: 'f1' } },
    { name: 'drive_create_file', args: { name: 'a.txt', content: 'hi' } },
    { name: 'drive_move_file', args: { fileId: 'f1', addParents: 'p2', removeParents: 'p1' } },
    { name: 'drive_delete_file', args: { fileId: 'f1', permanent: true } },
  ];

  for (const { name, args } of errorCases) {
    it(`should redact tokens, paths, and stacks via formatSafeError in ${name}`, async () => {
      const failingDrive = {
        files: {
          list: async () => {
            throw leakyError;
          },
          get: async () => {
            throw leakyError;
          },
          create: async () => {
            throw leakyError;
          },
          update: async () => {
            throw leakyError;
          },
          delete: async () => {
            throw leakyError;
          },
        },
      };

      await withMockDriveServer(failingDrive, async (client) => {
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
