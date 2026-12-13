# MCP sample App (Sample Notes)

An independent reference SubApp that demonstrates the complete AuthCenter V2 and MCP integration. It runs as its own
Cloudflare Worker (`mcp-sample-app`) with its own D1 database, its own V2 App registration (`mcp-sample`) and its own MCP
protected resource. It shares no runtime, configuration or data with AuthCenter or Billing and talks to them only
through their public interfaces. All data is synthetic.

## What it demonstrates

| Area | Implementation |
| --- | --- |
| V2 sign-in for the browser | `@aryuki-dev/auth-sdk`: Authorization Code + PKCE, server-side tokens, refresh with request IDs, App-scoped revoke |
| MCP protected resource | `@aryuki-dev/mcp-auth` `createMcpServer`: RFC 9728 metadata, 401/403 challenges, local JWT verification, approved-manifest tool filtering, status checks, activity reporting |
| Permissions | `src/manifest.mjs`: scopes `mcp-sample:items:{read,create,update,delete,publish}` (custom action `publish`), reserved read-only Billing scopes, reserved profile and email scopes, tool annotations |
| Account information | `get_profile` and `get_email` through `identityTools`: read from AuthCenter introspection on every call, never stored |
| Billing | Standard read-only tools through RFC 8693 delegated tokens (`billingTools`); `create_item` counts a meter unit with `meter:report` when `METER_CODE` is set |
| Revocation | Signed revocation events at `/.well-known/mcp-auth/events` feed a deny list; destructive tools use synchronous status checks |
| Agents in the App | The home page lists connected agents (icon, verification, permissions) from `POST /v2/auth/mcp-connections` |

## MCP tools

| Tool | Scope | Notes |
| --- | --- | --- |
| `whoami` | `items:read` | Opaque account ID, client, assurance level |
| `list_permissions` | `items:read` | Granted scopes and their state and end dates (introspection) |
| `search_items`, `get_item` | `items:read` | Only the caller's own items |
| `create_item` | `items:create` | Optional meter unit via delegated `meter:report` |
| `update_item` | `items:update` | |
| `delete_item` | `items:delete` | Destructive; needs 2-step verification at consent; synchronous status check |
| `publish_item` | `items:publish` | Custom action (external effect, high risk); public link `/p/{id}` |
| `billing_status`, `billing_allowance`, `billing_meters`, `billing_storage` | `billing:read` | Read-only; AI windows as percentages and reset times only |
| `billing_usage_history` | `billing_history:read` | AI usage as request counts only |
| `get_profile` | `profile:read` (reserved) | Account ID, username, full name, avatar URL |
| `get_email` | `email:read` (reserved) | Current email address and verification status |

## Files

- `src/worker.mjs` — routes: `/` (inspection UI), `/auth/*` (V2 sign-in), `/mcp`, protected resource metadata, revocation events, `/privacy`, `/terms`, `/p/{id}`.
- `src/manifest.mjs` — capability manifest (submitted on the cron schedule; AuthCenter ignores unchanged resubmissions).
- `migrations/0001_init.sql` — items, browser sessions, revoked grants, tool log.
- `wrangler.jsonc` — Worker configuration (SDKs are bundled from `../../packages/*/dist`; run `npm run build` at the repository root first).

## Setup (once)

1. Build the SDKs at the repository root: `node node_modules/typescript/bin/tsc -b`.
2. Create the database and apply the migration:
   `wrangler d1 create mcp-sample-app-db`, put its ID into `wrangler.jsonc`, then `wrangler d1 migrations apply mcp-sample-app-db --remote`.
3. Deploy once to learn the URL (`https://mcp-sample-app.<account>.workers.dev`), set `PUBLIC_ORIGIN` to it and deploy again.
4. Generate a service credential (48+ random characters) and keep it private. Set the secrets:
   `wrangler secret put SERVICE_CREDENTIAL` and `wrangler secret put SESSION_KEY` (another random value).
5. In the AuthCenter console, register a V2 App: App ID `mcp-sample`, callback `<PUBLIC_ORIGIN>/auth/callback`, access model Free,
   resource meters AI and Custom, and the same service credential. Complete the App profile (icon, homepage `<PUBLIC_ORIGIN>/`,
   privacy policy `<PUBLIC_ORIGIN>/privacy`, terms `<PUBLIC_ORIGIN>/terms`).
6. In **AI agents (MCP)**, add the resource `<PUBLIC_ORIGIN>/mcp` for `mcp-sample` (events URL `<PUBLIC_ORIGIN>/.well-known/mcp-auth/events`,
   personal tokens allowed). The cron submits the manifest within 5 minutes (or run the scheduled handler); approve the revision, then activate the resource.
7. Optional: define a custom meter in Billing for `mcp-sample` and set `METER_CODE`.
8. Optional for reviewers: create a test identity allowed for `mcp-sample` and enable **AI agent review** for it.

## Connecting an AI client

Use only the MCP endpoint URL; no token is configured by hand.

- Codex CLI: `codex mcp add sample-notes --url <PUBLIC_ORIGIN>/mcp`, then `codex mcp login sample-notes`.
- Claude Code: `claude mcp add --transport http sample-notes <PUBLIC_ORIGIN>/mcp`, then `/mcp` to authenticate.
- VS Code: add an HTTP MCP server with the URL; sign in when prompted.

The client opens Aryuki Account; sign in (or use a reviewer test identity), choose permissions and a duration, and approve.

## Tests

`npm test` runs the Worker against an in-memory database with a simulated AuthCenter configuration. End-to-end checks run
against the deployed Worker with a real AI client (see the developer guide *MCP integration* and the acceptance checklist).
