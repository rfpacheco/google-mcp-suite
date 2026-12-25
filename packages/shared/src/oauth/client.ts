/**
 * Native OAuth2 Client Provider and Loopback Server.
 *
 * Manages OAuth2 client instantiation, token refresh lifecycle, and the interactive
 * loopback authorization flow with CSRF validation and dynamic port fallback.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { URL } from 'node:url';
import { google } from 'googleapis';
import {
  getOauthKeysPath,
  getCredentialsPath,
  checkCredentialsStatus,
  saveCredentials,
  PRIMARY_CONFIG_DIR,
  LEGACY_GMAIL_CONFIG_DIR,
  type OAuthKeysJson,
} from './paths.js';
import { ALL_GOOGLE_SCOPES } from './scopes.js';

/**
 * Type alias for an authenticated Google OAuth2Client instance.
 */
export type OAuth2ClientInstance = InstanceType<typeof google.auth.OAuth2>;

/**
 * Parses and validates a TCP port value.
 *
 * @param value - Candidate port string or number.
 * @param allowZero - Whether ephemeral port 0 is allowed.
 * @returns Valid integer port in range, or undefined if invalid.
 */
function parseValidPort(value: string | number | undefined, allowZero: boolean = false): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const num = typeof value === 'string' ? Number(value.trim()) : value;
  const minPort = allowZero ? 0 : 1;
  if (!Number.isInteger(num) || num < minPort || num > 65535) {
    return undefined;
  }
  return num;
}

/**
 * Escapes characters for safe interpolation into HTML responses.
 *
 * @param str - Input string to escape.
 * @returns Escaped HTML-safe string.
 */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Creates an HTTP loopback server listening on 127.0.0.1 on the specified port.
 *
 * @param port - Port to listen on (0 for dynamic/ephemeral OS-assigned port).
 * @returns Object containing the created server instance and bound port number.
 */
function createLoopbackServer(port: number): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      reject(new RangeError(`Invalid loopback port: ${port}. Must be an integer between 0 and 65535.`));
      return;
    }
    const server = http.createServer();
    server.once('error', (err) => {
      reject(err);
    });
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolve({ server, port: addr.port });
      } else {
        reject(new Error('Failed to resolve server address.'));
      }
    });
  });
}

/**
 * Attempts to open a URL in the user's default browser across Linux, macOS, and Windows.
 * Uses shell-free direct process spawning with argument arrays to prevent command injection.
 *
 * @param url - HTTPS URL to open in default browser.
 * @returns Promise resolving to true if launch command spawned successfully, false otherwise.
 */
async function openBrowser(url: string): Promise<boolean> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return false;
  }
  if (parsedUrl.protocol !== 'https:') {
    return false;
  }
  const safeUrl = parsedUrl.toString();
  const { spawn } = await import('node:child_process');
  return new Promise((resolve) => {
    let command: string;
    let args: string[];

    if (process.platform === 'darwin') {
      command = 'open';
      args = [safeUrl];
    } else if (process.platform === 'win32') {
      command = 'rundll32.exe';
      args = ['url.dll,FileProtocolHandler', safeUrl];
    } else {
      command = 'xdg-open';
      args = [safeUrl];
    }

    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true, shell: false });
      child.on('error', () => {
        resolve(false);
      });
      child.on('spawn', () => {
        resolve(true);
      });
      child.unref();
    } catch {
      resolve(false);
    }
  });
}

/**
 * Options for running the interactive OAuth flow.
 */
export interface InteractiveAuthOptions {
  /** OAuth scopes to request consent for (defaults to ALL_GOOGLE_SCOPES) */
  scopes?: readonly string[];
  /** Service name displayed in console output */
  serviceName?: string;
  /** Environment variable name to check for preferred loopback port */
  portEnvVar?: string;
  /** Default port to attempt binding to (defaults to 3000) */
  defaultPort?: number;
  /** CLI command to rerun on setup failure */
  authCommand?: string;
}

/**
 * Executes the native interactive OAuth2 authorization flow.
 *
 * Spins up a temporary Node.js HTTP loopback callback server on 127.0.0.1, opens the Google
 * authorization consent URL in the browser, exchanges the authorization code for tokens,
 * persists the credentials securely with 0o600 permissions, and shuts down the server cleanly.
 *
 * @param options - Configuration options for auth flow.
 * @throws Error if OAuth client keys are missing or authentication fails.
 */
