/**
 * Integration & Offline Tests for Google Calendar MCP Server.
 *
 * Spawns `dist/server.js` as an isolated subprocess with dummy credentials,
 * verifying JSON-RPC 2.0 handshake, all 6 tools with 4 explicit boolean annotations,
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
import type { calendar_v3 } from 'googleapis';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createCalendarMcpServer } from '../src/server.js';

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

describe('Google Calendar MCP Server JSON-RPC Integration', () => {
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
    assert.equal(serverInfo.name, 'google-calendar-mcp');
    assert.equal(serverInfo.version, '1.1.0');
  });

  it('should list all 6 tools with 4 explicit boolean annotations matching specification', async () => {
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

    assert.equal(tools.length, 6);

    const expectedAnnotations: Record<
      string,
      {
        readOnlyHint: boolean;
        destructiveHint: boolean;
        idempotentHint: boolean;
        openWorldHint: boolean;
      }
    > = {
      calendar_list_calendars: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      calendar_list_events: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      calendar_get_event: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      calendar_create_event: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      calendar_update_event: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      calendar_delete_event: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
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
    { name: 'calendar_list_calendars', args: {} },
    { name: 'calendar_list_events', args: { calendarId: 'primary' } },
    { name: 'calendar_get_event', args: { eventId: 'evt-123' } },
    {
      name: 'calendar_create_event',
      args: {
        summary: 'Planning Session',
        start: '2026-11-28T14:00:00Z',
        end: '2026-11-28T15:00:00Z',
      },
    },
    {
      name: 'calendar_update_event',
      args: {
        eventId: 'evt-123',
        summary: 'Updated Planning Session',
      },
    },
    { name: 'calendar_delete_event', args: { eventId: 'evt-123' } },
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
          text.includes('Error: Calendar credentials are not authenticated'),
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

describe('Google Calendar MCP Server Symlink Entrypoint', () => {
  it('supports --help and Stdio initialize when invoked through a symlink', async () => {
    const serverPath = fileURLToPath(new URL('../dist/server.js', import.meta.url));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-mcp-symlink-'));
    const symlinkPath = path.join(tmpDir, 'google-calendar-mcp');
    let symlinkClient: JsonRpcClient | undefined;
    try {
      fs.symlinkSync(serverPath, symlinkPath);
      const helpOutput = execFileSync('node', [symlinkPath, '--help'], { encoding: 'utf8' });
      assert.match(helpOutput, /google-calendar-mcp auth/);
      assert.match(helpOutput, /CALENDAR_AUTH_PORT/);

      symlinkClient = new JsonRpcClient(symlinkPath);
      const resp = await symlinkClient.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'symlink-test', version: '1.0.0' },
      });
      const serverInfo = resp.result?.serverInfo as { name: string; version: string };
      assert.equal(serverInfo.name, 'google-calendar-mcp');
      assert.equal(serverInfo.version, '1.1.0');
    } finally {
      symlinkClient?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Google Calendar MCP Server Mocked Tool Handlers (Zero Network)', () => {
  async function withMockedClient(
    mockCalendar: unknown,
    run: (client: Client) => Promise<void>
  ): Promise<void> {
    const server = createCalendarMcpServer({
      ensureAuthenticated: () => null,
      getAuthenticatedCalendarClient: () => mockCalendar as calendar_v3.Calendar,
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

  it('executes all 6 calendar tool handlers with clean patch semantics', async () => {
    const insertedBodies: Array<Record<string, unknown>> = [];
    const patchedBodies: Array<Record<string, unknown>> = [];
    const deletedEvents: Array<Record<string, unknown>> = [];
    let getCalls = 0;

    const mockCalendar = {
      calendarList: {
        list: async () => ({
          data: {
            items: [{ id: 'primary', summary: 'Main', primary: true, timeZone: 'UTC', accessRole: 'owner' }],
          },
        }),
      },
      events: {
        list: async () => ({
          data: {
            items: [{ id: 'evt-1', summary: 'Standup', start: { dateTime: '2026-12-01T09:00:00Z' }, end: { dateTime: '2026-12-01T09:30:00Z' }, status: 'confirmed' }],
          },
        }),
        get: async () => {
          getCalls++;
          return { data: { id: 'evt-1', summary: 'Standup', status: 'confirmed' } };
        },
        insert: async (params: { requestBody: Record<string, unknown> }) => {
          insertedBodies.push(params.requestBody);
          return { data: { id: 'evt-new', ...params.requestBody, htmlLink: 'https://calendar.google.com/event/evt-new' } };
        },
        patch: async (params: { requestBody: Record<string, unknown> }) => {
          patchedBodies.push(params.requestBody);
          return { data: { id: 'evt-1', ...params.requestBody } };
        },
        delete: async (params: Record<string, unknown>) => {
          deletedEvents.push(params);
          return { data: {} };
        },
      },
    };

    await withMockedClient(mockCalendar, async (c) => {
      const cals = await c.callTool({ name: 'calendar_list_calendars', arguments: {} });
      assert.notEqual(cals.isError, true);
      assert.match((cals.content as Array<{ text: string }>)[0].text, /"count": 1/);

      const events = await c.callTool({ name: 'calendar_list_events', arguments: { calendarId: 'primary' } });
      assert.notEqual(events.isError, true);
      assert.match((events.content as Array<{ text: string }>)[0].text, /Standup/);

      const evt = await c.callTool({ name: 'calendar_get_event', arguments: { eventId: 'evt-1' } });
      assert.notEqual(evt.isError, true);
      assert.equal(getCalls, 1);

      const createdTimed = await c.callTool({
        name: 'calendar_create_event',
        arguments: {
          summary: 'Design Review',
          start: '2026-12-02T14:00:00Z',
          end: '2026-12-02T15:00:00Z',
          attendees: ['dev@example.com'],
        },
      });
      assert.notEqual(createdTimed.isError, true);
      assert.deepEqual(insertedBodies[0].start, { dateTime: '2026-12-02T14:00:00Z' });

      const createdAllDay = await c.callTool({
        name: 'calendar_create_event',
        arguments: { summary: 'Offsite', start: '2026-12-05', end: '2026-12-06' },
      });
      assert.notEqual(createdAllDay.isError, true);
      assert.deepEqual(insertedBodies[1].start, { date: '2026-12-05' });

      const updated = await c.callTool({
        name: 'calendar_update_event',
        arguments: { eventId: 'evt-1', summary: 'Updated Standup' },
      });
      assert.notEqual(updated.isError, true);
      assert.equal(getCalls, 1);
      assert.deepEqual(patchedBodies[0], { summary: 'Updated Standup' });

      const deleted = await c.callTool({ name: 'calendar_delete_event', arguments: { eventId: 'evt-1' } });
      assert.notEqual(deleted.isError, true);
      assert.equal(deletedEvents.length, 1);
      assert.equal(deletedEvents[0].eventId, 'evt-1');
    });
  });

  it('sanitizes paths, tokens, and stack traces from API errors', async () => {
    const failingCalendar = {
      calendarList: {
        list: async () => {
          throw new Error(
            'Auth failed at /home/alice/.google-mcp/credentials.json token=ya29.calSecret 1//calRefresh\n    at calFn (/home/alice/x.js:1:1)'
          );
        },
      },
    };
    await withMockedClient(failingCalendar, async (c) => {
      const res = await c.callTool({ name: 'calendar_list_calendars', arguments: {} });
      assert.equal(res.isError, true);
      const text = (res.content as Array<{ text: string }>)[0].text;
      assert.ok(!text.includes('/home/alice'));
      assert.ok(!text.includes('ya29.calSecret'));
      assert.ok(!text.includes('1//calRefresh'));
      assert.ok(!text.includes('at calFn'));
      assert.match(text, /\[REDACTED_PATH\]/);
      assert.match(text, /\[REDACTED_TOKEN\]/);
    });
  });
});
