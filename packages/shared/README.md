# `@google-mcp/shared`

Shared OAuth 2.0 loopback authentication, canonical Google API scopes, credential path resolution, and error sanitization utilities for the 7-server Google MCP Suite (`google-gmail-mcp`, `google-calendar-mcp`, `google-drive-mcp`, `google-docs-mcp`, `google-sheets-mcp`, `google-tasks-mcp`, and `google-notes-mcp`).

## Exported Modules

All public symbols are re-exported from the package entrypoint (`@google-mcp/shared`):

- **`oauth/paths`**
  - `PRIMARY_CONFIG_DIR` (`~/.google-mcp`) and `LEGACY_GMAIL_CONFIG_DIR` (`~/.gmail-mcp`)
  - `getConfigDir()`, `getOauthKeysPath()`, `getCredentialsPath()`
  - `checkCredentialsStatus()`
  - `saveCredentials(tokens)`
  - `OAuthKeysJson`
- **`oauth/scopes`**
  - Service scope sets: `GMAIL_SCOPES`, `CALENDAR_SCOPES`, `DRIVE_SCOPES`, `DOCS_SCOPES`, `SHEETS_SCOPES`, `TASKS_SCOPES`, `NOTES_SCOPES`
  - Combined consumer suite scope set: `ALL_GOOGLE_SCOPES`
  - `SERVICE_SCOPES` map and `GoogleService` type
- **`oauth/client`**
  - `runInteractiveAuth(options?)`
  - `getAuthenticatedOAuth2Client(serviceTitle?, authCommand?)`
  - `InteractiveAuthOptions`, `OAuth2ClientInstance`
- **`errors/sanitizer`**
  - `formatSafeError(error, context)`
  - `ensureAuthenticated(serverTitle, authCommand?)`
  - `McpToolResponse`

## Consumer vs. Workspace Scope Boundary

- `ALL_GOOGLE_SCOPES` (used by `npm run auth`) combines the deduplicated scopes for the 6 consumer-supported services: **Gmail, Calendar, Drive, Docs, Sheets, and Tasks**. All services share `~/.google-mcp/credentials.json`; Google Desktop OAuth does not combine separate runs, so use `npm run auth` to authorize all 6 consumer services together (`npm run auth:<service>` writes a single-service token).
- `NOTES_SCOPES` (`keep`, `keep.readonly`) is intentionally **excluded** from `ALL_GOOGLE_SCOPES` because the Google Keep API requires Google Workspace enterprise accounts with domain-wide delegation and fails with `Error 400: invalid_scope` on personal `@gmail.com` accounts. Authorize Keep separately via `npm run auth:notes`.

## Security Guarantees

- **Restricted Credential Storage**: `saveCredentials()` ensures config directories use `0o700` and token files use `0o600` permissions (owner read/write only) and safely merges refreshed tokens.
- **Backward-Compatible Path Resolution**: Resolves `~/.google-mcp/credentials.json` first, falling back to `~/.gmail-mcp/credentials.json` when present; explicit `GOOGLE_*` / `GMAIL_*` env overrides take priority.
- **CSRF-Protected Loopback OAuth**: Generates a 256-bit random `state` parameter verified via `crypto.timingSafeEqual()`, binds only to `127.0.0.1` with strict TCP port validation (`0–65535`), and guards against duplicate callbacks.
- **Shell-Free HTTPS Browser Launch**: Validates browser URLs with `new URL()` requiring `https:` and spawns OS openers with argument arrays and `shell: false`.
- **Sanitized MCP Errors**: `formatSafeError()` strips stack traces in linear time and redacts quoted and unquoted `file://` URIs, UNC paths (`\\server\share\...`), Windows drive paths (`[A-Z]:\...`), Unix absolute paths (multi-segment and single-segment root `/` paths, including spaces and apostrophes in path segments), `Bearer` tokens, Google tokens (`ya29.*`, `1//*`, `GOCSPX-*`), and JSON/key-value credential fields (`access_token`, `refresh_token`, `client_secret`, `id_token`) while keeping standard `https://` API URLs, `~/.google-mcp/`, and relative taxonomy labels (e.g., `Action/Today`) intact.

## License

`SEE LICENSE IN LICENSE` — see the root [LICENSE](https://github.com/rfpacheco/google-mcp-suite/blob/main/LICENSE) file.
