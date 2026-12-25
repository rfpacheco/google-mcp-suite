/**
 * Offline Unit Tests for @google-mcp/shared.
 *
 * Verifies scope definitions, credentials and paths resolution,
 * token persistence permissions, offline OAuth2 client initialization,
 * and error sanitization routines without making any network calls.
 *
 * @packageDocumentation
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRIMARY_CONFIG_DIR,
  LEGACY_GMAIL_CONFIG_DIR,
  GMAIL_SCOPES,
  CALENDAR_SCOPES,
  DRIVE_SCOPES,
  DOCS_SCOPES,
  SHEETS_SCOPES,
  TASKS_SCOPES,
  NOTES_SCOPES,
  ALL_GOOGLE_SCOPES,
  SERVICE_SCOPES,
  formatSafeError,
  ensureAuthenticated,
  getConfigDir,
  getOauthKeysPath,
  getCredentialsPath,
  checkCredentialsStatus,
  saveCredentials,
  getAuthenticatedOAuth2Client,
} from '../src/index.js';

const ENV_KEYS = [
  'GOOGLE_OAUTH_PATH',
  'GMAIL_OAUTH_PATH',
  'GOOGLE_CREDENTIALS_PATH',
  'GMAIL_CREDENTIALS_PATH',
  'GOOGLE_CONFIG_DIR',
  'GMAIL_CONFIG_DIR',
] as const;

/**
 * Runs a callback with an isolated temporary directory and snapshots/restores OAuth env vars.
 *
 * @param fn - Callback receiving the temporary directory path.
 */
function withTempEnv(fn: (tmpDir: string) => void): void {
  const snapshot = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    snapshot.set(key, process.env[key]);
    delete process.env[key];
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-mcp-shared-test-'));
  try {
    fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    for (const [key, value] of snapshot.entries()) {
      if (value !== undefined) {
        process.env[key] = value;
      } else {
        delete process.env[key];
      }
    }
  }
}

describe('@google-mcp/shared Scope Definitions', () => {
  it('should define distinct, valid Google OAuth scopes for each server', () => {
    assert.ok(GMAIL_SCOPES.length >= 2, 'Gmail requires at least 2 scopes');
    assert.ok(CALENDAR_SCOPES.length >= 1, 'Calendar requires at least 1 scope');
    assert.ok(DRIVE_SCOPES.length >= 1, 'Drive requires at least 1 scope');
    assert.ok(DOCS_SCOPES.length >= 1, 'Docs requires at least 1 scope');
    assert.ok(SHEETS_SCOPES.length >= 1, 'Sheets requires at least 1 scope');
    assert.ok(TASKS_SCOPES.length >= 1, 'Tasks requires at least 1 scope');
    assert.ok(NOTES_SCOPES.length >= 1, 'Notes requires at least 1 scope');

    for (const scope of ALL_GOOGLE_SCOPES) {
      assert.ok(
        scope.startsWith('https://www.googleapis.com/auth/'),
        `Invalid scope format: ${scope}`
      );
    }
    assert.equal(
      new Set(ALL_GOOGLE_SCOPES).size,
      ALL_GOOGLE_SCOPES.length,
      'ALL_GOOGLE_SCOPES must not contain duplicates'
    );
  });

  it('should include all consumer suite scopes in ALL_GOOGLE_SCOPES and exclude NOTES_SCOPES', () => {
    for (const s of GMAIL_SCOPES) {
      assert.ok(ALL_GOOGLE_SCOPES.includes(s));
    }
    for (const s of CALENDAR_SCOPES) {
      assert.ok(ALL_GOOGLE_SCOPES.includes(s));
    }
    for (const s of DRIVE_SCOPES) {
      assert.ok(ALL_GOOGLE_SCOPES.includes(s));
    }
    for (const s of DOCS_SCOPES) {
      assert.ok(ALL_GOOGLE_SCOPES.includes(s));
    }
    for (const s of SHEETS_SCOPES) {
      assert.ok(ALL_GOOGLE_SCOPES.includes(s));
    }
    for (const s of TASKS_SCOPES) {
      assert.ok(ALL_GOOGLE_SCOPES.includes(s));
    }
    // NOTES_SCOPES excluded from ALL_GOOGLE_SCOPES because Google Keep requires Google Workspace enterprise delegation
    for (const s of NOTES_SCOPES) {
      assert.ok(
        !ALL_GOOGLE_SCOPES.includes(s),
        `Keep scope ${s} should be excluded from ALL_GOOGLE_SCOPES`
      );
    }
  });

  it('should map all 8 service identifiers correctly in SERVICE_SCOPES', () => {
    assert.deepEqual(SERVICE_SCOPES.gmail, GMAIL_SCOPES);
    assert.deepEqual(SERVICE_SCOPES.calendar, CALENDAR_SCOPES);
    assert.deepEqual(SERVICE_SCOPES.drive, DRIVE_SCOPES);
    assert.deepEqual(SERVICE_SCOPES.docs, DOCS_SCOPES);
    assert.deepEqual(SERVICE_SCOPES.sheets, SHEETS_SCOPES);
    assert.deepEqual(SERVICE_SCOPES.tasks, TASKS_SCOPES);
    assert.deepEqual(SERVICE_SCOPES.notes, NOTES_SCOPES);
    assert.deepEqual(SERVICE_SCOPES.suite, ALL_GOOGLE_SCOPES);
  });
});

