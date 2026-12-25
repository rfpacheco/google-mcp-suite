/**
 * Integration & Offline Tests for Google Sheets MCP Server.
 *
 * Spawns `dist/server.js` as an isolated subprocess with dummy credentials,
 * verifying JSON-RPC 2.0 handshake, all 6 tools with 4 explicit boolean annotations,
 * sanitized error handling, symlink-safe CLI entrypoint detection, and `auth` subcommand routing
 * without contacting live Google APIs.
 *
 * @packageDocumentation
 */

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isAuthCliInvocation, isDirectExecution } from '../src/server.js';

interface JsonRpcMessage {
  jsonrpc: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: Record<string, unknown>;
}

const SERVER_DIST_PATH = fileURLToPath(new URL('../dist/server.js', import.meta.url));

class JsonRpcClient {
  private child: ReturnType<typeof spawn>;
  private rl: readline.Interface;
  private messageId = 0;
  private pending = new Map<number | string, (msg: JsonRpcMessage) => void>();

  constructor() {
    this.child = spawn('node', [SERVER_DIST_PATH], {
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

describe('Google Sheets MCP Server JSON-RPC Integration', () => {
  const client = new JsonRpcClient();

  after(() => {
    client.close();
  });

  it('should initialize and return server name and version', async () => {
    const resp = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-runner', version: '1.0.0' },
    });

    assert.ok(resp.result);
    const serverInfo = resp.result.serverInfo as { name: string; version: string };
    assert.equal(serverInfo.name, 'google-sheets-mcp');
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
      sheets_get_spreadsheet: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      sheets_read_values: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      sheets_create_spreadsheet: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      sheets_update_values: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      sheets_append_values: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      sheets_clear_values: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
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
    { name: 'sheets_get_spreadsheet', args: { spreadsheetId: 'sheet-123' } },
    { name: 'sheets_read_values', args: { spreadsheetId: 'sheet-123', range: 'A1:B2' } },
    { name: 'sheets_create_spreadsheet', args: { title: 'Test Sheet' } },
    { name: 'sheets_update_values', args: { spreadsheetId: 'sheet-123', range: 'A1', values: [['val']] } },
    { name: 'sheets_append_values', args: { spreadsheetId: 'sheet-123', range: 'A1', values: [['row2']] } },
    { name: 'sheets_clear_values', args: { spreadsheetId: 'sheet-123', range: 'A1:B2' } },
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
          text.includes('Error: Sheets credentials are not authenticated'),
        `Unexpected error text on ${name}: ${text}`
      );
      assert.ok(!text.includes('/home/'), `Leaked absolute path in ${name}: ${text}`);
      assert.ok(!text.includes('C:\\'), `Leaked Windows path in ${name}: ${text}`);
      assert.ok(!text.includes('ya29.'), `Leaked OAuth token in ${name}`);
    });
  }

  it('should resolve symlinks in isDirectExecution and detect auth CLI invocations', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-sheets-symlink-'));
    const linkPath = path.join(tmpDir, 'google-sheets-mcp');
    try {
      fs.symlinkSync(SERVER_DIST_PATH, linkPath);
      assert.strictEqual(isDirectExecution(pathToFileURL(SERVER_DIST_PATH).href, linkPath), true);
      assert.strictEqual(isDirectExecution(pathToFileURL(SERVER_DIST_PATH).href, undefined), false);
      assert.strictEqual(isAuthCliInvocation(['node', 'server.js', 'auth']), true);
      assert.strictEqual(isAuthCliInvocation(['node', 'server.js', '--auth']), true);
      assert.strictEqual(isAuthCliInvocation(['node', 'server.js']), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('should route `node dist/server.js auth` to interactive auth instead of Stdio server', async () => {
    const result = await new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn('node', [SERVER_DIST_PATH, 'auth'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          GOOGLE_OAUTH_PATH: '/nonexistent-oauth-keys-test.json',
          GOOGLE_CREDENTIALS_PATH: '/nonexistent-credentials-test.json',
        },
      });
      let output = '';
      const timer = setTimeout(() => child.kill(), 5000);
      child.stdout.on('data', (chunk) => {
        output += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        output += String(chunk);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve({ code, output });
      });
    });

    assert.strictEqual(result.code, 1);
    assert.match(result.output, /Missing Google Cloud OAuth Client Credentials/i);
  });
});