export async function runInteractiveAuth(options: InteractiveAuthOptions = {}): Promise<void> {
  const serviceName = options.serviceName || 'Google MCP Suite';
  const scopes = options.scopes || ALL_GOOGLE_SCOPES;
  const defaultPort = parseValidPort(options.defaultPort, true) ?? 3000;
  const authCommand = options.authCommand || 'npm run auth';

  console.log('====================================================');
  console.log(`       ${serviceName} OAuth Setup & Auth          `);
  console.log('====================================================\n');

  const keysPath = getOauthKeysPath();
  const credentialsPath = getCredentialsPath();

  const targetDir = path.dirname(credentialsPath);
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  }

  if (!fs.existsSync(keysPath)) {
    console.error(`❌ Missing Google Cloud OAuth Client Credentials at: ${keysPath}\n`);
    console.log(`To connect ${serviceName} via OAuth2:`);
    console.log('1. Go to Google Cloud Console: https://console.cloud.google.com/');
    console.log('2. Create or select a project.');
    console.log('3. Enable required APIs (Gmail, Calendar, Drive, Docs, Sheets, Tasks; Google Keep for Workspace).');
    console.log('4. Go to APIs & Services > Credentials > Create Credentials > OAuth client ID.');
    console.log('5. Select Application Type: "Desktop app" (or "Web application" with http://localhost:3000/oauth2callback).');
    console.log('6. Download the JSON credential file and save it as:');
    console.log(`   - ./gcp-oauth.keys.json (project root), OR`);
    console.log(`   - ${path.join(PRIMARY_CONFIG_DIR, 'gcp-oauth.keys.json')}, OR`);
    console.log(`   - ${path.join(LEGACY_GMAIL_CONFIG_DIR, 'gcp-oauth.keys.json')}, OR`);
    console.log(`   - specify path via GOOGLE_OAUTH_PATH environment variable.\n`);
    console.log(`Once placed, re-run: ${authCommand}`);
    process.exit(1);
  }

  console.log(`✅ Found OAuth Client credentials at: ${keysPath}`);

  const rawKeys = JSON.parse(fs.readFileSync(keysPath, 'utf8')) as OAuthKeysJson;
  const clientConfig = rawKeys.installed || rawKeys.web;

  if (!clientConfig || !clientConfig.client_id || !clientConfig.client_secret) {
    throw new Error('Invalid gcp-oauth.keys.json structure: missing client_id or client_secret.');
  }

  const envPort =
    (options.portEnvVar ? parseValidPort(process.env[options.portEnvVar], true) : undefined) ??
    parseValidPort(process.env.GOOGLE_AUTH_PORT, true) ??
    parseValidPort(process.env.GMAIL_AUTH_PORT, true);

  let uriPort: number | undefined;
  let exactRedirectUri: string | undefined;

  if (clientConfig.redirect_uris && clientConfig.redirect_uris.length > 0) {
    for (const uri of clientConfig.redirect_uris) {
      try {
        const parsed = new URL(uri);
        if (
          parsed.protocol === 'http:' &&
          (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
        ) {
          if (parsed.port) {
            uriPort = parseValidPort(parsed.port, false);
          }
          exactRedirectUri = uri;
          break;
        }
      } catch {
        // Ignore invalid URI format
      }
    }
  }

  const preferredPort = envPort ?? uriPort ?? defaultPort;

  let serverInfo: { server: http.Server; port: number };
  try {
    serverInfo = await createLoopbackServer(preferredPort);
  } catch (err: unknown) {
    const errCode = (err as NodeJS.ErrnoException)?.code;
    if (errCode === 'EADDRINUSE' || errCode === 'EACCES') {
      console.log(`Port ${preferredPort} is unavailable (${errCode}). Binding to an ephemeral loopback port instead...`);
      serverInfo = await createLoopbackServer(0);
    } else {
      throw err;
    }
  }

  const redirectUri =
    exactRedirectUri && uriPort === serverInfo.port
      ? exactRedirectUri
      : `http://127.0.0.1:${serverInfo.port}/oauth2callback`;

  const oauth2Client = new google.auth.OAuth2(
    clientConfig.client_id,
    clientConfig.client_secret,
    redirectUri
  );

  const expectedState = crypto.randomBytes(32).toString('hex');

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: [...scopes],
    prompt: 'consent',
    state: expectedState,
  });

  console.log('Initializing native OAuth loopback flow...');
  console.log(`Bound loopback server on: http://127.0.0.1:${serverInfo.port}`);
  console.log(`\n🔗 Authorization URL:\n${authUrl}\n`);

  await new Promise<void>((resolve, reject) => {
    let resolved = false;

    const cleanup = () => {
      if (!resolved) {
        resolved = true;
        try {
          serverInfo.server.close();
        } catch {
          // Ignore close errors
        }
      }
    };

    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('OAuth authorization timed out after 5 minutes.'));
    }, 5 * 60 * 1000);

    const sigintHandler = () => {
      clearTimeout(timeout);
      cleanup();
      process.exit(130);
    };
    process.once('SIGINT', sigintHandler);

    serverInfo.server.on('request', async (req, res) => {
      if (resolved) {
        res.writeHead(409, { 'Content-Type': 'text/plain' });
        res.end('OAuth callback already processed.');
        return;
      }

      if (req.method !== 'GET') {
        res.writeHead(405, { 'Content-Type': 'text/plain' });
        res.end('Method Not Allowed');
        return;
      }

      const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${serverInfo.port}`);

      if (reqUrl.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (reqUrl.pathname !== '/oauth2callback' && reqUrl.pathname !== '/') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }

      const code = reqUrl.searchParams.get('code');
      const returnedState = reqUrl.searchParams.get('state');
      const error = reqUrl.searchParams.get('error');

      const stateBuffer = returnedState ? Buffer.from(returnedState, 'utf8') : null;
      const expectedBuffer = Buffer.from(expectedState, 'utf8');

      if (
        !stateBuffer ||
        stateBuffer.length !== expectedBuffer.length ||
        !crypto.timingSafeEqual(stateBuffer, expectedBuffer)
      ) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <!DOCTYPE html>
          <html>
            <head><meta charset="utf-8"><title>OAuth State Verification Failed</title></head>
            <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0f172a; color: #f8fafc;">
              <div style="background: #1e293b; padding: 2rem; border-radius: 12px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); text-align: center; max-width: 450px;">
                <div style="font-size: 3rem; margin-bottom: 1rem;">🛡️</div>
                <h1 style="font-size: 1.5rem; margin-bottom: 0.5rem; color: #f87171;">CSRF Verification Failed</h1>
                <p style="color: #94a3b8; font-size: 0.95rem; line-height: 1.5;">Invalid or missing OAuth state parameter. Potential CSRF attempt blocked.</p>
              </div>
            </body>
          </html>
        `);
        clearTimeout(timeout);
        process.removeListener('SIGINT', sigintHandler);
        cleanup();
        reject(new Error('Invalid or missing OAuth state parameter.'));
        return;
      }

      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <!DOCTYPE html>
          <html>
            <head><meta charset="utf-8"><title>OAuth Authorization Denied</title></head>
            <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0f172a; color: #f8fafc;">
              <div style="background: #1e293b; padding: 2rem; border-radius: 12px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); text-align: center; max-width: 450px;">
                <div style="font-size: 3rem; margin-bottom: 1rem;">❌</div>
                <h1 style="font-size: 1.5rem; margin-bottom: 0.5rem; color: #f87171;">Authorization Denied</h1>
                <p style="color: #94a3b8; font-size: 0.95rem; line-height: 1.5;">${escapeHtml(error)}</p>
              </div>
            </body>
          </html>
        `);
        clearTimeout(timeout);
        process.removeListener('SIGINT', sigintHandler);
        cleanup();
        reject(new Error(`OAuth authorization error from Google: ${error}`));
        return;
      }

      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Missing authorization code in callback URL.');
        return;
      }

      try {
        const { tokens } = await oauth2Client.getToken(code);
        oauth2Client.setCredentials(tokens);
        saveCredentials(tokens as Record<string, unknown>);

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <!DOCTYPE html>
          <html>
            <head><meta charset="utf-8"><title>Authentication Successful</title></head>
            <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0f172a; color: #f8fafc;">
              <div style="background: #1e293b; padding: 2.5rem; border-radius: 12px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); text-align: center; max-width: 480px;">
                <div style="font-size: 3.5rem; margin-bottom: 1rem;">🎉</div>
                <h1 style="font-size: 1.6rem; margin-bottom: 0.5rem; color: #38bdf8;">Authentication Successful!</h1>
                <p style="color: #94a3b8; font-size: 1rem; line-height: 1.6; margin-bottom: 1.5rem;">
                  Your ${escapeHtml(serviceName)} is now authorized. You can safely close this browser tab and return to your terminal.
                </p>
                <div style="font-size: 0.85rem; color: #64748b; border-top: 1px solid #334155; padding-top: 1rem;">
                  Tokens securely stored with 0600 permissions.
                </div>
              </div>
            </body>
          </html>
        `);

        console.log(`\n🎉 Authentication successful for ${serviceName}!`);
        console.log(`Tokens saved to: ${credentialsPath} (mode: 0600)`);
        console.log('Credentials are now authorized and ready for use.');

        clearTimeout(timeout);
        process.removeListener('SIGINT', sigintHandler);
        cleanup();
        resolve();
      } catch (tokenErr: unknown) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <!DOCTYPE html>
          <html>
            <head><meta charset="utf-8"><title>Token Exchange Failed</title></head>
            <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0f172a; color: #f8fafc;">
              <div style="background: #1e293b; padding: 2rem; border-radius: 12px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); text-align: center; max-width: 450px;">
                <div style="font-size: 3rem; margin-bottom: 1rem;">⚠️</div>
                <h1 style="font-size: 1.5rem; margin-bottom: 0.5rem; color: #fbbf24;">Token Exchange Failed</h1>
                <p style="color: #94a3b8; font-size: 0.95rem; line-height: 1.5;">${escapeHtml(tokenErr instanceof Error ? tokenErr.message : String(tokenErr))}</p>
              </div>
            </body>
          </html>
        `);
        clearTimeout(timeout);
        process.removeListener('SIGINT', sigintHandler);
        cleanup();
        reject(tokenErr instanceof Error ? tokenErr : new Error(String(tokenErr)));
      }
    });

    openBrowser(authUrl).then((opened) => {
      if (opened) {
        console.log('Opened authorization URL in your default browser.');
      } else {
        console.log('Could not open browser automatically. Please open the authorization URL above manually.');
      }
      console.log(`Waiting for Google OAuth callback on http://127.0.0.1:${serverInfo.port}...`);
    });
  });
}