describe('@google-mcp/shared Error Sanitization', () => {
  it('should redact Unix paths, file:// URIs, Windows paths, tokens, and stack traces', () => {
    const rawError = new Error(
      [
        'Failed reading /home/user/project/secret.ts',
        'mac=/Users/alice/keys.json',
        'root=/root/.config/app.json',
        'tmp=/tmp/oauth-cache.json',
        'var=/var/run/token.sock',
        'opt=/opt/google/creds.json',
        'etc=/etc/secrets/client.json',
        'priv=/private/var/folders/ab/token.json',
        'uri=file:///home/alice/.google-mcp/credentials.json',
        'win=C:\\Users\\Admin\\AppData\\creds.json',
        'url=https://www.googleapis.com/gmail/v1/users/me/messages',
        'ya29.a0AfH6SMBar.fake_access',
        '1//0eFakeRefreshToken-123',
        'GOCSPX-fakeClientSecret_999',
        'Authorization: bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
        '{"access_token":"secretA","refresh_token":"secretR","client_secret":"secretC","id_token":"secretI"}',
        'cb?access_token=qsAccess&refresh_token=qsRefresh&client_secret=qsClient&id_token=qsId',
      ].join(' ') +
        '\n    at Object.run (/home/user/code.ts:12:34)\n    at process.run (node:internal:1)'
    );

    const safeResp = formatSafeError(rawError, 'test_context');
    assert.equal(safeResp.isError, true);
    assert.equal(safeResp.content.length, 1);

    const text = safeResp.content[0].text;
    const forbidden = [
      '/home/user',
      '/Users/alice',
      '/root/.config',
      '/tmp/oauth-cache.json',
      '/var/run/token.sock',
      '/opt/google/creds.json',
      '/etc/secrets/client.json',
      '/private/var/folders',
      'file:///home/alice',
      'C:\\Users\\Admin',
      'ya29.a0AfH6SMBar',
      '1//0eFakeRefreshToken-123',
      'GOCSPX-fakeClientSecret_999',
      'eyJhbGciOiJIUzI1NiJ9',
      'secretA',
      'secretR',
      'secretC',
      'secretI',
      'qsAccess',
      'qsRefresh',
      'qsClient',
      'qsId',
      '\n    at ',
    ];
    for (const needle of forbidden) {
      assert.ok(!text.includes(needle), `Sensitive value was not redacted: ${needle}`);
    }

    assert.ok(
      text.includes('https://www.googleapis.com/gmail/v1/users/me/messages'),
      'Standard HTTPS API URL should be preserved'
    );
    assert.ok(text.includes('[REDACTED_PATH]'));
    assert.ok(text.includes('Bearer [REDACTED_TOKEN]'));
    assert.ok(text.includes('"access_token":"[REDACTED_TOKEN]"'));
    assert.ok(text.includes('id_token=[REDACTED_TOKEN]'));
  });

  it('should strip CRLF stack traces and handle string and error-like object inputs', () => {
    const crlfResp = formatSafeError(
      'Boom at /tmp/leak.json\r\n    at handler (/tmp/server.ts:10:2)',
      'string_err'
    );
    assert.equal(crlfResp.content[0].text, 'Error during string_err: Boom at [REDACTED_PATH]');

    const objResp = formatSafeError(
      { message: 'Token rejected: Bearer abc.def.ghi' },
      'object_err'
    );
    assert.equal(
      objResp.content[0].text,
      'Error during object_err: Token rejected: Bearer [REDACTED_TOKEN]'
    );
  });

  it('should format clean auth requirement errors via ensureAuthenticated', () => {
    withTempEnv((tmpDir) => {
      const missingKeys = path.join(tmpDir, 'missing-keys.json');
      const missingCreds = path.join(tmpDir, 'missing-creds.json');
      process.env.GOOGLE_OAUTH_PATH = missingKeys;
      process.env.GOOGLE_CREDENTIALS_PATH = missingCreds;

      const noKeysResp = ensureAuthenticated('Test Server', 'npm run auth:test');
      assert.ok(noKeysResp);
      assert.equal(noKeysResp.isError, true);
      assert.ok(!noKeysResp.content[0].text.includes(tmpDir));
      assert.ok(noKeysResp.content[0].text.includes('Missing Google Cloud OAuth Client credentials'));

      fs.writeFileSync(missingKeys, JSON.stringify({ installed: { client_id: 'a', client_secret: 'b' } }));
      const noTokensResp = ensureAuthenticated('Test Server', 'npm run auth:test');
      assert.ok(noTokensResp);
      assert.equal(noTokensResp.isError, true);
      assert.ok(!noTokensResp.content[0].text.includes(tmpDir));
      assert.ok(noTokensResp.content[0].text.includes('Test Server'));
      assert.ok(noTokensResp.content[0].text.includes('npm run auth:test'));

      fs.writeFileSync(missingCreds, JSON.stringify({ access_token: 'dummy' }));
      assert.equal(ensureAuthenticated('Test Server', 'npm run auth:test'), null);
    });
  });

  it('should redact WSL, macOS, Linux, UNC, Windows, and spaced paths (quoted & unquoted) while preserving URLs and labels', () => {
    const cases: Array<{ label: string; input: string; forbidden: string[] }> = [
      {
        label: 'unquoted WSL /mnt/c',
        input: 'ENOENT: open /mnt/c/Users/alice/x',
        forbidden: ['/mnt/c', 'mnt', 'alice'],
      },
      {
        label: 'unquoted macOS /Volumes',
        input: 'ENOENT: open /Volumes/a/x',
        forbidden: ['/Volumes', 'Volumes'],
      },
      {
        label: 'unquoted /srv',
        input: 'ENOENT: open /srv/x',
        forbidden: ['/srv', 'srv'],
      },
      {
        label: 'unquoted /data',
        input: 'ENOENT: open /data/x',
        forbidden: ['/data', 'data'],
      },
      {
        label: 'unquoted /usr',
        input: 'ENOENT: open /usr/local/etc/x',
        forbidden: ['/usr', 'usr'],
      },
      {
        label: 'unquoted /run',
        input: 'ENOENT: open /run/secrets/x',
        forbidden: ['/run', 'run'],
      },
      {
        label: 'unquoted UNC path',
        input: 'ENOENT: open \\\\server\\share\\x',
        forbidden: ['server', 'share'],
      },
      {
        label: 'unquoted spaced UNC path',
        input: 'ENOENT: open \\\\server\\share\\My Folder\\x',
        forbidden: ['server', 'share', 'My Folder'],
      },
      {
        label: 'unquoted spaced Windows path',
        input: 'ENOENT: open C:\\Users\\Alice Smith\\x',
        forbidden: ['C:\\', 'Alice', 'Smith'],
      },
      {
        label: 'unquoted spaced Unix path',
        input: 'ENOENT: open /Users/Alice Smith/x',
        forbidden: ['/Users', 'Alice', 'Smith'],
      },
      {
        label: 'unquoted spaced file:// URI',
        input: 'ENOENT: open file:///Users/Alice Smith/keys.json',
        forbidden: ['file://', 'Alice', 'Smith'],
      },
      {
        label: 'single-quoted spaced paths',
        input: "Missing '/Users/Alice Smith/x' and 'C:\\Users\\Alice Smith\\x' and '\\\\server\\share\\My Folder\\x'",
        forbidden: ['/Users', 'C:\\', 'Alice', 'Smith', 'server', 'share', 'My Folder'],
      },
      {
        label: 'double-quoted spaced paths',
        input: 'Missing "/mnt/c/Users/alice/x" and "file:///Users/Alice Smith/keys.json" and "/Volumes/a/x"',
        forbidden: ['/mnt/c', 'alice', 'file://', 'Alice', 'Smith', '/Volumes', 'Volumes'],
      },
      {
        label: 'backtick-quoted spaced paths',
        input: 'Missing `/srv/x` and `/data/x` and `/Users/Alice Smith/x`',
        forbidden: ['/srv', 'srv', '/data', 'data', 'Alice', 'Smith'],
      },
    ];

    for (const tc of cases) {
      const text = formatSafeError(new Error(tc.input), 'b2_path_test').content[0].text;
      assert.ok(text.includes('[REDACTED_PATH]'), `${tc.label}: expected [REDACTED_PATH] in: ${text}`);
      for (const fragment of tc.forbidden) {
        assert.ok(!text.includes(fragment), `${tc.label}: leaked "${fragment}" in: ${text}`);
      }
    }

    const mixed = formatSafeError(
      new Error(
        "Label Action/Today and Finance/Invoices failed calling https://www.googleapis.com/gmail/v1/users/me/messages and https://oauth2.googleapis.com/token?access_token=topsecret from '/Users/Alice Smith/x'"
      ),
      'mixed_test'
    ).content[0].text;

    assert.ok(mixed.includes('Action/Today'), `Relative label Action/Today was corrupted: ${mixed}`);
    assert.ok(mixed.includes('Finance/Invoices'), `Relative label Finance/Invoices was corrupted: ${mixed}`);
    assert.ok(
      mixed.includes('https://www.googleapis.com/gmail/v1/users/me/messages'),
      `API URL was corrupted: ${mixed}`
    );
    assert.ok(
      mixed.includes('https://oauth2.googleapis.com/token?access_token=[REDACTED_TOKEN]'),
      `OAuth URL should stay intact while redacting token query param: ${mixed}`
    );
    assert.ok(!mixed.includes('topsecret'), `Query secret leaked: ${mixed}`);
    assert.ok(!mixed.includes('Alice') && !mixed.includes('Smith'), `Spaced path leaked: ${mixed}`);
  });

  it('should redact apostrophe paths and single-segment root paths while preserving URLs, ~/.google-mcp/, and labels (R3)', () => {
    const cases: Array<{ label: string; input: string; forbidden: string[] }> = [
      {
        label: 'single-quoted apostrophe Unix path',
        input: "ENOENT: open '/Users/O'Brien/.google-mcp/x'",
        forbidden: ["O'Brien", 'Brien', '.google-mcp', '/Users'],
      },
      {
        label: 'unquoted apostrophe Unix path',
        input: "ENOENT: open /Users/O'Brien/x",
        forbidden: ["O'Brien", 'Brien', '/Users'],
      },
      {
        label: 'unquoted apostrophe Windows path',
        input: "ENOENT: open C:\\Users\\O'Brien\\x",
        forbidden: ["O'Brien", 'Brien', 'C:\\'],
      },
      {
        label: 'unquoted apostrophe UNC path',
        input: "ENOENT: open \\\\server\\O'Brien\\x",
        forbidden: ["O'Brien", 'Brien', 'server'],
      },
      {
        label: 'single-quoted single-segment root path',
        input: "ENOENT: open '/credentials.json'",
        forbidden: ['credentials.json'],
      },
      {
        label: 'unquoted single-segment root path',
        input: 'ENOENT: open /credentials.json',
        forbidden: ['credentials.json'],
      },
      {
        label: 'unquoted single-segment /secret',
        input: 'Failed opening /secret right now',
        forbidden: ['/secret', 'secret'],
      },
    ];

    for (const tc of cases) {
      const text = formatSafeError(new Error(tc.input), 'r3_path_test').content[0].text;
      assert.ok(text.includes('[REDACTED_PATH]'), `${tc.label}: expected [REDACTED_PATH] in: ${text}`);
      for (const fragment of tc.forbidden) {
        assert.ok(!text.includes(fragment), `${tc.label}: leaked "${fragment}" in: ${text}`);
      }
    }

    const preserved = formatSafeError(
      new Error(
        'Check ~/.google-mcp/ and ~/.gmail-mcp/ for Action/Today calling https://www.googleapis.com/gmail/v1/users/me/messages'
      ),
      'r3_preserve_test'
    ).content[0].text;
    assert.ok(preserved.includes('~/.google-mcp/'), `Tilde primary path corrupted: ${preserved}`);
    assert.ok(preserved.includes('~/.gmail-mcp/'), `Tilde legacy path corrupted: ${preserved}`);
    assert.ok(preserved.includes('Action/Today'), `Label Action/Today corrupted: ${preserved}`);
    assert.ok(
      preserved.includes('https://www.googleapis.com/gmail/v1/users/me/messages'),
      `HTTPS URL corrupted: ${preserved}`
    );
  });

  it('should sanitize a 100KB crafted newline/whitespace error in linear time (R4)', () => {
    const crafted = 'err' + '\n   '.repeat(25000);
    assert.ok(crafted.length >= 100_000, `Expected >=100KB input, got ${crafted.length}`);

    const start = performance.now();
    const res = formatSafeError(new Error(crafted), 'r4_perf');
    const elapsedMs = performance.now() - start;

    assert.equal(res.isError, true);
    assert.equal(res.content[0].text, 'Error during r4_perf: err');
    assert.ok(elapsedMs < 100, `Expected <100ms on 100KB input, took ${elapsedMs.toFixed(2)}ms`);
  });

  it('should fully redact spaced paths thrown by getAuthenticatedOAuth2Client', () => {
    withTempEnv((tmpDir) => {
      const spacedDir = path.join(tmpDir, 'Alice Smith');
      const keysPath = path.join(spacedDir, 'gcp-oauth.keys.json');
      const credsPath = path.join(spacedDir, 'credentials.json');
      process.env.GOOGLE_OAUTH_PATH = keysPath;
      process.env.GOOGLE_CREDENTIALS_PATH = credsPath;

      let missingKeysErr: unknown;
      try {
        getAuthenticatedOAuth2Client('Test');
      } catch (err) {
        missingKeysErr = err;
      }
      const keysText = formatSafeError(missingKeysErr, 'auth_keys').content[0].text;
      assert.ok(!keysText.includes(tmpDir), `tmpDir leaked: ${keysText}`);
      assert.ok(!keysText.includes('Alice') && !keysText.includes('Smith'), `Spaced path leaked: ${keysText}`);
      assert.ok(keysText.includes('[REDACTED_PATH]'));

      fs.mkdirSync(spacedDir, { recursive: true });
      fs.writeFileSync(keysPath, JSON.stringify({ installed: { client_id: 'a', client_secret: 'b' } }));

      let missingTokensErr: unknown;
      try {
        getAuthenticatedOAuth2Client('Test');
      } catch (err) {
        missingTokensErr = err;
      }
      const tokensText = formatSafeError(missingTokensErr, 'auth_tokens').content[0].text;
      assert.ok(!tokensText.includes(tmpDir), `tmpDir leaked: ${tokensText}`);
      assert.ok(!tokensText.includes('Alice') && !tokensText.includes('Smith'), `Spaced path leaked: ${tokensText}`);
      assert.ok(tokensText.includes('[REDACTED_PATH]'));
    });
  });
});

