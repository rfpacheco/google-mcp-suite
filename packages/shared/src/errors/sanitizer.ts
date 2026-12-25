/**
 * Error Sanitization and Safe MCP Response Formatting.
 *
 * Implements strict sanitization for all tool error outputs to prevent exposing
 * sensitive credentials, bearer tokens, absolute filesystem paths, or internal stack traces to MCP clients.
 *
 * @packageDocumentation
 */

import { checkCredentialsStatus } from '../oauth/paths.js';

/**
 * Standard MCP tool response interface adhering to Model Context Protocol specification.
 */
export interface McpToolResponse {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

/**
 * Sanitizes errors to prevent exposing raw stack traces, authorization tokens, or internal filesystem paths.
 *
 * @param error - The error caught during tool execution.
 * @param context - Contextual operation label.
 * @returns Sanitized error response for MCP client.
 */
export function formatSafeError(error: unknown, context: string): McpToolResponse {
  let message: string;
  if (error instanceof Error) {
    message = error.message;
  } else if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof (error as { message: unknown }).message === 'string'
  ) {
    message = (error as { message: string }).message;
  } else {
    message = String(error);
  }

  // Strip stack trace in linear time (avoids quadratic backtracking on large whitespace inputs)
  const stackIdx = message.search(/\r?\n[ \t]+at[ \t]+\S/);
  if (stackIdx !== -1) {
    message = message.slice(0, stackIdx);
  }
  message = message.trim();

  // Protect http(s):// URLs during path redaction so API URLs remain intact
  const preservedUrls: string[] = [];
  message = message.replace(/https?:\/\/[^\s'"`,;)}\]]+/gi, (match) => {
    const idx = preservedUrls.push(match) - 1;
    return `\u0000URL_${idx}\u0000`;
  });

