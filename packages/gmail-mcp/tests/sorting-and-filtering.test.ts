/**
 * Unit Tests for Gmail Sorting, Filtering, Query Building, and Taxonomy.
 *
 * Exercises pure logic without performing any network requests or Gmail I/O.
 *
 * @packageDocumentation
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GmailQueryBuilder,
  GmailSorter,
  GmailFilterTemplates,
  RECOMMENDED_LABEL_TAXONOMY,
  GMAIL_SYSTEM_LABELS,
  GMAIL_SMART_CATEGORIES,
} from '../src/sorting-and-filtering/index.js';
import type { EmailSummary } from '../src/sorting-and-filtering/sorter.js';
import { isProtected, resolvePurgeMode } from '../src/scripts/purge-safe.js';
import { loadRulesConfig, loadPurgeConfig } from '../src/utils/config-loader.js';

describe('GmailQueryBuilder', () => {
  it('should build a query with basic criteria', () => {
    const query = GmailQueryBuilder.build({
      from: 'alerts@service.com',
      to: 'me@company.com',
      subject: 'Security Alert',
      hasAttachment: true,
      isUnread: true,
    });
    assert.match(query, /from:alerts@service\.com/);
    assert.match(query, /to:me@company\.com/);
    assert.match(query, /subject:"Security Alert"/);
    assert.match(query, /has:attachment/);
    assert.match(query, /is:unread/);
  });

  it('should return empty string for empty criteria', () => {
    const query = GmailQueryBuilder.build({});
    assert.equal(query, '');
  });

  it('should handle date filters and smart categories', () => {
    const query = GmailQueryBuilder.build({
      afterDate: '2026/01/01',
      beforeDate: '2026/12/31',
      category: 'promotions',
      label: 'INBOX',
    });
    assert.match(query, /after:2026\/01\/01/);
    assert.match(query, /before:2026\/12\/31/);
    assert.match(query, /category:promotions/);
    assert.match(query, /label:INBOX/);
  });

  it('should handle exact phrase and excluded terms', () => {
    const query = GmailQueryBuilder.build({
      exactPhrase: 'confidential report',
      excludeText: 'spam',
    });
    assert.match(query, /"confidential report"/);
    assert.match(query, /-spam/);
  });
});

describe('GmailSorter', () => {
  const sampleEmails: EmailSummary[] = [
    {
      id: 'msg-1',
      from: 'alice@alpha.com',
      subject: 'Beta testing',
      date: '2026-05-10T10:00:00Z',
      sizeEstimate: 5000,
      labelIds: ['INBOX', 'UNREAD'],
    },
    {
      id: 'msg-2',
      from: 'charlie@gamma.com',
      subject: 'Alpha launch',
      date: '2026-05-12T10:00:00Z',
      sizeEstimate: 20000,
      labelIds: ['INBOX', 'IMPORTANT'],
    },
    {
      id: 'msg-3',
      from: 'bob@beta.com',
      subject: 'Gamma status',
      date: '2026-05-01T10:00:00Z',
      sizeEstimate: 12000,
      labelIds: ['INBOX'],
    },
  ];

  it('should sort by date descending (newest first)', () => {
    const sorted = GmailSorter.sort(sampleEmails, { field: 'date', direction: 'desc' });
    assert.equal(sorted[0].id, 'msg-2');
    assert.equal(sorted[1].id, 'msg-1');
    assert.equal(sorted[2].id, 'msg-3');
  });

  it('should sort by date ascending (oldest first)', () => {
    const sorted = GmailSorter.sort(sampleEmails, { field: 'date', direction: 'asc' });
    assert.equal(sorted[0].id, 'msg-3');
    assert.equal(sorted[1].id, 'msg-1');
    assert.equal(sorted[2].id, 'msg-2');
  });

  it('should sort by size descending (largest first)', () => {
    const sorted = GmailSorter.sort(sampleEmails, { field: 'size', direction: 'desc' });
    assert.equal(sorted[0].id, 'msg-2'); // 20000
    assert.equal(sorted[1].id, 'msg-3'); // 12000
    assert.equal(sorted[2].id, 'msg-1'); // 5000
  });

  it('should sort by from ascending (alphabetical sender)', () => {
    const sorted = GmailSorter.sort(sampleEmails, { field: 'from', direction: 'asc' });
    assert.equal(sorted[0].id, 'msg-1'); // alice
    assert.equal(sorted[1].id, 'msg-3'); // bob
    assert.equal(sorted[2].id, 'msg-2'); // charlie
  });

  it('should sort by subject ascending', () => {
    const sorted = GmailSorter.sort(sampleEmails, { field: 'subject', direction: 'asc' });
    assert.equal(sorted[0].id, 'msg-2'); // Alpha launch
    assert.equal(sorted[1].id, 'msg-1'); // Beta testing
    assert.equal(sorted[2].id, 'msg-3'); // Gamma status
  });

  it('should sort by unreadPriority (unread messages prioritized)', () => {
    const sorted = GmailSorter.sort(sampleEmails, { field: 'unreadPriority', direction: 'desc' });
    assert.equal(sorted[0].id, 'msg-1'); // contains UNREAD
  });

  it('should sort by importance (starred/important prioritized)', () => {
    const sorted = GmailSorter.sort(sampleEmails, { field: 'importance', direction: 'desc' });
    assert.equal(sorted[0].id, 'msg-2'); // contains STARRED
  });

  it('should group emails by sender', () => {
    const grouped = GmailSorter.group(sampleEmails, 'sender');
    assert.equal(grouped.size, 3);
    assert.ok(grouped.has('alice@alpha.com'));
  });

  it('should group emails by fromDomain', () => {
    const grouped = GmailSorter.group(sampleEmails, 'fromDomain');
    assert.ok(grouped.has('alpha.com'));
    assert.ok(grouped.has('beta.com'));
    assert.ok(grouped.has('gamma.com'));
  });
});

describe('GmailFilterTemplates', () => {
  it('should generate financialInvoicesAndReceipts template with archive & label', () => {
    const filter = GmailFilterTemplates.create('financialInvoicesAndReceipts', {
      labelId: 'Label_Finance',
      archive: true,
      markImportant: true,
    });
    assert.ok(filter.action.addLabelIds?.includes('Label_Finance'));
    assert.ok(filter.action.addLabelIds?.includes('IMPORTANT'));
    assert.ok(filter.action.removeLabelIds?.includes('INBOX'));
  });

  it('should generate automatedSystemAlerts with markAsRead', () => {
    const filter = GmailFilterTemplates.create('automatedSystemAlerts', {
      subjectPattern: '[CRITICAL]',
      markAsRead: true,
    });
    assert.ok(filter.action.removeLabelIds?.includes('UNREAD'));
    assert.equal(filter.criteria.subject, '[CRITICAL]');
  });
});

describe('RECOMMENDED_LABEL_TAXONOMY', () => {
  it('should contain standardized baseline labels', () => {
    assert.ok(Array.isArray(RECOMMENDED_LABEL_TAXONOMY));
    assert.ok(RECOMMENDED_LABEL_TAXONOMY.length >= 7);
    const names = RECOMMENDED_LABEL_TAXONOMY.map((l) => l.name);
    assert.ok(names.includes('Projects'));
    assert.ok(names.includes('Finance/Invoices'));
    assert.ok(names.includes('Newsletters'));
  });

  it('should have valid constants for system labels and smart categories', () => {
    assert.equal(GMAIL_SYSTEM_LABELS.INBOX, 'INBOX');
    assert.equal(GMAIL_SYSTEM_LABELS.UNREAD, 'UNREAD');
    assert.equal(GMAIL_SMART_CATEGORIES.PROMOTIONS, 'CATEGORY_PROMOTIONS');
  });
});

describe('purge-safe helpers', () => {
  it('defaults to dry-run unless --execute is explicitly passed without --dry-run', () => {
    assert.deepEqual(resolvePurgeMode([]), { isExecute: false, isDryRun: true });
    assert.deepEqual(resolvePurgeMode(['--dry-run']), { isExecute: false, isDryRun: true });
    assert.deepEqual(resolvePurgeMode(['--execute']), { isExecute: true, isDryRun: false });
    assert.deepEqual(resolvePurgeMode(['--execute', '--dry-run']), { isExecute: true, isDryRun: true });
  });

  it('matches protection whitelist patterns case-insensitively across headers', () => {
    const patterns = ['tax-advisor', 'important-client.com'];
    assert.equal(isProtected('noreply@example.com', 'me@example.com', '', 'Newsletter', patterns), false);
    assert.equal(isProtected('billing@IMPORTANT-CLIENT.com', 'me@example.com', '', 'Hello', patterns), true);
    assert.equal(isProtected('sender@example.com', 'me@example.com', 'Tax-Advisor@firm.org', 'Update', patterns), true);
    assert.equal(isProtected('sender@example.com', 'me@example.com', '', '2026 TAX-ADVISOR receipt', patterns), true);
    assert.equal(isProtected('sender@example.com', 'me@example.com', '', 'Anything', []), false);
  });
});

describe('config-loader fallback hierarchy (tmpdir fixtures)', () => {
  function withTmpLayout(run: (ctx: { pkgRoot: string; legacyRoot: string }) => void): void {
    const legacyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-config-loader-'));
    const pkgRoot = path.join(legacyRoot, 'packages', 'gmail-mcp');
    fs.mkdirSync(path.join(pkgRoot, 'config'), { recursive: true });
    fs.mkdirSync(path.join(legacyRoot, 'config'), { recursive: true });
    try {
      run({ pkgRoot, legacyRoot });
    } finally {
      fs.rmSync(legacyRoot, { recursive: true, force: true });
    }
  }

  it('prefers package-local rules/purge over legacy root and example templates', () => {
    withTmpLayout(({ pkgRoot, legacyRoot }) => {
      fs.writeFileSync(
        path.join(pkgRoot, 'config', 'rules.local.json'),
        JSON.stringify({ labelRenameMap: { A: 'pkg' }, automatedRules: [] })
      );
      fs.writeFileSync(
        path.join(legacyRoot, 'config', 'rules.local.json'),
        JSON.stringify({ labelRenameMap: { A: 'legacy' }, automatedRules: [] })
      );
      fs.writeFileSync(
        path.join(pkgRoot, 'config', 'rules.example.json'),
        JSON.stringify({ labelRenameMap: { A: 'example' }, automatedRules: [] })
      );
      fs.writeFileSync(
        path.join(pkgRoot, 'config', 'purge.local.json'),
        JSON.stringify({ protectionPatterns: ['pkg-keep'] })
      );
      fs.writeFileSync(
        path.join(legacyRoot, 'config', 'purge.local.json'),
        JSON.stringify({ protectionPatterns: ['legacy-keep'] })
      );
      fs.writeFileSync(
        path.join(pkgRoot, 'config', 'purge.example.json'),
        JSON.stringify({ protectionPatterns: ['example-keep'] })
      );

      assert.equal(loadRulesConfig({ packageRoot: pkgRoot }).labelRenameMap.A, 'pkg');
      assert.deepEqual(loadPurgeConfig({ packageRoot: pkgRoot }).protectionPatterns, ['pkg-keep']);
    });
  });

  it('falls back to legacy monorepo root ../../config/*.local.json before *.example.json', () => {
    withTmpLayout(({ pkgRoot, legacyRoot }) => {
      fs.writeFileSync(
        path.join(legacyRoot, 'config', 'rules.local.json'),
        JSON.stringify({ labelRenameMap: { A: 'legacy' }, automatedRules: [] })
      );
      fs.writeFileSync(
        path.join(pkgRoot, 'config', 'rules.example.json'),
        JSON.stringify({ labelRenameMap: { A: 'example' }, automatedRules: [] })
      );
      fs.writeFileSync(
        path.join(legacyRoot, 'config', 'purge.local.json'),
        JSON.stringify({ protectionPatterns: ['legacy-keep'] })
      );
      fs.writeFileSync(
        path.join(pkgRoot, 'config', 'purge.example.json'),
        JSON.stringify({ protectionPatterns: ['example-keep'] })
      );

      assert.equal(loadRulesConfig({ packageRoot: pkgRoot }).labelRenameMap.A, 'legacy');
      assert.deepEqual(loadPurgeConfig({ packageRoot: pkgRoot }).protectionPatterns, ['legacy-keep']);
    });
  });

  it('falls back to package *.example.json and then safe defaults when no local configs exist', () => {
    withTmpLayout(({ pkgRoot }) => {
      assert.deepEqual(loadRulesConfig({ packageRoot: pkgRoot }), {
        labelRenameMap: {},
        automatedRules: [],
        senderTriageMappings: [],
      });
      assert.deepEqual(loadPurgeConfig({ packageRoot: pkgRoot }), {
        protectionPatterns: [],
        candidateQuery: 'older_than:5y',
        candidateIds: [],
      });

      fs.writeFileSync(
        path.join(pkgRoot, 'config', 'rules.example.json'),
        JSON.stringify({ labelRenameMap: { A: 'example' }, automatedRules: [] })
      );
      fs.writeFileSync(
        path.join(pkgRoot, 'config', 'purge.example.json'),
        JSON.stringify({ protectionPatterns: ['example-keep'] })
      );

      assert.equal(loadRulesConfig({ packageRoot: pkgRoot }).labelRenameMap.A, 'example');
      assert.deepEqual(loadPurgeConfig({ packageRoot: pkgRoot }).protectionPatterns, ['example-keep']);
    });
  });
});