describe('@google-mcp/shared Root Scripts & Module Export Resolution', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const rootPkgPath = path.join(repoRoot, 'package.json');

  it('should resolve @google-mcp/shared import under root auth tsx --input-type=module -e without starting OAuth (B1)', () => {
    const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const authScript = rootPkg.scripts?.auth ?? '';
    assert.ok(
      authScript.includes('tsx --input-type=module -e'),
      `Root auth script must pass --input-type=module to tsx: ${authScript}`
    );
    assert.ok(
      authScript.includes("import { runInteractiveAuth, ALL_GOOGLE_SCOPES } from '@google-mcp/shared'"),
      `Root auth script must import runInteractiveAuth and ALL_GOOGLE_SCOPES: ${authScript}`
    );

    const req = createRequire(import.meta.url);
    const tsxCli = req.resolve('tsx/cli');
    const output = execFileSync(
      process.execPath,
      [
        tsxCli,
        '--input-type=module',
        '-e',
        "import { runInteractiveAuth, ALL_GOOGLE_SCOPES } from '@google-mcp/shared'; console.log(JSON.stringify({ fn: typeof runInteractiveAuth, count: ALL_GOOGLE_SCOPES.length, hasKeep: ALL_GOOGLE_SCOPES.some((s) => s.includes('keep')) }));",
      ],
      { cwd: repoRoot, encoding: 'utf8' }
    ).trim();

    const parsed = JSON.parse(output) as { fn: string; count: number; hasKeep: boolean };
    assert.deepEqual(parsed, {
      fn: 'function',
      count: ALL_GOOGLE_SCOPES.length,
      hasKeep: false,
    });
  });

  it('should forward flags past root purge script via trailing -- (B3, throwaway workspace)', () => {
    const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) as {
      scripts?: Record<string, string>;
    };
    assert.equal(
      rootPkg.scripts?.purge,
      'npm --workspace google-gmail-mcp run purge --',
      'Root purge script must end with " --" to forward --execute'
    );

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'google-mcp-purge-fwd-'));
    try {
      const dummyDir = path.join(tmpRoot, 'packages', 'dummy-pkg');
      fs.mkdirSync(dummyDir, { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'package.json'),
        JSON.stringify({
          name: 'purge-fwd-test',
          private: true,
          workspaces: ['packages/*'],
          scripts: {
            purge: 'npm --workspace dummy-pkg run purge --',
          },
        })
      );
      fs.writeFileSync(
        path.join(dummyDir, 'echo.mjs'),
        'console.log(JSON.stringify(process.argv.slice(2)));\n'
      );
      fs.writeFileSync(
        path.join(dummyDir, 'package.json'),
        JSON.stringify({
          name: 'dummy-pkg',
          version: '1.0.0',
          scripts: {
            purge: 'node echo.mjs',
          },
        })
      );

      const envExecPath = process.env.npm_execpath;
      const candidateNpmCli =
        envExecPath && /\.[cm]?js$/i.test(envExecPath) && fs.existsSync(envExecPath)
          ? envExecPath
          : path.resolve(
              path.dirname(fs.realpathSync(process.execPath)),
              process.platform === 'win32'
                ? 'node_modules/npm/bin/npm-cli.js'
                : '../lib/node_modules/npm/bin/npm-cli.js'
            );
      assert.ok(
        fs.existsSync(candidateNpmCli),
        `Expected npm-cli.js to exist at '${candidateNpmCli}'`
      );

      const defaultOut = execFileSync(
        process.execPath,
        [candidateNpmCli, 'run', '--silent', 'purge'],
        {
          cwd: tmpRoot,
          encoding: 'utf8',
        }
      ).trim();
      assert.deepEqual(JSON.parse(defaultOut), []);

      const execOut = execFileSync(
        process.execPath,
        [candidateNpmCli, 'run', '--silent', 'purge', '--', '--execute'],
        {
          cwd: tmpRoot,
          encoding: 'utf8',
        }
      ).trim();
      assert.deepEqual(JSON.parse(execOut), ['--execute']);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('should omit include_granted_scopes for Desktop OAuth (R2) and report suite version 1.1.0 (R6)', () => {
    const clientSrc = fs.readFileSync(
      path.join(repoRoot, 'packages/shared/src/oauth/client.ts'),
      'utf8'
    );
    assert.ok(
      !clientSrc.includes('include_granted_scopes'),
      'client.ts must not pass include_granted_scopes (unsupported on Desktop OAuth)'
    );

    const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) as { version?: string };
    const sharedPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'packages/shared/package.json'), 'utf8')
    ) as { version?: string };
    assert.equal(rootPkg.version, '1.1.0');
    assert.equal(sharedPkg.version, '1.1.0');
  });

  it('should list packages/shared first in workspaces and build it before typechecking (B8)', () => {
    const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) as {
      workspaces?: string[];
      scripts?: Record<string, string>;
    };
    assert.ok(Array.isArray(rootPkg.workspaces), 'root package.json must define workspaces array');
    assert.equal(
      rootPkg.workspaces[0],
      'packages/shared',
      'packages/shared must be listed first so npm run build emits shared dist/ ahead of servers'
    );
    assert.ok(rootPkg.workspaces.includes('packages/*'), 'workspaces must include packages/*');
    assert.equal(
      rootPkg.scripts?.typecheck,
      'npm --workspace @google-mcp/shared run build && npm run --workspaces --if-present typecheck',
      'root typecheck must build @google-mcp/shared first for fresh checkouts'
    );
  });

  it('should require Node.js >=22.0.0 in root and @google-mcp/shared engines (Q1)', () => {
    const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) as {
      engines?: { node?: string };
    };
    const sharedPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'packages/shared/package.json'), 'utf8')
    ) as { engines?: { node?: string } };
    assert.equal(rootPkg.engines?.node, '>=22.0.0');
    assert.equal(sharedPkg.engines?.node, '>=22.0.0');
  });
});