  // Redact standalone tokens and JSON secrets before unquoted path matching so 1//* refresh tokens are never treated as path slashes
  message = message.replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]');
  message = message.replace(/ya29\.[a-zA-Z0-9._\-]+/g, '[REDACTED_TOKEN]');
  message = message.replace(/1\/\/[a-zA-Z0-9._\-]+/g, '[REDACTED_TOKEN]');
  message = message.replace(/GOCSPX-[a-zA-Z0-9_\-]+/g, '[REDACTED_TOKEN]');
  message = message.replace(
    /"(access_token|refresh_token|client_secret|id_token)"\s*:\s*"[^"]*"/gi,
    '"$1":"[REDACTED_TOKEN]"'
  );

  // Redact quoted paths first (single, double, backtick) to handle arbitrary spaces, apostrophes, and root '/' paths cleanly
  message = message.replace(
    /'(?:file:\/\/(?:[^'\r\n]|'(?=[A-Za-z0-9]))+|\\\\[^\\/\s'\r\n]+\\(?:[^'\r\n]|'(?=[A-Za-z0-9]))+|[A-Za-z]:\\(?:[^'\r\n]|'(?=[A-Za-z0-9]))+|\/[A-Za-z0-9._~-](?:[^'\r\n]|'(?=[A-Za-z0-9]))*)'/gi,
    "'[REDACTED_PATH]'"
  );
  message = message.replace(
    /"(?:file:\/\/[^"\r\n]+|\\\\[^\\/\s"\r\n]+\\[^"\r\n]+|[A-Za-z]:\\[^"\r\n]+|\/[A-Za-z0-9._~-][^"\r\n]*)"/gi,
    '"[REDACTED_PATH]"'
  );
  message = message.replace(
    /`(?:file:\/\/[^`\r\n]+|\\\\[^\\/\s`\r\n]+\\[^`\r\n]+|[A-Za-z]:\\[^`\r\n]+|\/[A-Za-z0-9._~-][^`\r\n]*)`/gi,
    '`[REDACTED_PATH]`'
  );

  // Redact unquoted file:// URIs (supporting bounded spaces and apostrophes within segments)
  message = message.replace(
    /file:\/\/\/?(?:[A-Za-z]:\/)?(?:(?:[^/\s='"`,;:{}\[\]()\u0000]|'(?=[A-Za-z0-9]))+(?: (?:[A-Za-z0-9._-]|'(?=[A-Za-z0-9]))+){0,3}\/)*(?:[^\s'"`,;)}\]\u0000]|'(?=[A-Za-z0-9]))+/gi,
    '[REDACTED_PATH]'
  );

  // Redact unquoted UNC paths (\\server\share\...)
  message = message.replace(
    /\\\\(?:[^\\/\s='"`,;:{}\[\]()\u0000]|'(?=[A-Za-z0-9]))+\\(?:(?:[^\\/\s='"`,;:{}\[\]()\u0000]|'(?=[A-Za-z0-9]))+(?: (?:[A-Za-z0-9._()-]|'(?=[A-Za-z0-9]))+){0,3}\\)*(?:[^\\/\s='"`,;:{}\[\]()\u0000]|'(?=[A-Za-z0-9]))+/g,
    '[REDACTED_PATH]'
  );

  // Redact unquoted Windows drive paths (C:\..., supporting bounded spaces and apostrophes in segments)
  message = message.replace(
    /(?<![A-Za-z0-9_])[A-Za-z]:\\(?:(?:[^\\/\s='"`,;:{}\[\]()\u0000]|'(?=[A-Za-z0-9]))+(?: (?:[A-Za-z0-9._()-]|'(?=[A-Za-z0-9]))+){0,3}\\)*(?:[^\\/\s='"`,;:{}\[\]()\u0000]|'(?=[A-Za-z0-9]))*/g,
    '[REDACTED_PATH]'
  );

  // Redact unquoted multi-segment Unix absolute paths while preserving relative labels (e.g. Action/Today), ~/.google-mcp/, and prose connectors
  message = message.replace(
    /(?<![A-Za-z0-9._~/\\-])\/(?!\/)(?:(?:[^/\s='"`,;:{}\[\]()\u0000]|'(?=[A-Za-z0-9]))+(?: (?!(?:at|in|on|to|from|for|with|by|of|and|or|as|is|was|via|into|onto|calling|reading|writing|opening|failed|error)\b)(?:[A-Za-z0-9._-]|'(?=[A-Za-z0-9]))+){0,3}\/(?!\/))+(?:[^/\s='"`,;:{}\[\]()\u0000]|'(?=[A-Za-z0-9]))*/g,
    '[REDACTED_PATH]'
  );

  // Redact unquoted single-segment root '/' paths (e.g. /credentials.json, /secret) while preserving ~/.google-mcp/ and Action/Today
  message = message.replace(
    /(?<![A-Za-z0-9._~/\\-])\/[A-Za-z0-9._-](?:[A-Za-z0-9._-]|'(?=[A-Za-z0-9]))+/g,
    '[REDACTED_PATH]'
  );

  // Restore protected http(s):// URLs before URL token/query-parameter secret redaction
  message = message.replace(
    /\u0000URL_(\d+)\u0000/g,
    (_m, idxStr: string) => preservedUrls[Number(idxStr)] ?? ''
  );

  // Redact any OAuth tokens or query/key-value secrets present inside restored URLs or remaining text
  message = message.replace(/ya29\.[a-zA-Z0-9._\-]+/g, '[REDACTED_TOKEN]');
  message = message.replace(/1\/\/[a-zA-Z0-9._\-]+/g, '[REDACTED_TOKEN]');
  message = message.replace(/GOCSPX-[a-zA-Z0-9_\-]+/g, '[REDACTED_TOKEN]');
  message = message.replace(
    /\b(access_token|refresh_token|client_secret|id_token)\s*=\s*[^\s&'",;)}\]]+/gi,
    '$1=[REDACTED_TOKEN]'
  );

  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: `Error during ${context}: ${message}`,
      },
    ],
  };
}

/**
 * Verifies that Google Cloud OAuth client keys and user authorization tokens are present on disk.
 * Returns a user-friendly error response without leaking absolute paths if credentials are unconfigured.
 *
 * @param serverTitle - Display title of the MCP server (e.g. "Gmail", "Calendar").
 * @param authCommand - Recommended command to run authentication (e.g. "npm run auth" or "npx google-gmail-mcp auth").
 * @returns Error response if unauthenticated, or null if credentials exist.
 */
export function ensureAuthenticated(
  serverTitle: string,
  authCommand: string = 'npm run auth'
): McpToolResponse | null {
  const { hasKeys, hasTokens } = checkCredentialsStatus();

  if (!hasKeys) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Error: Missing Google Cloud OAuth Client credentials. Place gcp-oauth.keys.json in the project root, ~/.google-mcp/, or ~/.gmail-mcp/, or specify path via GOOGLE_OAUTH_PATH environment variable.`,
        },
      ],
    };
  }

  if (!hasTokens) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Error: ${serverTitle} credentials are not authenticated. Run "${authCommand}" to authorize access.`,
        },
      ],
    };
  }

  return null;
}
