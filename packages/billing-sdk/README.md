# @aryuki-dev/billing-sdk

Billing client for Apps: usage windows, entitlements, models, subscriptions, meters, reset cards and storage
attachment commands, plus `BillingBrowserClient` for same-origin Checkout and Portal on the Billing site. Use server-side
credentials through HTTPS or a Cloudflare Service Binding.

## Install

The packages are private on GitHub Packages under `@aryuki-dev`. Add this to the project `.npmrc` and authenticate with a
read-only Packages token that has access to the `@aryuki-dev` packages (keep the token out of the repository):

```
@aryuki-dev:registry=https://npm.pkg.github.com
```

```sh
npm install @aryuki-dev/billing-sdk@0.1.0-alpha.3 @aryuki-dev/shared-types@0.1.0-alpha.1
```

Prereleases are published with the `alpha` dist-tag. Pin exact versions.

## Subscriptions (0.1.0-alpha.3)

```ts
const { items } = await billing.subscriptions({ accessToken: billingUserToken });
const live = items.find(item => item.app_id === 'studio' && item.active);
// live.plan_id, live.interval ('month' | 'year'), live.access_until (epoch seconds), live.cancel_at_period_end
```

Subscriptions are bought through `BillingBrowserClient.checkout` with the plan's price code
(`sub-<plan>-month` or `sub-<plan>-year`, quantity 1) and managed in the Stripe billing portal. Access is granted per paid
invoice until the period end plus the plan's grace days; use `entitlements` for the authoritative access decision.

## Meters and reset cards (0.1.0-alpha.3)

```ts
const app = { accessToken: userToken, serviceToken: appServiceToken };
const op = 'export-' + crypto.randomUUID();
await billing.reserveMeter({ app_id: 'notes', meter_code: 'exports', operation_id: op, quantity: 1 }, app);
// ...do the work...
await billing.commitMeter({ app_id: 'notes', meter_code: 'exports', operation_id: op, actual_quantity: 1 }, app);
// or, if the work did not happen:
await billing.releaseMeter({ app_id: 'notes', meter_code: 'exports', operation_id: op, reason: 'canceled' }, app);

const { items } = await billing.resetCards({ accessToken: billingUserToken });
await billing.redeemReset({ app_id: 'notes', card_id: items[0].card_id, operation_id: 'redeem-' + crypto.randomUUID() }, app);
```

The App must declare a business meter in its AuthCenter registry so its tokens carry the `meter:report` scope.
`operation_id` is sent as the `Idempotency-Key`; retry with the same value after a network failure.
