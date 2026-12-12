# @aryuki-dev/mcp-auth (unpublished)

Helpers for a SubApp MCP endpoint acting as an OAuth protected resource of AuthCenter V2:

- `protectedResourceMetadata()` and `metadataUrl()` — RFC 9728 document with a single authorization server.
- `unauthorized()` / `insufficientScope()` — `WWW-Authenticate` challenges (401 with `resource_metadata` and initial scopes; 403 step-up).
- `createVerifier()` — local ES256 verification of AuthCenter MCP access tokens (audience = this resource, `token_use: mcp`).
- `authorizeTool()` / `visibleTools()` — enforce the approved capability manifest (`app-config` → `mcp`).
- `ActivityReporter` — required meaningful-activity marks (one per grant per hour; refresh never counts).
- `reauthorizationGuidance()` and `buildManifest()`.

The package is private and is not published. Publication needs separate owner approval. See `design/mcp-authorization`.
