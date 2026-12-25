/**
 * Zero-Network Mocked Unit Tests for Google Docs MCP Server Tools.
 *
 * Connects an in-memory MCP Client to `createDocsMcpServer` with mocked Docs v1 APIs,
 * exercising happy paths, table text extraction, missing documentId guards,
 * `formatSafeError` redaction, least-privilege scopes, and 1:1 `SKILL.md` parity for all 4 tools.
 *
 * @packageDocumentation
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { type docs_v1 } from 'googleapis';
import { DOCS_SCOPES } from '@google-mcp/shared';
import { createDocsMcpServer, extractTextFromDocument } from '../src/server.js';

interface TextToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

async function withMockDocsServer(
  mockDocs: unknown,
  fn: (client: Client) => Promise<void>
): Promise<void> {
  const server = createDocsMcpServer({
    ensureAuthenticated: () => null,
    getDocsClient: () => mockDocs as docs_v1.Docs,
  });
  const client = new Client({ name: 'docs-unit-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    await fn(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

describe('Google Docs MCP Server Mocked Unit Tests', () => {
  it('should declare least-privilege Docs scope and keep 1:1 SKILL.md tool parity', () => {
    assert.deepEqual(DOCS_SCOPES, ['https://www.googleapis.com/auth/documents']);
    const skillPath = new URL('../SKILL.md', import.meta.url);
    const skillContent = fs.readFileSync(skillPath, 'utf8');
    const expectedTools = [
      'docs_get_document',
      'docs_create_document',
      'docs_insert_text',
      'docs_replace_text',
    ];
    for (const toolName of expectedTools) {
      assert.ok(skillContent.includes(`\`${toolName}\``), `SKILL.md missing tool ${toolName}`);
    }
    assert.ok(skillContent.includes('DOCS_SCOPES'));
    assert.ok(skillContent.includes('npx -y google-docs-mcp auth'));
    assert.ok(
      skillContent.includes('| `docs_replace_text` | `false` / `true` / `false` / `true` |'),
      'SKILL.md missing updated docs_replace_text annotations'
    );
    assert.ok(
      !skillContent.includes('with `index: bodyLength`'),
      'SKILL.md Playbook C must not advise blind append at index: bodyLength'
    );
  });

  it('should extract plain text recursively from paragraphs and nested tables', () => {
    const elements: docs_v1.Schema$StructuralElement[] = [
      { paragraph: { elements: [{ textRun: { content: 'Intro\n' } }] } },
      {
        table: {
          tableRows: [
            {
              tableCells: [
                { content: [{ paragraph: { elements: [{ textRun: { content: 'A1 ' } }] } }] },
                { content: [{ paragraph: { elements: [{ textRun: { content: 'B1\n' } }] } }] },
              ],
            },
          ],
        },
      },
    ];
    assert.equal(extractTextFromDocument(elements), 'Intro\nA1 B1\n');
  });

  it('should return document metadata and extracted text via docs_get_document', async () => {
    const mockDocs = {
      documents: {
        get: async () => ({
          data: {
            documentId: 'doc-42',
            title: 'Design Spec',
            revisionId: 'rev-1',
            body: {
              content: [
                { paragraph: { elements: [{ textRun: { content: 'Hello Docs\n' } }] } },
                {
                  table: {
                    tableRows: [
                      {
                        tableCells: [
                          { content: [{ paragraph: { elements: [{ textRun: { content: 'Cell' } }] } }] },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          },
        }),
      },
    };

    await withMockDocsServer(mockDocs, async (client) => {
      const res = (await client.callTool({
        name: 'docs_get_document',
        arguments: { documentId: 'doc-42' },
      })) as TextToolResult;

      assert.strictEqual(res.isError, undefined);
      const parsed = JSON.parse(res.content[0].text) as {
        documentId: string;
        title: string;
        revisionId: string;
        bodyLength: number;
        plainText: string;
      };
      assert.equal(parsed.documentId, 'doc-42');
      assert.equal(parsed.title, 'Design Spec');
      assert.equal(parsed.revisionId, 'rev-1');
      assert.equal(parsed.plainText, 'Hello Docs\nCell');
      assert.equal(parsed.bodyLength, 'Hello Docs\nCell'.length);
    });
  });

  it('should create blank and pre-populated docs and reject missing documentId', async () => {
    const batchCalls: Array<Record<string, unknown>> = [];
    let nextId: string | undefined = 'doc-new';
    const mockDocs = {
      documents: {
        create: async () => ({
          data: {
            documentId: nextId,
            title: 'Kickoff',
          },
        }),
        batchUpdate: async (params: Record<string, unknown>) => {
          batchCalls.push(params);
          return { data: {} };
        },
      },
    };

    await withMockDocsServer(mockDocs, async (client) => {
      const blankRes = (await client.callTool({
        name: 'docs_create_document',
        arguments: { title: 'Kickoff' },
      })) as TextToolResult;
      const blank = JSON.parse(blankRes.content[0].text) as { status: string; documentUrl: string };
      assert.equal(blank.status, 'created');
      assert.equal(blank.documentUrl, 'https://docs.google.com/document/d/doc-new/edit');
      assert.equal(batchCalls.length, 0);

      const filledRes = (await client.callTool({
        name: 'docs_create_document',
        arguments: { title: 'Kickoff', initialContent: 'Agenda' },
      })) as TextToolResult;
      assert.strictEqual(filledRes.isError, undefined);
      assert.equal(batchCalls.length, 1);

      nextId = undefined;
      const errRes = (await client.callTool({
        name: 'docs_create_document',
        arguments: { title: 'Broken' },
      })) as TextToolResult;
      assert.strictEqual(errRes.isError, true);
      assert.match(errRes.content[0].text, /without a documentId/i);
    });
  });

  it('should insert text with default and custom indices via docs_insert_text', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const mockDocs = {
      documents: {
        batchUpdate: async (params: Record<string, unknown>) => {
          calls.push(params);
          return { data: {} };
        },
      },
    };

    await withMockDocsServer(mockDocs, async (client) => {
      const defaultRes = (await client.callTool({
        name: 'docs_insert_text',
        arguments: { documentId: 'doc-1', text: 'First ' },
      })) as TextToolResult;
      assert.equal(JSON.parse(defaultRes.content[0].text).index, 1);

      const customRes = (await client.callTool({
        name: 'docs_insert_text',
        arguments: { documentId: 'doc-1', text: 'Second', index: 7 },
      })) as TextToolResult;
      const custom = JSON.parse(customRes.content[0].text) as { insertedLength: number; index: number };
      assert.equal(custom.index, 7);
      assert.equal(custom.insertedLength, 6);
      assert.equal(calls.length, 2);
    });
  });

  it('should replace text with default matchCase true, false, and empty replacement', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const mockDocs = {
      documents: {
        batchUpdate: async (params: Record<string, unknown>) => {
          calls.push(params);
          return {
            data: {
              replies: [{ replaceAllText: { occurrencesChanged: 3 } }],
            },
          };
        },
      },
    };

    await withMockDocsServer(mockDocs, async (client) => {
      const res1 = (await client.callTool({
        name: 'docs_replace_text',
        arguments: { documentId: 'doc-1', targetText: '{{NAME}}', replacementText: 'Acme' },
      })) as TextToolResult;
      assert.equal(JSON.parse(res1.content[0].text).occurrencesChanged, 3);
      const req1 = (calls[0].requestBody as { requests: Array<{ replaceAllText: { containsText: { matchCase: boolean } } }> }).requests[0];
      assert.strictEqual(req1.replaceAllText.containsText.matchCase, true);

      const res2 = (await client.callTool({
        name: 'docs_replace_text',
        arguments: { documentId: 'doc-1', targetText: 'draft', replacementText: '', matchCase: false },
      })) as TextToolResult;
      assert.strictEqual(res2.isError, undefined);
      const req2 = (calls[1].requestBody as { requests: Array<{ replaceAllText: { containsText: { matchCase: boolean }; replaceText: string } }> }).requests[0];
      assert.strictEqual(req2.replaceAllText.containsText.matchCase, false);
      assert.strictEqual(req2.replaceAllText.replaceText, '');
    });
  });

  const leakyError = new Error(
    'API failed with ya29.secretAccessToken and 1//refreshSecretToken reading /home/alice/.google-mcp/credentials.json and C:\\Users\\alice\\gcp-oauth.keys.json\n    at internalFn (/home/alice/project/server.ts:42:7)'
  );

  const errorCases: Array<{ name: string; args: Record<string, unknown> }> = [
    { name: 'docs_get_document', args: { documentId: 'doc-1' } },
    { name: 'docs_create_document', args: { title: 'Test' } },
    { name: 'docs_insert_text', args: { documentId: 'doc-1', text: 'Hi' } },
    { name: 'docs_replace_text', args: { documentId: 'doc-1', targetText: 'a', replacementText: 'b' } },
  ];

  for (const { name, args } of errorCases) {
    it(`should redact tokens, paths, and stacks via formatSafeError in ${name}`, async () => {
      const failingDocs = {
        documents: {
          get: async () => {
            throw leakyError;
          },
          create: async () => {
            throw leakyError;
          },
          batchUpdate: async () => {
            throw leakyError;
          },
        },
      };

      await withMockDocsServer(failingDocs, async (client) => {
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