describe('@google-mcp/shared Path Resolution & Credentials', () => {
  it('should expose expected primary and legacy config directory names', () => {
    assert.ok(PRIMARY_CONFIG_DIR.endsWith('.google-mcp'));
    assert.ok(LEGACY_GMAIL_CONFIG_DIR.endsWith('.gmail-mcp'));
  });

  it('should prioritize GOOGLE_* env vars over GMAIL_* env vars', () => {
    withTempEnv((tmpDir) => {
      const googleOauth = path.join(tmpDir, 'google-oauth.json');
      const gmailOauth = path.join(tmpDir, 'gmail-oauth.json');
      const googleCreds = path.join(tmpDir, 'google-creds.json');
      const gmailCreds = path.join(tmpDir, 'gmail-creds.json');
      const googleDir = path.join(tmpDir, 'google-dir');
      const gmailDir = path.join(tmpDir, 'gmail-dir');

      process.env.GMAIL_OAUTH_PATH = gmailOauth;
      process.env.GMAIL_CREDENTIALS_PATH = gmailCreds;
      process.env.GMAIL_CONFIG_DIR = gmailDir;
      assert.equal(getOauthKeysPath(), gmailOauth);
      assert.equal(getCredentialsPath(), gmailCreds);
      assert.equal(getConfigDir(), gmailDir);

      process.env.GOOGLE_OAUTH_PATH = googleOauth;
      process.env.GOOGLE_CREDENTIALS_PATH = googleCreds;
      process.env.GOOGLE_CONFIG_DIR = googleDir;
      assert.equal(getOauthKeysPath(), googleOauth);
      assert.equal(getCredentialsPath(), googleCreds);
      assert.equal(getConfigDir(), googleDir);
    });
  });

  it('should resolve credentials inside explicit GOOGLE_CONFIG_DIR without leaking home dirs', () => {
    withTempEnv((tmpDir) => {
      const origCwd = process.cwd();
      const cfgDir = path.join(tmpDir, 'explicit-cfg');
      try {
        process.chdir(tmpDir);
        process.env.GOOGLE_CONFIG_DIR = cfgDir;
        assert.equal(getCredentialsPath(), path.join(cfgDir, 'credentials.json'));
        assert.deepEqual(checkCredentialsStatus(), { hasKeys: false, hasTokens: false });

        fs.mkdirSync(cfgDir, { recursive: true });
        fs.writeFileSync(path.join(cfgDir, 'credentials.json'), '{}');
        assert.deepEqual(checkCredentialsStatus(), { hasKeys: false, hasTokens: true });

        fs.writeFileSync(path.join(cfgDir, 'gcp-oauth.keys.json'), '{}');
        assert.equal(getOauthKeysPath(), path.join(cfgDir, 'gcp-oauth.keys.json'));
        assert.deepEqual(checkCredentialsStatus(), { hasKeys: true, hasTokens: true });
      } finally {
        process.chdir(origCwd);
      }
    });
  });

  it('should save credentials with 0o700 dir and 0o600 file permissions, merge tokens, and recover from invalid JSON', () => {
    withTempEnv((tmpDir) => {
      const cfgDir = path.join(tmpDir, 'secure-cfg');
      const credsPath = path.join(cfgDir, 'credentials.json');
      process.env.GOOGLE_CREDENTIALS_PATH = credsPath;

      saveCredentials({ access_token: 'first', refresh_token: 'keep-me' });
      assert.ok(fs.existsSync(credsPath));
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(cfgDir).mode & 0o777, 0o700, 'Config dir must be 0o700');
        assert.equal(fs.statSync(credsPath).mode & 0o777, 0o600, 'Credentials file must be 0o600');
      }

      saveCredentials({ access_token: 'second' });
      const merged = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as Record<string, unknown>;
      assert.equal(merged.access_token, 'second');
      assert.equal(merged.refresh_token, 'keep-me');

      // Recover from corrupted JSON
      fs.writeFileSync(credsPath, '{not-valid-json');
      saveCredentials({ access_token: 'recovered' });
      const recovered = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as Record<string, unknown>;
      assert.deepEqual(recovered, { access_token: 'recovered' });

      // Recover from JSON array
      fs.writeFileSync(credsPath, '["unexpected"]');
      saveCredentials({ access_token: 'from-array' });
      const fromArray = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as Record<string, unknown>;
      assert.deepEqual(fromArray, { access_token: 'from-array' });
    });
  });
});

