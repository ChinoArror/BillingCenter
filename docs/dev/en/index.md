---
title: Billing for developers
summary: Connect a SubApp to Aryuki Billing to read entitlements and usage, send people to checkout, and meter work.
updated: 2026-12-10
---

Aryuki Billing decides who may use a V2 App and how much. Your SubApp signs people in with Aryuki Account, then asks Billing what the signed-in person is entitled to. Prices, plans, gifts and refunds are managed in Billing, not in your App.

## What Billing gives your App {#capabilities}

| Need | Use | Where it runs |
| --- | --- | --- |
| Is this person allowed to use my App? | `BillingClient` entitlements and usage | Your backend |
| How much allowance is left? | `BillingClient.usage()` | Your backend |
| Let the person buy or subscribe | Link to the Store, or `BillingBrowserClient.checkout()` on the Billing origin | Browser |
| Count work such as exports | Meters: reserve, then commit or release | Your backend |
| Let people store files | Storage policy and reservations | Your backend |
| AI with shared limits | `AiClient` through an alias (charged in US dollars of usage; 1 AI credit = US$1) | Your backend |
| Remove files when a person's storage stays over the limit | `storageRemovals()`, then release each allocation | Your backend |

> [!IMPORTANT]
> Service credentials stay on your backend. Browsers only ever hold your App's own session cookie. Never ship a service token in client-side code.

## Quickstart {#quickstart}

These steps connect a Cloudflare Worker backend to Billing and read the signed-in person's usage. They assume your App is already registered as a V2 App in Aryuki Account.

**Before you start**

- Your App ID, its service credential and an exact HTTPS callback URL, from **Aryuki Account → Administration → Applications**.
- Node.js 20 or later and access to the private `@aryuki-dev` packages (see [Install the SDK](/dev/docs/installation.html)).

1. **Install the packages.** Pin exact prerelease versions.

   ```powershell
   npm install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.3 @aryuki-dev/billing-sdk@0.1.0-alpha.3
   ```

2. **Bind the Aryuki services.** Workers in the same Cloudflare account reach AuthCenter and Billing through service bindings. Other backends use `HttpTransport` with the public HTTPS origins instead.

   ```toml
   [[services]]
   binding = "AUTH"
   service = "<auth-center-worker-name>"

   [[services]]
   binding = "BILLING"
   service = "<billing-worker-name>"
   ```

3. **Exchange the sign-in code on your backend.** After Aryuki Account redirects back to your callback with a code, exchange it together with the PKCE verifier you stored when the sign-in started.

   ```js
   import { AuthClient } from '@aryuki-dev/auth-sdk';
   import { ServiceBindingTransport } from '@aryuki-dev/shared-types';

   const auth = new AuthClient(new ServiceBindingTransport(env.AUTH), env.APP_ID);
   const { access_token } = await auth.exchange(
     { code, verifier, redirectUri: 'https://app.example.com/callback' },
     { serviceToken: env.APP_SERVICE_TOKEN },
   );
   ```

4. **Ask Billing about the person.**

   ```js
   import { BillingClient } from '@aryuki-dev/billing-sdk';

   const billing = new BillingClient(new ServiceBindingTransport(env.BILLING));
   const usage = await billing.usage({ accessToken: access_token, serviceToken: env.APP_SERVICE_TOKEN });
   // usage.session.remaining_percent, usage.weekly.resets_at, usage.extra_credits.available
   ```

**Expected result:** `usage` contains the 5-hour and weekly windows, each with `remaining_percent` (0–100) and `resets_at` (an ISO time, or `null` before first use), and the person's Extra AI Credits.

> [!TIP]
> To try this without real accounts, run the fixture examples from the Billing repository: `npm run test:e2e` drives the same calls through both `HttpTransport` and `ServiceBindingTransport`.

## Send people to Billing {#workspace-links}

Link to Billing instead of rebuilding account pages in your App. Billing chooses the right workspace for the signed-in person.

| Link | Opens |
| --- | --- |
| `https://billing.aryuki.com/store` | The public Store |
| `https://billing.aryuki.com/user?view=usage` | The person's usage |
| `https://billing.aryuki.com/user?view=subscriptions` | Their subscriptions |
| `https://billing.aryuki.com/user?view=transactions` | Their purchases and refunds |
| `https://billing.aryuki.com/user?view=apps` | Apps they can use |
| `https://billing.aryuki.com/user?view=storage` | Their file storage |

## Planned: unified metering pilots (pending) {#planned-metering}

> [!NOTE]
> **Status: pending.** The services this needs (agent runs, compute and items as sellable resources) are not available yet. Nothing here can be used today.

**Goal.** Charge for work other than AI tokens and storage in the same way: an App reports work on a Billing meter, the person's plan or a purchase covers it, and Billing shows usage and limits.

**Plan for when the services exist.**

1. **One pilot at a time** on the existing App meters (reserve, then commit or release): agent runs (one per completed task), compute (execution seconds) or items.
2. **Shared meters only when two Apps offer the same service in the same unit**; otherwise each App keeps its own meter.
3. **Make it sellable:** offer the resource as a one-time purchase (a custom product) or as a subscription benefit (part of a platform plan), and show it on the person's **Usage** page.
4. **Tests:** reservations never exceed the limit under concurrent calls; a release returns the reservation; usage is recorded per App; refunds withdraw only what is unused.

Until then, Apps that need to count work use [Meters](/dev/docs/api.html) with their own per-person limits.

## Next steps {#next}

- [Install the SDK](/dev/docs/installation.html): package versions, registry access and verification.
- [API and integration reference](/dev/docs/api.html): endpoints, transports, meters, storage, subscriptions and AI aliases.
- [SubApp integration, start to finish](https://accounts.aryuki.com/dev/docs/en/subapp-integration-v2): the complete V2 process (registration form, sign-in, profile token, Billing, storage, go-live checklist) and how it differs from Legacy Apps.
- [Aryuki Account developer docs](https://accounts.aryuki.com/dev/docs/en): sign-in, silent renewal and multiple accounts.
