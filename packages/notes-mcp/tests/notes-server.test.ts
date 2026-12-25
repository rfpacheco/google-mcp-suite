/**
 * Integration & Offline Tests for Google Notes MCP Server.
 *
 * Spawns `dist/server.js` as an isolated subprocess with dummy credentials,
 * verifying JSON-RPC 2.0 handshake, all 5 tools with 4 explicit boolean annotations,
 * and sanitized error handling across all tool calls without contacting live Google APIs.
 *
 * @packageDocumentation
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { keep_v1 } from 'googleapis';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createNotesMcpServer, normalizeNoteName } from '../src/server.js';

interface JsonRpcMessage {
  jsonrpc: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: Record<string, unknown>;
}

class JsonRpcClient {
  private child: ReturnType<typeof spawn>;
  private rl: readline.Interface;
  private messageId = 0;
  private pending = new Map<number | string, (msg: JsonRpcMessage) => void>();

  constructor(entryPath?: string) {
    const serverPath = entryPath ?? fileURLToPath(new URL('../dist/server.js', import.meta.url));
    this.child = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GOOGLE_OAUTH_PATH: '/nonexistent-oauth-keys-test.json',
        GOOGLE_CREDENTIALS_PATH: '/nonexistent-credentials-test.json',
        GMAIL_OAUTH_PATH: '/nonexistent-oauth-keys-test.json',
        GMAIL_CREDENTIALS_PATH: '/nonexistent-credentials-test.json',
      },
    });

    this.rl = readline.createInterface({
      input: this.child.stdout!,
      crlfDelay: Infinity,
    });

    this.rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as JsonRpcMessage;
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const resolve = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          resolve(msg);
        }
      } catch {
        // Ignore non-JSON output
      }
    });
  }

  public request(method: string, params: Record<string, unknown> = {}): Promise<JsonRpcMessage> {
    const id = ++this.messageId;
    const req: JsonRpcMessage = {
      jsonrpc: '2.0',
      id,
      method,
      params,
    };

    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.stdin!.write(JSON.stringify(req) + '\n');
    });
  }

  public close(): void {
    try {
      this.rl.close();
      this.child.stdin!.end();
      this.child.kill();
    } catch {
      // Ignore cleanup errors
    }
  }
}

describe('Google Notes MCP Server JSON-RPC Integration', () => {
  let client: JsonRpcClient;

  it('should initialize and return server name and version', async () => {
    client = new JsonRpcClient();
    const resp = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-runner', version: '1.0.0' },
    });

    assert.ok(resp.result);
    const serverInfo = resp.result.serverInfo as { name: string; version: string };
    assert.equal(serverInfo.name, 'google-notes-mcp');
    assert.equal(serverInfo.version, '1.1.0');
  });

  it('should list all 5 tools with 4 explicit boolean annotations matching specification', async () => {
    const resp = await client.request('tools/list', {});
    assert.ok(resp.result);
    const tools = resp.result.tools as Array<{
      name: string;
      description: string;
      annotations?: {
        readOnlyHint: boolean;
        destructiveHint: boolean;
        idempotentHint: boolean;
        openWorldHint: boolean;
      };
    }>;

    assert.equal(tools.length, 5);

    const expectedAnnotations: Record<
      string,
      {
        readOnlyHint: boolean;
        destructiveHint: boolean;
        idempotentHint: boolean;
        openWorldHint: boolean;
      }
    > = {
      notes_list_notes: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      notes_get_note: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      notes_create_note: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      notes_delete_note: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      notes_search_notes: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    };

    for (const tool of tools) {
      const expected = expectedAnnotations[tool.name];
      assert.ok(expected, `Unexpected tool registered: ${tool.name}`);
      assert.ok(tool.annotations, `Tool ${tool.name} missing annotations`);
      assert.strictEqual(tool.annotations.readOnlyHint, expected.readOnlyHint, `${tool.name}.readOnlyHint mismatch`);
      assert.strictEqual(tool.annotations.destructiveHint, expected.destructiveHint, `${tool.name}.destructiveHint mismatch`);
      assert.strictEqual(tool.annotations.idempotentHint, expected.idempotentHint, `${tool.name}.idempotentHint mismatch`);
      assert.strictEqual(tool.annotations.openWorldHint, expected.openWorldHint, `${tool.name}.openWorldHint mismatch`);
    }
  });

  const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [
    { name: 'notes_list_notes', args: {} },
    { name: 'notes_get_note', args: { name: 'notes/note-123' } },
    {
      name: 'notes_create_note',
      args: {
        title: 'Project Brainstorming',
        text: 'Outline deliverables for next sprint',
      },
    },
    { name: 'notes_delete_note', args: { name: 'notes/note-123' } },
    { name: 'notes_search_notes', args: { query: 'brainstorming' } },
  ];

  for (const { name, args } of toolCalls) {
    it(`should sanitize errors for ${name} when unauthenticated without leaking paths or tokens`, async () => {
      const resp = await client.request('tools/call', {
        name,
        arguments: args,
      });

      assert.ok(resp.result, `Expected result object on ${name}`);
      const result = resp.result as {
        content: Array<{ type: string; text: string }>;
        isError?: boolean;
      };

      assert.strictEqual(result.isError, true, `Expected isError: true on unauthenticated ${name}`);
      assert.ok(result.content.length > 0);
      const text = result.content[0].text;
      assert.ok(
        text.includes('Error: Missing Google Cloud OAuth Client credentials') ||
          text.includes('Error: Notes credentials are not authenticated'),
        `Unexpected error text on ${name}: ${text}`
      );
      assert.ok(!text.includes('/home/'), `Leaked absolute path in ${name}: ${text}`);
      assert.ok(!text.includes('C:\\'), `Leaked Windows path in ${name}: ${text}`);
      assert.ok(!text.includes('ya29.'), `Leaked OAuth token in ${name}`);
    });
  }

  it('teardown client cleanly', () => {
    if (client) {
      client.close();
    }
  });
});

describe('Google Notes MCP Server Symlink Entrypoint', () => {
  it('supports --help (noting Workspace-only requirement) and Stdio initialize via symlink', async () => {
    const serverPath = fileURLToPath(new URL('../dist/server.js', import.meta.url));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-mcp-symlink-'));
    const symlinkPath = path.join(tmpDir, 'google-notes-mcp');
    let symlinkClient: JsonRpcClient | undefined;
    try {
      fs.symlinkSync(serverPath, symlinkPath);
      const helpOutput = execFileSync('node', [symlinkPath, '--help'], { encoding: 'utf8' });
      assert.match(helpOutput, /google-notes-mcp auth/);
      assert.match(helpOutput, /Google Workspace enterprise/);
      assert.match(helpOutput, /NOTES_AUTH_PORT/);

      symlinkClient = new JsonRpcClient(symlinkPath);
      const resp = await symlinkClient.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'symlink-test', version: '1.0.0' },
      });
      const serverInfo = resp.result?.serverInfo as { name: string; version: string };
      assert.equal(serverInfo.name, 'google-notes-mcp');
      assert.equal(serverInfo.version, '1.1.0');
    } finally {
      symlinkClient?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Google Notes MCP Server Mocked Tool Handlers (Zero Network)', () => {
  async function withMockedClient(
    mockNotes: unknown,
    run: (client: Client) => Promise<void>
  ): Promise<void> {
    const server = createNotesMcpServer({
      ensureAuthenticated: () => null,
      getAuthenticatedNotesClient: () => mockNotes as keep_v1.Keep,
    });
    const client = new Client({ name: 'mock-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      await run(client);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  }

  it('normalizes note resource names', () => {
    assert.equal(normalizeNoteName('12345'), 'notes/12345');
    assert.equal(normalizeNoteName('notes/abc'), 'notes/abc');
    assert.equal(normalizeNoteName('  999  '), 'notes/999');
  });

  it('executes all 5 notes tools including list-item search', async () => {
    const requestedGetNames: string[] = [];
    const deletedNames: string[] = [];
    const notesFixture: keep_v1.Schema$Note[] = [
      {
        name: 'notes/1',
        title: 'Sprint Plan',
        body: { text: { text: 'Deliverables for Q1' } },
        trashed: false,
      },
      {
        name: 'notes/2',
        title: 'Shopping Checklist',
        body: {
          list: {
            listItems: [
              { text: { text: 'Coffee beans' } },
              { text: { text: 'Oat milk' } },
            ],
          },
        },
        trashed: false,
      },
    ];

    const mockNotes = {
      notes: {
        list: async () => ({ data: { notes: notesFixture } }),
        get: async (params: { name: string }) => {
          requestedGetNames.push(params.name);
          return { data: notesFixture[0] };
        },
        create: async (params: { requestBody: keep_v1.Schema$Note }) => ({
          data: { name: 'notes/new', title: params.requestBody.title, createTime: '2026-12-01T00:00:00Z' },
        }),
        delete: async (params: { name: string }) => {
          deletedNames.push(params.name);
          return { data: {} };
        },
      },
    };

    await withMockedClient(mockNotes, async (c) => {
      const listed = await c.callTool({ name: 'notes_list_notes', arguments: {} });
      assert.notEqual(listed.isError, true);
      assert.match((listed.content as Array<{ text: string }>)[0].text, /"count": 2/);

      await c.callTool({ name: 'notes_get_note', arguments: { name: '1' } });
      await c.callTool({ name: 'notes_get_note', arguments: { name: 'notes/1' } });
      assert.deepEqual(requestedGetNames, ['notes/1', 'notes/1']);

      const created = await c.callTool({
        name: 'notes_create_note',
        arguments: { title: 'Idea', text: 'Build MCP tests' },
      });
      assert.notEqual(created.isError, true);
      assert.match((created.content as Array<{ text: string }>)[0].text, /notes\/new/);

      const searchText = await c.callTool({ name: 'notes_search_notes', arguments: { query: 'deliverables' } });
      assert.notEqual(searchText.isError, true);
      assert.match((searchText.content as Array<{ text: string }>)[0].text, /Sprint Plan/);

      const searchList = await c.callTool({ name: 'notes_search_notes', arguments: { query: 'oat milk' } });
      assert.notEqual(searchList.isError, true);
      const listPayload = JSON.parse((searchList.content as Array<{ text: string }>)[0].text) as {
        count: number;
        matches: Array<{ name: string; bodyPreview: string }>;
      };
      assert.equal(listPayload.count, 1);
      assert.equal(listPayload.matches[0].name, 'notes/2');
      assert.match(listPayload.matches[0].bodyPreview, /Oat milk/);

      const deleted = await c.callTool({ name: 'notes_delete_note', arguments: { name: '2' } });
      assert.notEqual(deleted.isError, true);
      assert.deepEqual(deletedNames, ['notes/2']);
    });
  });

  it('sanitizes paths, tokens, and stack traces from API errors', async () => {
    const failingNotes = {
      notes: {
        list: async () => {
          throw new Error(
            'Keep error /home/alice/.google-mcp/credentials.json ya29.keepSecret 1//keepRefresh\n    at keepFn (/home/alice/k.js:3:4)'
          );
        },
      },
    };
    await withMockedClient(failingNotes, async (c) => {
      const res = await c.callTool({ name: 'notes_list_notes', arguments: {} });
      assert.equal(res.isError, true);
      const text = (res.content as Array<{ text: string }>)[0].text;
      assert.ok(!text.includes('/home/alice'));
      assert.ok(!text.includes('ya29.keepSecret'));
      assert.ok(!text.includes('1//keepRefresh'));
      assert.ok(!text.includes('at keepFn'));
      assert.match(text, /\[REDACTED_PATH\]/);
      assert.match(text, /\[REDACTED_TOKEN\]/);
    });
  });
});
