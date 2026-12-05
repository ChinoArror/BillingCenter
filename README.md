# Aryuki BillingCenter V2.4

This Worker serves the Billing storefront, account and operator workspaces, documentation, and Billing APIs. The SDKs live under `packages/`.

Use Node.js 22 or later and npm. Run `npm ci`, `npm run build`, `npm test`, and `npm run test:e2e`. Run `npm run pack` and `npm run verify:install` to check the SDK artifacts and install them in an independent example project.

The build generates English and Japanese documentation in `public/`. English is the default at `/dev/docs` and `/user/docs`. For environment setup and release procedures, see [operations](docs/ops/runbook.md). Use Wrangler’s local environment for development.
