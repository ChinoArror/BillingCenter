import assert from 'node:assert/strict';
import test from 'node:test';
import { createPortal, portalRoute } from '../src/stripe/portal.mjs';

test('Portal uses the signed-in owner mapping, exact mode and configuration, and a fixed return URL', async () => {
  const origin = 'https://billing.aryuki.com';
  const ingress = { publicOrigin: origin };
  const env = {
    STRIPE_ACCOUNT_ID: 'acct_a',
    STRIPE_WEBHOOK_MODE: 'live',
    STRIPE_PORTAL_ENABLED: 'true',
    STRIPE_PORTAL_CONFIGURATION_ID: 'bpc_a',
    DB: { prepare: () => ({ bind: (...args) => ({ first: async () =>
      args.join(',') === 'acct_a,live,user-a' ? { stripe_customer_id: 'cus_a' } : null,
    }) }) },
  };
  let url = 'https://billing.stripe.com/p/session/fixture';
  let calls = 0;
  const stripe = { async createPortalSession(customer, configuration, returnUrl) {
    calls++;
    assert.deepEqual([customer, configuration, returnUrl], ['cus_a', 'bpc_a', origin + '/user?view=transactions']);
    return { object: 'billing_portal.session', customer, configuration, return_url: returnUrl, livemode: true, url };
  } };
  assert.equal((await portalRoute(new Request(origin + '/v1/billing/portal', {
    method: 'POST', headers: { Origin: 'https://example.invalid' },
  }), env, ingress)).status, 403);
  assert.equal((await createPortal(env, stripe, 'user-b', origin)).status, 404);
  assert.equal((await createPortal({ ...env, STRIPE_PORTAL_ENABLED: 'false' }, stripe, 'user-a', origin)).status, 503);
  assert.equal(calls, 0);
  const response = await createPortal(env, stripe, 'user-a', origin);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { url });
  url = 'https://billing.stripe.com.example.invalid/p/session/fixture';
  assert.equal((await createPortal(env, stripe, 'user-a', origin)).status, 503);
});
