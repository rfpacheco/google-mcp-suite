/**
 * Filesystem Paths and Credentials Resolver for Google OAuth.
 *
 * Resolves paths to Google Cloud OAuth client keys (gcp-oauth.keys.json) and
 * persisted user tokens (credentials.json) across local directories, global config folders,
 * and environment variable overrides.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** Primary global configuration directory for the suite */
export const PRIMARY_CONFIG_DIR = path.join(os.homedir(), '.google-mcp');

/** Legacy global configuration directory preserved for backwards compatibility */
export const LEGACY_GMAIL_CONFIG_DIR = path.join(os.homedir(), '.gmail-mcp');

/**
 * Returns the active global configuration directory.
 * Falls back to legacy ~/.gmail-mcp if ~/.google-mcp does not exist yet.
 *
 * @returns Path to active configuration directory.
 */
export function getConfigDir(): string {
  if (process.env.GOOGLE_CONFIG_DIR) {
    return path.resolve(process.env.GOOGLE_CONFIG_DIR);
  }
  if (process.env.GMAIL_CONFIG_DIR) {
    return path.resolve(process.env.GMAIL_CONFIG_DIR);
  }
  if (!fs.existsSync(PRIMARY_CONFIG_DIR) && fs.existsSync(LEGACY_GMAIL_CONFIG_DIR)) {
    return LEGACY_GMAIL_CONFIG_DIR;
  }
  return PRIMARY_CONFIG_DIR;
}

/**
 * Interface representing the structure of a Google OAuth2 Client Secrets JSON file.
 */
export interface OAuthKeysJson {
  installed?: {
    client_id: string;
    client_secret: string;
    redirect_uris?: string[];
  };
  web?: {
    client_id: string;
    client_secret: string;
    redirect_uris?: string[];
  };
}

/**
 * Finds the local gcp-oauth.keys.json by searching the current directory and its parent directories.
 *
 * @param startDir - Directory to begin searching upwards from.
 * @returns Absolute path if found, or null otherwise.
 */
function findLocalKeysInHierarchy(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    const candidate = path.join(current, 'gcp-oauth.keys.json');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

/**
 * Resolves the path to the Google Cloud OAuth client keys JSON file.
 * Priority:
 * 1. `GOOGLE_OAUTH_PATH` or `GMAIL_OAUTH_PATH` environment variables.
 * 2. `gcp-oauth.keys.json` in process.cwd() or parent directories (up to repository root).
 * 3. `gcp-oauth.keys.json` inside `GOOGLE_CONFIG_DIR` or `GMAIL_CONFIG_DIR` (when explicitly set).
 * 4. `~/.google-mcp/gcp-oauth.keys.json`
 * 5. `~/.gmail-mcp/gcp-oauth.keys.json`
 *
 * @returns Absolute path to OAuth keys file.
 */
export function getOauthKeysPath(): string {
  if (process.env.GOOGLE_OAUTH_PATH) {
    return path.resolve(process.env.GOOGLE_OAUTH_PATH);
  }
  if (process.env.GMAIL_OAUTH_PATH) {
    return path.resolve(process.env.GMAIL_OAUTH_PATH);
  }

  const localPath = findLocalKeysInHierarchy(process.cwd());
  if (localPath) {
    return localPath;
  }

  if (process.env.GOOGLE_CONFIG_DIR || process.env.GMAIL_CONFIG_DIR) {
    return path.join(getConfigDir(), 'gcp-oauth.keys.json');
  }

  const primaryGlobal = path.join(PRIMARY_CONFIG_DIR, 'gcp-oauth.keys.json');
  if (fs.existsSync(primaryGlobal)) {
    return primaryGlobal;
  }

  const legacyGlobal = path.join(LEGACY_GMAIL_CONFIG_DIR, 'gcp-oauth.keys.json');
  if (fs.existsSync(legacyGlobal)) {
    return legacyGlobal;
  }

  return path.join(getConfigDir(), 'gcp-oauth.keys.json');
}

/**
 * Resolves the path to the user tokens credentials JSON file.
 * Priority:
 * 1. `GOOGLE_CREDENTIALS_PATH` or `GMAIL_CREDENTIALS_PATH` environment variables.
 * 2. `credentials.json` inside `GOOGLE_CONFIG_DIR` or `GMAIL_CONFIG_DIR` (when explicitly set).
 * 3. `~/.google-mcp/credentials.json` (if exists)
 * 4. `~/.gmail-mcp/credentials.json` (if exists)
 * 5. Default to `credentials.json` inside the active configuration directory.
 *
 * @returns Absolute path to user tokens file.
 */
export function getCredentialsPath(): string {
  if (process.env.GOOGLE_CREDENTIALS_PATH) {
    return path.resolve(process.env.GOOGLE_CREDENTIALS_PATH);
  }
  if (process.env.GMAIL_CREDENTIALS_PATH) {
    return path.resolve(process.env.GMAIL_CREDENTIALS_PATH);
  }

  if (process.env.GOOGLE_CONFIG_DIR || process.env.GMAIL_CONFIG_DIR) {
    return path.join(getConfigDir(), 'credentials.json');
  }

  const primaryPath = path.join(PRIMARY_CONFIG_DIR, 'credentials.json');
  if (fs.existsSync(primaryPath)) {
    return primaryPath;
  }

  const legacyPath = path.join(LEGACY_GMAIL_CONFIG_DIR, 'credentials.json');
  if (fs.existsSync(legacyPath)) {
    return legacyPath;
  }

  return path.join(getConfigDir(), 'credentials.json');
}

/**
 * Checks whether valid OAuth client keys and user authorization tokens are present on disk.
 *
 * @returns Object indicating presence of keys and tokens.
 */
export function checkCredentialsStatus(): { hasKeys: boolean; hasTokens: boolean } {
  const keysPath = getOauthKeysPath();
  const credentialsPath = getCredentialsPath();
  const hasKeys = fs.existsSync(keysPath);
  const hasTokens = fs.existsSync(credentialsPath);
  return { hasKeys, hasTokens };
}

/**
 * Persists OAuth2 authorization tokens to disk with strict 0o600 file permissions.
 * Ensures the target configuration directory exists with 0o700 directory permissions.
 *
 * @param tokens - Authorization tokens received from Google OAuth2 provider.
 */
export function saveCredentials(tokens: Record<string, unknown>): void {
  const credentialsPath = getCredentialsPath();
  const dir = path.dirname(credentialsPath);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } else {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // Ignore if filesystem does not support chmod
    }
  }

  let mergedTokens = tokens;
  if (fs.existsSync(credentialsPath)) {
    try {
      const existing: unknown = JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
      if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
        mergedTokens = { ...(existing as Record<string, unknown>), ...tokens };
      }
    } catch {
      // If unparseable or corrupted, proceed with new tokens
    }
  }

  fs.writeFileSync(credentialsPath, JSON.stringify(mergedTokens, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });

  try {
    fs.chmodSync(credentialsPath, 0o600);
  } catch {
    // Ignore if filesystem does not support chmod
  }
}
