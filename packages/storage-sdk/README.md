# @aryuki-dev/storage-sdk

Worker routes for protocol version 1. The SubApp owns the file index, ACL, D1 and private storage. This package sends the verified storage facts and operation IDs to Billing.

Apply `migrations/0001_attachment_sessions.sql` to the SubApp D1. Bind its R2 bucket and configure `R2BindingAdapter` or a provider-tested `S3CompatibleAdapter`. Mount `createStorageHandler` under the SubApp origin and supply a user-session verifier. The same internal handler can use Billing through `ServiceBindingTransport` or authenticated HTTPS via `HttpTransport`. See the workspace `examples/storage-worker.mjs` and `examples/storage-policies.mjs` for the small and multipart configurations.

The R2 Binding path uses Workers `FixedLengthStream` and supports single PUT, multipart and Range. The local tests use compatibility date 2026-03-01 with native Worker APIs. `nodejs_compat` is unnecessary. S3 direct transfers require a specific provider and CORS configuration that enforce signed length and conditional creation. This SDK uses `aws4fetch` 1.0.20 for S3 signatures. Validate the provider before enabling the direct mode. Verify response streaming and conditional operations separately for new providers.

Mount `reconcilePrivateStorage` in the App scheduled handler for expired sessions and superseded versions. Inspect stuck `allocating` and `commit_pending` sessions. Retrying a completion uses its original Billing operation. The App must retain its database and reconciliation state during an SDK rollback.

Build from BillingCenter with `npm run build`, `npm test`, `npm run pack` and `npm run verify:install`. Install the `artifacts/` tarballs into an isolated project or use them in the workspace. The distribution is private on GitHub Packages under `@aryuki-dev`. Use an authorized read-only Packages token for registry installs (`@aryuki-dev:registry=https://npm.pkg.github.com`). 0.1.0-alpha.3 depends on `@aryuki-dev/billing-sdk@0.1.0-alpha.3`.
