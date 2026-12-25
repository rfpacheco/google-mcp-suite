/**
 * Integration & Offline Tests for Google Tasks MCP Server.
 *
 * Spawns `dist/server.js` as an isolated subprocess with dummy credentials,
 * verifying JSON-RPC 2.0 handshake, all 8 tools with 4 explicit boolean annotations,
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
import type { tasks_v1, calendar_v3 } from 'googleapis';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createTasksMcpServer } from '../src/server.js';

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

describe('Google Tasks MCP Server JSON-RPC Integration', () => {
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
    assert.equal(serverInfo.name, 'google-tasks-mcp');
    assert.equal(serverInfo.version, '1.1.0');
  });

  it('should list all 8 tools with 4 explicit boolean annotations matching specification', async () => {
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
      tasks_list_tasklists: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      tasks_list_tasks: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      tasks_get_task: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      tasks_create_task: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      tasks_update_task: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      tasks_delete_task: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      tasks_create_from_calendar_event: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      tasks_sync_due_to_calendar: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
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
    { name: 'tasks_list_tasklists', args: {} },
    { name: 'tasks_list_tasks', args: { tasklist: '@default' } },
    { name: 'tasks_get_task', args: { tasklist: '@default', taskId: 'task-123' } },
    {
      name: 'tasks_create_task',
      args: {
        tasklist: '@default',
        title: 'Review Project Roadmap',
      },
    },
    {
      name: 'tasks_update_task',
      args: {
        tasklist: '@default',
        taskId: 'task-123',
        title: 'Updated Project Roadmap',
        status: 'completed',
      },
    },
    { name: 'tasks_delete_task', args: { tasklist: '@default', taskId: 'task-123' } },
    {
      name: 'tasks_create_from_calendar_event',
      args: {
        calendarId: 'primary',
        eventId: 'evt-456',
      },
    },
    {
      name: 'tasks_sync_due_to_calendar',
      args: {
        tasklist: '@default',
        taskId: 'task-123',
      },
    },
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
          text.includes('Error: Tasks credentials are not authenticated'),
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

describe('Google Tasks MCP Server Symlink Entrypoint', () => {
  it('supports --help and Stdio initialize when invoked through a symlink', async () => {
    const serverPath = fileURLToPath(new URL('../dist/server.js', import.meta.url));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-mcp-symlink-'));
    const symlinkPath = path.join(tmpDir, 'google-tasks-mcp');
    let symlinkClient: JsonRpcClient | undefined;
    try {
      fs.symlinkSync(serverPath, symlinkPath);
      const helpOutput = execFileSync('node', [symlinkPath, '--help'], { encoding: 'utf8' });
      assert.match(helpOutput, /google-tasks-mcp auth/);
      assert.match(helpOutput, /TASKS_AUTH_PORT/);

      symlinkClient = new JsonRpcClient(symlinkPath);
      const resp = await symlinkClient.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'symlink-test', version: '1.0.0' },
      });
      const serverInfo = resp.result?.serverInfo as { name: string; version: string };
      assert.equal(serverInfo.name, 'google-tasks-mcp');
      assert.equal(serverInfo.version, '1.1.0');
    } finally {
      symlinkClient?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Google Tasks MCP Server Mocked Tool Handlers (Zero Network)', () => {
  async function withMockedClient(
    mockTasks: unknown,
    mockCalendar: unknown,
    run: (client: Client) => Promise<void>
  ): Promise<void> {
    const server = createTasksMcpServer({
      ensureAuthenticated: () => null,
      getAuthenticatedTasksClient: () => mockTasks as tasks_v1.Tasks,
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

  it('executes all 8 tasks and cross-service tools with due-date validation', async () => {
    const insertedTasks: Array<Record<string, unknown>> = [];
    const insertedEvents: Array<Record<string, unknown>> = [];
    const deletedTasks: Array<Record<string, unknown>> = [];

    const tasksById: Record<string, tasks_v1.Schema$Task> = {
      't-due': { id: 't-due', title: 'Write docs', due: '2026-12-10T10:00:00.000Z', notes: 'Add examples', status: 'needsAction' },
      't-nodue': { id: 't-nodue', title: 'Someday item', status: 'needsAction' },
      't-bad': { id: 't-bad', title: 'Broken due', due: 'not-a-date', status: 'needsAction' },
    };

    const mockTasks = {
      tasklists: {
        list: async () => ({ data: { items: [{ id: '@default', title: 'My Tasks', updated: '2026-12-01T00:00:00Z' }] } }),
      },
      tasks: {
        list: async () => ({ data: { items: [tasksById['t-due']] } }),
        get: async (params: { task: string }) => ({ data: tasksById[params.task] ?? tasksById['t-due'] }),
        insert: async (params: { requestBody: Record<string, unknown> }) => {
          insertedTasks.push(params.requestBody);
          return { data: { id: 't-new', ...params.requestBody } };
        },
        patch: async (params: { task: string; requestBody: Record<string, unknown> }) => ({
          data: { id: params.task, ...params.requestBody },
        }),
        delete: async (params: Record<string, unknown>) => {
          deletedTasks.push(params);
          return { data: {} };
        },
      },
    };

    const mockCalendar = {
      events: {
        get: async () => ({
          data: {
            id: 'evt-42',
            summary: 'Architecture Sync',
            start: { dateTime: '2026-12-11T15:00:00Z' },
            location: 'Room A',
            htmlLink: 'https://calendar.google.com/event/evt-42',
            description: 'Review suite',
          },
        }),
        insert: async (params: { requestBody: Record<string, unknown> }) => {
          insertedEvents.push(params.requestBody);
          return {
            data: {
              id: 'evt-reminder',
              start: params.requestBody.start,
              end: params.requestBody.end,
              htmlLink: 'https://calendar.google.com/event/evt-reminder',
            },
          };
        },
      },
    };

    await withMockedClient(mockTasks, mockCalendar, async (c) => {
      assert.notEqual((await c.callTool({ name: 'tasks_list_tasklists', arguments: {} })).isError, true);
      assert.notEqual((await c.callTool({ name: 'tasks_list_tasks', arguments: {} })).isError, true);
      assert.notEqual((await c.callTool({ name: 'tasks_get_task', arguments: { taskId: 't-due' } })).isError, true);

      const created = await c.callTool({ name: 'tasks_create_task', arguments: { title: 'Ship v1.0.1' } });
      assert.notEqual(created.isError, true);

      const updated = await c.callTool({
        name: 'tasks_update_task',
        arguments: { taskId: 't-due', status: 'completed' },
      });
      assert.notEqual(updated.isError, true);

      const fromEvt = await c.callTool({
        name: 'tasks_create_from_calendar_event',
        arguments: { calendarId: 'primary', eventId: 'evt-42' },
      });
      assert.notEqual(fromEvt.isError, true);
      assert.equal(insertedTasks[1].title, 'Architecture Sync');
      assert.equal(insertedTasks[1].due, '2026-12-11T15:00:00.000Z');

      const synced = await c.callTool({
        name: 'tasks_sync_due_to_calendar',
        arguments: { taskId: 't-due', durationMinutes: 45 },
      });
      assert.notEqual(synced.isError, true);
      assert.equal(insertedEvents.length, 1);
      assert.deepEqual(insertedEvents[0].end, { dateTime: '2026-12-10T10:45:00.000Z' });

      const missingDue = await c.callTool({
        name: 'tasks_sync_due_to_calendar',
        arguments: { taskId: 't-nodue' },
      });
      assert.equal(missingDue.isError, true);
      assert.match((missingDue.content as Array<{ text: string }>)[0].text, /does not have a due date/);

      const invalidDue = await c.callTool({
        name: 'tasks_sync_due_to_calendar',
        arguments: { taskId: 't-bad' },
      });
      assert.equal(invalidDue.isError, true);
      assert.match((invalidDue.content as Array<{ text: string }>)[0].text, /invalid due date/);

      const deleted = await c.callTool({ name: 'tasks_delete_task', arguments: { taskId: 't-due' } });
      assert.notEqual(deleted.isError, true);
      assert.equal(deletedTasks.length, 1);
    });
  });

  it('sanitizes paths, tokens, and stack traces from API errors', async () => {
    const failingTasks = {
      tasklists: {
        list: async () => {
          throw new Error(
            'Tasks error /home/alice/.google-mcp/credentials.json ya29.tasksSecret 1//tasksRefresh\n    at tasksFn (/home/alice/t.js:5:2)'
          );
        },
      },
    };
    await withMockedClient(failingTasks, {}, async (c) => {
      const res = await c.callTool({ name: 'tasks_list_tasklists', arguments: {} });
      assert.equal(res.isError, true);
      const text = (res.content as Array<{ text: string }>)[0].text;
      assert.ok(!text.includes('/home/alice'));
      assert.ok(!text.includes('ya29.tasksSecret'));
      assert.ok(!text.includes('1//tasksRefresh'));
      assert.ok(!text.includes('at tasksFn'));
      assert.match(text, /\[REDACTED_PATH\]/);
      assert.match(text, /\[REDACTED_TOKEN\]/);
    });
  });
});
