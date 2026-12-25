/**
 * Integration Tests for Stdio Hybrid MCP Server.
 *
 * Spawns `dist/mcp/hybrid-server.js` as an isolated subprocess with dummy credentials,
 * verifying JSON-RPC 2.0 handshake, all 8 tools with 4 explicit boolean annotations,
 * and sanitized error handling across all tool calls without contacting live Gmail.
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
import type { gmail_v1 } from 'googleapis';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createHybridMcpServer } from '../src/mcp/hybrid-server.js';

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
    const serverPath = entryPath ?? fileURLToPath(new URL('../dist/mcp/hybrid-server.js', import.meta.url));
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
        // Ignore non-JSON lines (e.g. logs)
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

describe('Hybrid MCP Server Stdio JSON-RPC Integration', () => {
  let client: JsonRpcClient;

  it('should initialize and return server version 1.1.0', async () => {
    client = new JsonRpcClient();
    const resp = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'unit-test-runner', version: '1.0.0' },
    });

    assert.ok(resp.result);
    const serverInfo = resp.result.serverInfo as { name: string; version: string };
    assert.equal(serverInfo.name, 'google-gmail-mcp');
    assert.equal(serverInfo.version, '1.1.0');
  });

  it('should list all 8 tools with all 4 explicit boolean annotations matching specification', async () => {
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

    assert.equal(tools.length, 8);

    const expectedAnnotations: Record<
      string,
      {
        readOnlyHint: boolean;
        destructiveHint: boolean;
        idempotentHint: boolean;
        openWorldHint: boolean;
      }
    > = {
      gmail_search_and_sort: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      gmail_inbox_summary: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      gmail_list_filters: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      gmail_storage_audit: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      gmail_sync_taxonomy_labels: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      gmail_batch_triage: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      gmail_create_filter: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      gmail_delete_filter: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    };

    for (const tool of tools) {
      const expected = expectedAnnotations[tool.name];
      assert.ok(expected, `Unexpected tool registered: ${tool.name}`);
      assert.ok(tool.annotations, `Tool ${tool.name} is missing annotations object`);
      assert.strictEqual(tool.annotations.readOnlyHint, expected.readOnlyHint, `${tool.name}.readOnlyHint mismatch`);
      assert.strictEqual(tool.annotations.destructiveHint, expected.destructiveHint, `${tool.name}.destructiveHint mismatch`);
      assert.strictEqual(tool.annotations.idempotentHint, expected.idempotentHint, `${tool.name}.idempotentHint mismatch`);
      assert.strictEqual(tool.annotations.openWorldHint, expected.openWorldHint, `${tool.name}.openWorldHint mismatch`);
    }
  });

  const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [
    { name: 'gmail_search_and_sort', args: { maxResults: 5 } },
    { name: 'gmail_batch_triage', args: { messageIds: ['msg-123'] } },
    { name: 'gmail_sync_taxonomy_labels', args: {} },
    { name: 'gmail_create_filter', args: { from: 'test@example.com' } },
    { name: 'gmail_list_filters', args: {} },
    { name: 'gmail_delete_filter', args: { filterId: 'filter-123' } },
    { name: 'gmail_inbox_summary', args: {} },
    { name: 'gmail_storage_audit', args: { minSizeMb: 10 } },
  ];

  for (const { name, args } of toolCalls) {
    it(`should sanitize errors for ${name} when unauthenticated without leaking paths or crashing`, async () => {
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
          text.includes('Error: Gmail credentials are not authenticated'),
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

describe('Hybrid MCP Server Symlink Entrypoint', () => {
  it('supports --help and Stdio initialize when invoked through a symlink', async () => {
    const serverPath = fileURLToPath(new URL('../dist/mcp/hybrid-server.js', import.meta.url));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-mcp-symlink-'));
    const symlinkPath = path.join(tmpDir, 'google-gmail-mcp');
    let symlinkClient: JsonRpcClient | undefined;
    try {
      fs.symlinkSync(serverPath, symlinkPath);
      const helpOutput = execFileSync('node', [symlinkPath, '--help'], { encoding: 'utf8' });
      assert.match(helpOutput, /google-gmail-mcp auth/);
      assert.match(helpOutput, /GOOGLE_OAUTH_PATH/);
      assert.match(helpOutput, /GMAIL_OAUTH_PATH/);

      symlinkClient = new JsonRpcClient(symlinkPath);
      const resp = await symlinkClient.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'symlink-test', version: '1.0.0' },
      });
      const serverInfo = resp.result?.serverInfo as { name: string; version: string };
      assert.equal(serverInfo.name, 'google-gmail-mcp');
      assert.equal(serverInfo.version, '1.1.0');
    } finally {
      symlinkClient?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Hybrid MCP Server Mocked Tool Handlers (Zero Network)', () => {
  async function withMockedClient(
    mockGmail: unknown,
    run: (client: Client) => Promise<void>
  ): Promise<void> {
    const server = createHybridMcpServer({
      ensureAuthenticated: () => null,
      getAuthenticatedGmailClient: () => mockGmail as gmail_v1.Gmail,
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

  function createMockGmail() {
    const calls = {
      batchModify: [] as Array<Record<string, unknown>>,
      labelsCreate: [] as Array<Record<string, unknown>>,
      filtersCreate: [] as Array<Record<string, unknown>>,
      filtersDelete: [] as Array<Record<string, unknown>>,
    };
    let nextLabelId = 1;
    const labels: Array<{ id: string; name: string }> = [
      { id: 'Label_Newsletters', name: 'Newsletters' },
    ];
    const messages: Record<string, { id: string; from: string; subject: string; date: string; sizeEstimate: number; labelIds: string[] }> = {
      'm-1': {
        id: 'm-1',
        from: 'small@example.com',
        subject: 'Small note',
        date: '2026-10-01T10:00:00Z',
        sizeEstimate: 2048,
        labelIds: ['INBOX', 'UNREAD'],
      },
      'm-2': {
        id: 'm-2',
        from: 'big@example.com',
        subject: 'Large archive',
        date: '2026-10-02T10:00:00Z',
        sizeEstimate: 12 * 1024 * 1024,
        labelIds: ['INBOX'],
      },
    };

    const mock = {
      users: {
        labels: {
          list: async () => ({ data: { labels: [...labels] } }),
          create: async (params: { requestBody: { name: string } }) => {
            calls.labelsCreate.push(params as unknown as Record<string, unknown>);
            const created = { id: `Label_New_${nextLabelId++}`, name: params.requestBody.name };
            labels.push(created);
            return { data: created };
          },
        },
        messages: {
          list: async (params: { q?: string }) => {
            if (params.q === 'label:INBOX category:forums') {
              return { data: { messages: [], resultSizeEstimate: 0 } };
            }
            if (params.q?.includes('larger:')) {
              return { data: { messages: [{ id: 'm-2' }], resultSizeEstimate: 1 } };
            }
            return { data: { messages: [{ id: 'm-1' }, { id: 'm-2' }], resultSizeEstimate: 2 } };
          },
          get: async (params: { id: string }) => {
            const m = messages[params.id] ?? messages['m-1'];
            return {
              data: {
                id: m.id,
                threadId: `t-${m.id}`,
                sizeEstimate: m.sizeEstimate,
                labelIds: m.labelIds,
                payload: {
                  headers: [
                    { name: 'From', value: m.from },
                    { name: 'Subject', value: m.subject },
                    { name: 'Date', value: m.date },
                  ],
                },
              },
            };
          },
          batchModify: async (params: Record<string, unknown>) => {
            calls.batchModify.push(params);
            return { data: {} };
          },
        },
        settings: {
          filters: {
            list: async () => ({
              data: {
                filter: [
                  {
                    id: 'flt-1',
                    criteria: { from: 'news@example.com' },
                    action: { addLabelIds: ['Label_Newsletters'], removeLabelIds: ['INBOX'] },
                  },
                ],
              },
            }),
            create: async (params: { requestBody: Record<string, unknown> }) => {
              calls.filtersCreate.push(params as unknown as Record<string, unknown>);
              return { data: { id: 'flt-new', ...params.requestBody } };
            },
            delete: async (params: Record<string, unknown>) => {
              calls.filtersDelete.push(params);
              return { data: {} };
            },
          },
        },
      },
    };

    return { mock, calls };
  }

  it('executes gmail_search_and_sort and sorts largest-first', async () => {
    const { mock } = createMockGmail();
    await withMockedClient(mock, async (c) => {
      const res = await c.callTool({
        name: 'gmail_search_and_sort',
        arguments: { label: 'INBOX', sortField: 'size', sortDirection: 'desc', maxResults: 10 },
      });
      assert.notEqual(res.isError, true);
      const text = (res.content as Array<{ text: string }>)[0].text;
      assert.match(text, /1\. \[m-2\].*Large archive/);
      assert.match(text, /2\. \[m-1\].*Small note/);
    });
  });

  it('executes gmail_batch_triage resolving existing and creating missing labels', async () => {
    const { mock, calls } = createMockGmail();
    await withMockedClient(mock, async (c) => {
      const res = await c.callTool({
        name: 'gmail_batch_triage',
        arguments: {
          messageIds: ['m-1', 'm-2'],
          addLabelNames: ['Newsletters', 'Custom/Team'],
          archiveInbox: true,
          markAsRead: true,
        },
      });
      assert.notEqual(res.isError, true);
      const text = (res.content as Array<{ text: string }>)[0].text;
      assert.match(text, /Successfully triaged 2 message\(s\)/);
      assert.equal(calls.batchModify.length, 1);
      const body = calls.batchModify[0].requestBody as { addLabelIds: string[]; removeLabelIds: string[] };
      assert.ok(body.addLabelIds.includes('Label_Newsletters'));
      assert.ok(body.addLabelIds.some((id) => id.startsWith('Label_New_')));
      assert.deepEqual(body.removeLabelIds, ['INBOX', 'UNREAD']);
    });
  });

  it('executes gmail_sync_taxonomy_labels idempotently', async () => {
    const { mock, calls } = createMockGmail();
    await withMockedClient(mock, async (c) => {
      const res = await c.callTool({ name: 'gmail_sync_taxonomy_labels', arguments: {} });
      assert.notEqual(res.isError, true);
      const text = (res.content as Array<{ text: string }>)[0].text;
      assert.match(text, /Label taxonomy synchronized \(7 labels total\)/);
      assert.equal(calls.labelsCreate.length, 6);
    });
  });

  it('executes gmail_create_filter, gmail_list_filters, and gmail_delete_filter', async () => {
    const { mock, calls } = createMockGmail();
    await withMockedClient(mock, async (c) => {
      const created = await c.callTool({
        name: 'gmail_create_filter',
        arguments: { from: 'ci@example.com', targetLabelName: 'Dev/CI', archiveInbox: true },
      });
      assert.notEqual(created.isError, true);
      assert.match((created.content as Array<{ text: string }>)[0].text, /flt-new/);
      assert.equal(calls.filtersCreate.length, 1);
      const reqBody = calls.filtersCreate[0].requestBody as { action: { removeLabelIds: string[] } };
      assert.deepEqual(reqBody.action.removeLabelIds, ['INBOX']);

      const listed = await c.callTool({ name: 'gmail_list_filters', arguments: {} });
      assert.notEqual(listed.isError, true);
      assert.match((listed.content as Array<{ text: string }>)[0].text, /flt-1/);

      const deleted = await c.callTool({ name: 'gmail_delete_filter', arguments: { filterId: 'flt-1' } });
      assert.notEqual(deleted.isError, true);
      assert.equal(calls.filtersDelete.length, 1);
      assert.equal(calls.filtersDelete[0].id, 'flt-1');
    });
  });

  it('executes gmail_inbox_summary and gmail_storage_audit', async () => {
    const { mock } = createMockGmail();
    await withMockedClient(mock, async (c) => {
      const summary = await c.callTool({ name: 'gmail_inbox_summary', arguments: {} });
      assert.notEqual(summary.isError, true);
      const summaryText = (summary.content as Array<{ text: string }>)[0].text;
      assert.match(summaryText, /2 message\(s\)/);
      assert.match(summaryText, /Forums:\s+0/);

      const audit = await c.callTool({ name: 'gmail_storage_audit', arguments: { minSizeMb: 5, maxResults: 10 } });
      assert.notEqual(audit.isError, true);
      const auditText = (audit.content as Array<{ text: string }>)[0].text;
      assert.match(auditText, /12\.0 MB/);
      assert.match(auditText, /Large archive/);
    });
  });

  it('sanitizes paths, tokens, and stack traces from API errors', async () => {
    const failingGmail = {
      users: {
        settings: {
          filters: {
            list: async () => {
              throw new Error(
                'Failed reading /home/alice/.google-mcp/credentials.json and /Users/bob/key.json with ya29.secretToken123 and 1//refreshToken456\n    at secretFn (/home/alice/app.js:10:1)'
              );
            },
          },
        },
      },
    };
    await withMockedClient(failingGmail, async (c) => {
      const res = await c.callTool({ name: 'gmail_list_filters', arguments: {} });
      assert.equal(res.isError, true);
      const text = (res.content as Array<{ text: string }>)[0].text;
      assert.ok(!text.includes('/home/alice'));
      assert.ok(!text.includes('/Users/bob'));
      assert.ok(!text.includes('ya29.secretToken123'));
      assert.ok(!text.includes('1//refreshToken456'));
      assert.ok(!text.includes('at secretFn'));
      assert.match(text, /\[REDACTED_PATH\]/);
      assert.match(text, /\[REDACTED_TOKEN\]/);
    });
  });
});
