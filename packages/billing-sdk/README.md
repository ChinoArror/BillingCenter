# @aryuki-dev/billing-sdk

Billing client. Local V2.4 prerelease. Build all four packages from the BillingCenter workspace. Obtain the four tarballs and the deployment-specific contract from your owner. See BillingCenter /dev/docs for install and running examples. Use server-side credentials through HTTP or a Cloudflare Service Binding. This prerelease uses the isolated fixture contract.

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
