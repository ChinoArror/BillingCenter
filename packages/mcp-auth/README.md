# @aryuki-dev/mcp-auth (unpublished)

Helpers for a SubApp MCP endpoint acting as an OAuth protected resource of AuthCenter V2:

- `protectedResourceMetadata()` and `metadataUrl()` — RFC 9728 document with a single authorization server.
- `unauthorized()` / `insufficientScope()` — `WWW-Authenticate` challenges (401 with `resource_metadata` and initial scopes; 403 step-up).
- `createVerifier()` — local ES256 verification of AuthCenter MCP access tokens (audience = this resource, `token_use: mcp`).
- `authorizeTool()` / `visibleTools()` — enforce the approved capability manifest (`app-config` → `mcp`).
- `ActivityReporter` — required meaningful-activity marks (one per grant per hour; refresh never counts).
- `reauthorizationGuidance()` and `buildManifest()`.
- `createMcpServer()` — a stateless Streamable HTTP MCP endpoint with authorization built in (401/403 challenges, tool filtering, status checks, activity).
- `resourceConfigLoader()` and `submitManifest()` — read the approved manifest from `app-config`; submit the manifest idempotently.
- `StatusChecker`, `Denylist`, `verifyRevocationEvent()`, `exchangeForDelegatedToken()`, `billingTools()` — status checks, revocation events, RFC 8693 delegation and the standard read-only Billing tools.
- `identityTools()` — the standard `get_profile` and `get_email` tools for the reserved, independent `<app>:profile:read` and `<app>:email:read` permissions (opt in with `buildManifest({ identityTools: ['profile', 'email'] })`). Values come from AuthCenter introspection on every call; nothing is stored.

Reference implementation: `examples/mcp-sample-app`.

The package is private and is not published. Publication needs separate owner approval. See `design/mcp-authorization`.