describe('@google-mcp/shared OAuth2 Client Initialization', () => {
  it('should validate missing keys, missing tokens, and invalid key structure offline', () => {
    withTempEnv((tmpDir) => {
      const keysPath = path.join(tmpDir, 'keys.json');
      const credsPath = path.join(tmpDir, 'credentials.json');
      process.env.GOOGLE_OAUTH_PATH = keysPath;
      process.env.GOOGLE_CREDENTIALS_PATH = credsPath;

      assert.throws(() => getAuthenticatedOAuth2Client('Test'), /Missing Google Cloud OAuth client keys/);

      fs.writeFileSync(keysPath, JSON.stringify({ installed: { client_id: 'only-id' } }));
      assert.throws(() => getAuthenticatedOAuth2Client('Test'), /Missing authorized user tokens/);

      fs.writeFileSync(credsPath, JSON.stringify({ access_token: 'dummy-access' }));
      assert.throws(() => getAuthenticatedOAuth2Client('Test'), /Invalid gcp-oauth\.keys\.json structure/);
    });
  });

  it('should return a configured OAuth2Client offline when dummy keys and tokens exist', () => {
    withTempEnv((tmpDir) => {
      const keysPath = path.join(tmpDir, 'keys.json');
      const credsPath = path.join(tmpDir, 'credentials.json');
      process.env.GOOGLE_OAUTH_PATH = keysPath;
      process.env.GOOGLE_CREDENTIALS_PATH = credsPath;

      fs.writeFileSync(
        keysPath,
        JSON.stringify({
          installed: {
            client_id: 'dummy-client-id.apps.googleusercontent.com',
            client_secret: 'dummy-client-secret',
            redirect_uris: ['http://127.0.0.1:3000/oauth2callback'],
          },
        })
      );
      fs.writeFileSync(
        credsPath,
        JSON.stringify({ access_token: 'dummy-access-token', refresh_token: 'dummy-refresh-token' })
      );

      const client = getAuthenticatedOAuth2Client('Test');
      assert.equal(client.credentials.access_token, 'dummy-access-token');
      assert.equal(client.credentials.refresh_token, 'dummy-refresh-token');
    });
  });
});