/**
 * Loads credentials and initializes an authenticated Google OAuth2Client.
 * Automatically persists refreshed tokens back to disk with 0o600 permissions.
 *
 * @param serviceTitle - Name of the service for error messages (e.g. "Gmail", "Calendar").
 * @param authCommand - Recommended command to run authentication (e.g. "npm run auth").
 * @throws Error if OAuth client keys or authorization tokens are missing.
 * @returns Configured OAuth2Client instance.
 */
export function getAuthenticatedOAuth2Client(
  serviceTitle: string = 'Google',
  authCommand: string = 'npm run auth'
): OAuth2ClientInstance {
  const keysPath = getOauthKeysPath();
  const credentialsPath = getCredentialsPath();
  const { hasKeys, hasTokens } = checkCredentialsStatus();

  if (!hasKeys) {
    throw new Error(
      `Missing Google Cloud OAuth client keys. Please place gcp-oauth.keys.json at '${keysPath}' or set GOOGLE_OAUTH_PATH.`
    );
  }

  if (!hasTokens) {
    throw new Error(
      `Missing authorized user tokens at '${credentialsPath}'. Please run "${authCommand}" first to authorize ${serviceTitle} access.`
    );
  }

  const rawKeys = JSON.parse(fs.readFileSync(keysPath, 'utf8')) as OAuthKeysJson;
  const clientConfig = rawKeys.installed || rawKeys.web;

  if (!clientConfig || !clientConfig.client_id || !clientConfig.client_secret) {
    throw new Error('Invalid gcp-oauth.keys.json structure: missing client_id or client_secret.');
  }

  const redirectUri =
    clientConfig.redirect_uris && clientConfig.redirect_uris.length > 0
      ? clientConfig.redirect_uris[0]
      : 'http://localhost:3000/oauth2callback';

  const oauth2Client = new google.auth.OAuth2(
    clientConfig.client_id,
    clientConfig.client_secret,
    redirectUri
  );

  const parsedTokens: unknown = JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
  if (!parsedTokens || typeof parsedTokens !== 'object' || Array.isArray(parsedTokens)) {
    throw new Error('Invalid credentials.json structure: expected a JSON object.');
  }
  oauth2Client.setCredentials(parsedTokens as Record<string, unknown>);

  // Automatically persist refreshed tokens back to disk with 0o600 permissions
  oauth2Client.on('tokens', (newTokens) => {
    try {
      saveCredentials(newTokens as Record<string, unknown>);
    } catch {
      // Ignore background refresh persistence errors
    }
  });

  return oauth2Client;
}
