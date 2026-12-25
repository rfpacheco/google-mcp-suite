# Security Policy

## Reporting Security Issues

We take the security of the **Google MCP Suite** (`google-mcp-suite`: `@google-mcp/shared`, `google-gmail-mcp`, `google-calendar-mcp`, `google-drive-mcp`, `google-docs-mcp`, `google-sheets-mcp`, `google-tasks-mcp`, and `google-notes-mcp`) seriously. Because these servers interface with Google APIs and process user data locally, we treat security vulnerabilities with high priority.

If you discover a security vulnerability or potential exposure:
1. **Do not disclose it publicly** on GitHub issues, discussions, or social media.
2. Report it privately using **[GitHub Private Vulnerability Reporting](https://github.com/rfpacheco/google-gmail-mcp/security/advisories/new)** on this repository.

Please include:
- A description of the affected package(s) and potential impact.
- Steps to reproduce or a proof of concept.
- Details of your environment (Node.js version, OS).

We will acknowledge receipt within 48 hours and provide a remediation timeline.

---

## Security Architecture & Guarantees

All 8 packages in the Google MCP Suite follow strict local-first security principles:

### 1. Local-Only OAuth 2.0 Credentials & Hardened Loopback Flow (`@google-mcp/shared`)
- **Client Secrets:** Your Google Cloud OAuth 2.0 Client ID and secret (`gcp-oauth.keys.json`) stay only on your local filesystem and are strictly gitignored.
- **Restricted Token Storage:** Access and refresh tokens are saved to `~/.google-mcp/credentials.json` (with backward-compatible fallback to `~/.gmail-mcp/credentials.json`). Parent directories are created/enforced with mode `0o700` and token files with mode `0o600` (owner read/write only).
- **CSRF-Protected Loopback Server:** Interactive OAuth binds exclusively to `127.0.0.1` with validated TCP port bounds (`0–65535`), enforces a 256-bit random `state` parameter verified using `crypto.timingSafeEqual()`, guards against duplicate callback replay, and exchanges tokens directly with Google OAuth endpoints (`oauth2.googleapis.com`).
- **Shell-Free HTTPS Browser Launch:** The OAuth consent URL is validated via `new URL()` requiring `https:` and opened using OS argument-array spawning with `shell: false`.
- **Consumer vs. Workspace Scope Isolation:** `ALL_GOOGLE_SCOPES` (`npm run auth`) requests only the 6 consumer-accessible services (Gmail, Calendar, Drive, Docs, Sheets, Tasks). Workspace-only Google Keep scopes (`keep`, `keep.readonly`) are excluded from `ALL_GOOGLE_SCOPES` and authorized separately via `npm run auth:notes`.

### 2. Zero Telemetry & Privacy Guarantee
- None of the 8 packages contain telemetry, tracking, or analytics code.
- No email, calendar, file, document, spreadsheet, task, or note contents are transmitted to any third-party relay, cloud proxy, or external service.
- All filtering, sorting, and triage evaluations execute locally on your machine.

### 3. Explicit Tool Annotations & Gmail Safety Boundaries
- Every tool across all 7 MCP servers (43 tools total) declares explicit boolean MCP behavior annotations: `readOnlyHint`, `destructiveHint`, and `idempotentHint`.
- **Gmail (`google-gmail-mcp`)** exposes zero message deletion (`users.messages.delete`) or trash (`users.messages.trash`) MCP tools. Message trashing is exclusively available through the manual CLI (`npm run purge -- --execute`; defaults to `--dry-run`).
- Destructive tools in other servers (e.g., deleting events, files, tasks, or notes; clearing or overwriting sheet ranges; replacing document text; or updating event/task fields) explicitly declare `destructiveHint: true` (and `docs_replace_text` and `tasks_sync_due_to_calendar` declare `idempotentHint: false`).

### 4. Sanitized MCP Error Responses
- All MCP tool errors pass through `formatSafeError()` in `@google-mcp/shared`.
- Stack traces are stripped in linear time and sensitive data is redacted before returning responses to MCP clients: quoted and unquoted `file://` URIs, UNC paths (`\\server\share\...`), Windows drive paths (`[A-Z]:\...`), Unix absolute paths (multi-segment and single-segment root `/` paths, including spaces and apostrophes in path segments), `Bearer` tokens, Google tokens (`ya29.*`, `1//*`, `GOCSPX-*`), and JSON or key-value credential fields (`access_token`, `refresh_token`, `client_secret`, `id_token`), while preserving standard `https://` API URLs, `~/.google-mcp/`, and relative taxonomy labels (e.g., `Action/Today`).

### 5. Supply-Chain, Dependency & Release Safety
- The suite maintains **0 production vulnerabilities** enforced in CI via `npm audit --omit=dev --audit-level=moderate`.
- External runtime dependencies are minimized to official Google APIs (`googleapis`), the MCP SDK (`@modelcontextprotocol/sdk`), runtime schema validation (`zod`), and `dotenv` (Gmail CLI compatibility).
- Release packages ship only built `dist/` artifacts and intended docs/examples (`npm pack --workspace <pkg> --dry-run`), and GitHub Releases publish via npm OIDC Trusted Publishing with `--provenance` without swallowing publish errors.
