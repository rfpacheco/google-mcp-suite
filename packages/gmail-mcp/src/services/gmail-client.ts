/**
 * Gmail API Client Factory and Native OAuth2 Authentication Provider.
 *
 * Backed by @google-mcp/shared for unified credential resolution and loopback authorization.
 *
 * @packageDocumentation
 */

import path from 'node:path';
import { google, gmail_v1 } from 'googleapis';
import {
  getOauthKeysPath,
  getCredentialsPath,
  checkCredentialsStatus,
  saveCredentials,
  LEGACY_GMAIL_CONFIG_DIR,
  GMAIL_SCOPES,
  runInteractiveAuth as runSharedInteractiveAuth,
  getAuthenticatedOAuth2Client,
  type OAuthKeysJson,
} from '@google-mcp/shared';

export {
  getOauthKeysPath,
  getCredentialsPath,
  checkCredentialsStatus,
  saveCredentials,
  type OAuthKeysJson,
};

/**
 * Legacy configuration directory preserved for backwards compatibility.
 */
export const CONFIG_DIR = LEGACY_GMAIL_CONFIG_DIR;

/**
 * Default global OAuth client keys path.
 */
export const DEFAULT_OAUTH_KEYS_PATH = path.join(CONFIG_DIR, 'gcp-oauth.keys.json');

/**
 * Default local OAuth client keys path in current working directory.
 */
export const DEFAULT_LOCAL_KEYS_PATH = path.join(process.cwd(), 'gcp-oauth.keys.json');

/**
 * Default credentials path.
 */
export const DEFAULT_CREDENTIALS_PATH = path.join(CONFIG_DIR, 'credentials.json');

/**
 * Scopes required for sorting, filtering, label management, and storage auditing under the Principle of Least Privilege.
 */
export const DEFAULT_SCOPES: readonly string[] = GMAIL_SCOPES;

/**
 * Executes the native interactive OAuth2 authorization flow for Gmail.
 *
 * @throws Error if OAuth client keys are missing or authentication fails.
 */
export async function runInteractiveAuth(): Promise<void> {
  return runSharedInteractiveAuth({
    scopes: GMAIL_SCOPES,
    serviceName: 'Gmail MCP Server',
    portEnvVar: 'GMAIL_AUTH_PORT',
    defaultPort: 3000,
    authCommand: 'npx google-gmail-mcp auth',
  });
}

/**
 * Loads credentials and initializes an authenticated Gmail API client.
 * Automatically persists refreshed tokens back to disk with 0o600 permissions.
 *
 * @throws Error if OAuth client keys or authorization tokens are missing.
 * @returns Configured Gmail API client instance.
 */
export function getAuthenticatedGmailClient(): gmail_v1.Gmail {
  const auth = getAuthenticatedOAuth2Client('Gmail', 'npx google-gmail-mcp auth');
  return google.gmail({ version: 'v1', auth });
}
