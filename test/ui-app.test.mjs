import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  ACCOUNT_LOGIN_URL,
  BILLING_AUTH_ENDPOINTS,
  BILLING_ENDPOINTS,
  BILLING_LOGIN_URL,
  CheckoutOperationTracker,
  buildLoginUrl,
  classifyOrderStatusTone,
  createCheckoutSession,
  fetchResource,
  formatBytes,
  formatMoney,
  formatOrderStatus,
  logoutSession,
  parseCatalogResponse,
  parseEntitlementsResponse,
  parseNotificationPreferencesResponse,
  parseNotificationsResponse,
  parseOrdersResponse,
  parseSessionResponse,
  parseUsageResponse,
  sanitizeActionUrl,
  validateStripeCheckoutUrl,
} from '../web/src/lib/billing-api.ts';
import { resolveInitialTheme } from '../web/src/lib/theme.ts';

const jsonResponse = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

test('theme resolution preserves AuthCenter query > storage > system priority', () => {
  assert.equal(resolveInitialTheme('?theme=dark', 'light', false), 'dark');
  assert.equal(resolveInitialTheme('?theme=light', 'dark', true), 'light');
  assert.equal(resolveInitialTheme('', 'dark', false), 'dark');
  assert.equal(resolveInitialTheme('', null, true), 'dark');
  assert.equal(resolveInitialTheme('', null, false), 'light');
  assert.equal(resolveInitialTheme('?theme=invalid', null, true), 'dark');
});

test('login URLs build top-level BFF return_to paths safely', () => {
  assert.equal(BILLING_LOGIN_URL, '/user');
  assert.equal(buildLoginUrl('billing'), '/user');
  assert.equal(buildLoginUrl('orders'), '/user?view=transactions');
  assert.equal(buildLoginUrl('entitlements'), '/user?view=apps');
  assert.equal(BILLING_AUTH_ENDPOINTS.logout, '/auth/logout');
});

test('billing API parsers validate live shapes and sanitize unsafe URLs', () => {
  assert.deepEqual(parseCatalogResponse({ items: [] }), { items: [], topup: null });
  // The credit top-up offer is read only when it is complete and sensible.
  assert.deepEqual(parseCatalogResponse({ items: [], topup: { currency: 'hkd', min: 30, max: 500, units_per_hkd: 128000, validity_days: 365 } }).topup,
    { currency: 'hkd', min: 30, max: 500, unitsPerHkd: 128000, validityDays: 365 });
  assert.equal(parseCatalogResponse({ items: [], topup: { currency: 'hkd', min: 600, max: 500, units_per_hkd: 128000, validity_days: 365 } }).topup, null);
  assert.equal(parseCatalogResponse({ items: [], topup: { currency: 'hkd', min: 30, max: 500, units_per_hkd: 0.5, validity_days: 365 } }).topup, null);
  assert.equal(parseCatalogResponse({ nope: true }), null);

  const catalog = parseCatalogResponse({
    items: [
      {
        id: 'pro-monthly',
        name: 'Aryuki Pro',
        currency: 'usd',
        unit_amount: 1200,
        interval: 'month',
        access_model: 'subscription',
        price_code: 'pro_monthly',
      },
    ],
  });
  assert.equal(catalog?.items.length, 1);
  assert.equal(catalog?.items[0].currency, 'USD');
  assert.equal(catalog?.items[0].priceCode, 'pro_monthly');
  assert.equal(formatMoney(1200, 'USD')?.includes('12'), true);

  const session = parseSessionResponse({ authenticated: true, user_uuid: 'u-1', email: 'a@example.com' });
  assert.equal(session?.authenticated, true);
  assert.equal(session?.user_uuid, 'u-1');
  assert.equal(session?.email, 'a@example.com');
  assert.equal(parseSessionResponse({ authenticated: 'yes' }), null);

  const orders = parseOrdersResponse({
    items: [
      {
        order_id: 'ord_001',
        price_code: 'credits_1000',
        quantity: 2,
        currency: 'usd',
        unit_amount: 500,
        status: 'pending',
        created_at: '2026-12-05T08:00:00Z',
      },
      {
        order_id: 'ord_002',
        price_code: 'pro_monthly',
        quantity: 1,
        currency: 'USD',
        unit_amount: 1200,
        status: 'paid',
        created_at: 1764921600,
      },
      {
        order_id: 'bad_qty',
        price_code: 'pro_monthly',
        quantity: 0,
        currency: 'usd',
        unit_amount: 1200,
        status: 'paid',
      },
    ],
  });
  assert.equal(orders?.items.length, 2);
  assert.equal(orders?.items[0].currency, 'USD');
  assert.equal(orders?.items[0].quantity, 2);
  assert.equal(orders?.items[1].created_at, new Date(1764921600 * 1000).toISOString());
  assert.equal(classifyOrderStatusTone('paid'), 'success');
  assert.equal(classifyOrderStatusTone('pending'), 'warning');
  assert.equal(classifyOrderStatusTone('expired'), 'danger');
  assert.equal(formatOrderStatus('checkout_created'), 'Checkout Created');

  const usage = parseUsageResponse({
    session: { remaining_percent: 82, resets_at: '2026-12-05T08:00:00Z' },
    weekly: { remaining_percent: 64, resets_at: '2026-12-10T00:00:00Z' },
    extra_credits: { available: 2500 },
    allow_extra_usage: false,
    storage: { used_bytes: 1048576, limit_bytes: 1073741824 },
    reset_cards: { available: 1 },
    meters: [{ meter_code: 'pdf_export', available: 10 }],
  });
  assert.equal(usage?.session.remaining_percent, 82);
  assert.equal(usage?.extra_credits.available, 2500);
  assert.equal(usage?.allow_extra_usage, false);
  assert.equal(formatBytes(1048576), '1.0 MB');
  assert.equal(parseUsageResponse({ session: { remaining_percent: 150, resets_at: null } }), null);

  const entitlements = parseEntitlementsResponse({
    items: [
      { app_id: 'notes-desktop', access: true, permanent: 1, source: 'purchase' },
      { app_id: 'bad-missing-access' },
    ],
  });
  assert.equal(entitlements?.items.length, 1);
  assert.equal(entitlements?.items[0].permanent, true);

  const notifications = parseNotificationsResponse({
    items: [
      {
        id: 'n1',
        category: 'usage',
        title: '5h window at 20%',
        read: false,
        action_url: 'javascript:alert(1)',
      },
      {
        id: 'n2',
        category: 'billing',
        title: 'Receipt ready',
        read: true,
        action_url: '/user/docs/payments.html',
      },
    ],
  });
  assert.equal(notifications?.unread_count, 1);
  assert.equal(notifications?.items[0].action_url, null);
  assert.equal(notifications?.items[1].action_url, '/user/docs/payments.html');
  assert.equal(sanitizeActionUrl('https://accounts.aryuki.com/login'), ACCOUNT_LOGIN_URL);
  assert.equal(sanitizeActionUrl('//evil.example'), null);

  const prefs = parseNotificationPreferencesResponse({
    preferences: {
      email_enabled: true,
      usage_thresholds: [20, 10, 0],
    },
  });
  assert.equal(prefs?.rows.length, 2);
});

test('validateStripeCheckoutUrl only trusts https://checkout.stripe.com/ paths', () => {
  assert.equal(
    validateStripeCheckoutUrl('https://checkout.stripe.com/c/pay/cs_test_12345'),
    'https://checkout.stripe.com/c/pay/cs_test_12345',
  );
  assert.equal(validateStripeCheckoutUrl('http://checkout.stripe.com/c/pay/cs_test_12345'), null);
  assert.equal(validateStripeCheckoutUrl('https://checkout.stripe.com/'), null);
  assert.equal(validateStripeCheckoutUrl('https://checkout.stripe.com.evil.example/c/pay/cs_test'), null);
  assert.equal(validateStripeCheckoutUrl('https://checkout.stripe.com@evil.example/c/pay/cs_test'), null);
  assert.equal(validateStripeCheckoutUrl('https://user:pass@checkout.stripe.com/c/pay/cs_test'), null);
  assert.equal(validateStripeCheckoutUrl('https://checkout.stripe.com:8443/c/pay/cs_test'), null);
  assert.equal(validateStripeCheckoutUrl('https://stripe.com/c/pay/cs_test'), null);
  assert.equal(validateStripeCheckoutUrl('javascript:alert(1)'), null);
  assert.equal(validateStripeCheckoutUrl('/c/pay/cs_test'), null);
});

test('fetchResource uses same-origin credentials and classifies 200, 401, 403, 404, 503, and invalid JSON honestly', async () => {
  let seenCredentials = null;
  const ok = await fetchResource(
    BILLING_ENDPOINTS.session,
    parseSessionResponse,
    async (_url, init) => {
      seenCredentials = init?.credentials ?? null;
      return jsonResponse({ authenticated: true });
    },
  );
  assert.equal(seenCredentials, 'same-origin');
  assert.equal(ok.kind, 'ready');
  assert.equal(ok.data.authenticated, true);

  const unauth = await fetchResource(
    BILLING_ENDPOINTS.usage,
    parseUsageResponse,
    async () => jsonResponse({ code: 'unauthorized', request_id: 'req-401' }, 401),
  );
  assert.equal(unauth.kind, 'unauthenticated');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.requestId, 'req-401');

  const forbidden = await fetchResource(
    BILLING_ENDPOINTS.orders,
    parseOrdersResponse,
    async () => jsonResponse({ code: 'commercial_disabled', request_id: 'req-403' }, 403),
  );
  assert.equal(forbidden.kind, 'forbidden');
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.code, 'commercial_disabled');

  const missing = await fetchResource(
    BILLING_ENDPOINTS.entitlements,
    parseEntitlementsResponse,
    async () => new Response('Not found', { status: 404 }),
  );
  assert.equal(missing.kind, 'not_enabled');
  assert.equal(missing.status, 404);

  const unavailable = await fetchResource(
    BILLING_ENDPOINTS.notifications,
    parseNotificationsResponse,
    async () => jsonResponse({ code: 'service_unavailable' }, 503, { 'retry-after': '30' }),
  );
  assert.equal(unavailable.kind, 'unavailable');
  assert.equal(unavailable.retryAfter, '30');

  const htmlError = await fetchResource(
    BILLING_ENDPOINTS.catalog,
    parseCatalogResponse,
    async () => new Response('<html>oops</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  );
  assert.equal(htmlError.kind, 'error');
  assert.equal(htmlError.code, 'invalid_content_type');
});

test('logoutSession posts to /auth/logout with same-origin credentials and handles 204 and failures', async () => {
  const calls = [];
  const ok = await logoutSession(async (url, init) => {
    calls.push({ url, method: init?.method, credentials: init?.credentials });
    return new Response(null, { status: 204 });
  });
  assert.deepEqual(ok, { kind: 'ok' });
  assert.deepEqual(calls, [{ url: '/auth/logout', method: 'POST', credentials: 'same-origin' }]);

  const rejected = await logoutSession(async () => jsonResponse({ code: 'origin_mismatch' }, 403));
  assert.equal(rejected.kind, 'error');
  assert.equal(rejected.status, 403);
  assert.equal(rejected.code, 'origin_mismatch');
});

test('createCheckoutSession sends matching Idempotency-Key, preserves operation_id on retry, and blocks untrusted URLs', async () => {
  let seq = 0;
  const tracker = new CheckoutOperationTracker(() => `op-test-${++seq}`);

  const op1 = tracker.getOrCreate('pro_monthly', 1);
  assert.equal(op1, 'op-test-1');

  const captured = [];
  const firstAttempt = await createCheckoutSession(
    { price_code: 'pro_monthly', quantity: 1, operation_id: op1 },
    async (url, init) => {
      captured.push({
        url,
        method: init?.method,
        credentials: init?.credentials,
        idempotencyKey: new Headers(init?.headers).get('idempotency-key'),
        body: JSON.parse(String(init?.body ?? '{}')),
      });
      return jsonResponse({ code: 'checkout_disabled' }, 503, { 'retry-after': '15' });
    },
  );
  assert.equal(firstAttempt.kind, 'unavailable');
  assert.equal(firstAttempt.status, 503);
  assert.equal(firstAttempt.retryAfter, '15');
  assert.equal(firstAttempt.operationId, 'op-test-1');

  // Retrying the same (price_code, quantity) reuses the exact original operation_id
  const op1Retry = tracker.getOrCreate('pro_monthly', 1);
  assert.equal(op1Retry, 'op-test-1');

  const conflictAttempt = await createCheckoutSession(
    { price_code: 'pro_monthly', quantity: 1, operation_id: op1Retry },
    async (url, init) => {
      captured.push({
        url,
        method: init?.method,
        credentials: init?.credentials,
        idempotencyKey: new Headers(init?.headers).get('idempotency-key'),
        body: JSON.parse(String(init?.body ?? '{}')),
      });
      return jsonResponse({ code: 'idempotency_conflict', request_id: 'req-409' }, 409);
    },
  );
  assert.equal(conflictAttempt.kind, 'conflict');
  assert.equal(conflictAttempt.status, 409);
  assert.equal(conflictAttempt.code, 'idempotency_conflict');
  assert.equal(conflictAttempt.operationId, 'op-test-1');

  const forbiddenAttempt = await createCheckoutSession(
    { price_code: 'pro_monthly', quantity: 1, operation_id: op1Retry },
    async () => jsonResponse({ code: 'commercial_disabled' }, 403),
  );
  assert.equal(forbiddenAttempt.kind, 'forbidden');
  assert.equal(forbiddenAttempt.status, 403);
  assert.equal(forbiddenAttempt.code, 'commercial_disabled');

  // Untrusted redirect URL must be blocked
  const untrusted = await createCheckoutSession(
    { price_code: 'pro_monthly', quantity: 1, operation_id: op1Retry },
    async () => jsonResponse({ order_id: 'ord_bad', url: 'https://checkout.stripe.com.evil.example/c/pay/1' }, 200),
  );
  assert.equal(untrusted.kind, 'untrusted_redirect');
  assert.equal(untrusted.orderId, 'ord_bad');

  // Valid Stripe Checkout URL succeeds
  const valid = await createCheckoutSession(
    { price_code: 'pro_monthly', quantity: 1, operation_id: op1Retry },
    async () =>
      jsonResponse(
        { order_id: 'ord_ok', url: 'https://checkout.stripe.com/c/pay/cs_test_valid123' },
        200,
      ),
  );
  assert.equal(valid.kind, 'ready');
  assert.equal(valid.data.order_id, 'ord_ok');
  assert.equal(valid.data.url, 'https://checkout.stripe.com/c/pay/cs_test_valid123');

  // Confirm same-origin, POST, and matching Idempotency-Key === operation_id on both initial and retry calls
  assert.equal(captured.length, 2);
  for (const call of captured) {
    assert.equal(call.url, '/v1/checkout/session');
    assert.equal(call.method, 'POST');
    assert.equal(call.credentials, 'same-origin');
    assert.equal(call.idempotencyKey, 'op-test-1');
    assert.deepEqual(call.body, {
      price_code: 'pro_monthly',
      quantity: 1,
      operation_id: 'op-test-1',
    });
  }

  // Changing quantity allocates a distinct operation_id
  const op2 = tracker.getOrCreate('pro_monthly', 2);
  assert.equal(op2, 'op-test-2');
});

test('compiled public/app assets are deterministic, CSP-safe, and coexist with docs', () => {
  const publicDir = resolve('public');
  const appHtmlPath = resolve(publicDir, 'app/index.html');
  assert.equal(existsSync(appHtmlPath), true, 'public/app/index.html must be built');
  assert.equal(existsSync(resolve(publicDir, 'app/theme-init.js')), true);
  assert.equal(existsSync(resolve(publicDir, 'app/favicon.svg')), true);
  for (const section of ['dev','user']) {
    for (const language of ['en','ja']) {
      assert.equal(existsSync(resolve(publicDir,section,'docs',language,'index.html')),true);
      assert.equal(existsSync(resolve(publicDir,section,'docs',language,'search.json')),true);
    }
  }

  const html = readFileSync(appHtmlPath, 'utf8');
  // No inline script body or inline style tags so strict script-src 'self'; style-src 'self' holds
  assert.doesNotMatch(html, /<style[\s>]/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);

  const assetRefs = [...html.matchAll(/(?:src|href)="(\/app\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(assetRefs.length >= 4, 'expected favicon, theme-init, js, and css references under /app/');
  for (const ref of assetRefs) {
    const filePath = resolve(publicDir, ref.slice(1));
    assert.equal(existsSync(filePath), true, `missing compiled asset ${ref}`);
  }

  assert.match(html, /href="\/user\/docs"/);
  assert.match(html, /href="\/dev\/docs"/);
  assert.match(html, /https:\/\/accounts\.aryuki\.com\/login/);
});

test('AI credits are US dollars: amounts convert to millionth units and back without rounding errors', async () => {
  const { credits, creditsToUnits, unitsToInput, UNITS_PER_CREDIT } = await import('../web/src/lib/credits.ts');
  assert.equal(UNITS_PER_CREDIT, 1_000_000);
  assert.equal(creditsToUnits('15.36'), 15_360_000);
  assert.equal(creditsToUnits(2.5), 2_500_000);
  assert.equal(creditsToUnits('0.000001'), 1);
  for (const bad of ['', '0', '-1', '1.0000001', 'abc', '1e3', null]) assert.equal(creditsToUnits(bad), null, String(bad));
  assert.equal(unitsToInput(2_500_000), '2.5');
  assert.equal(credits(15_360_000), (15.36).toLocaleString(undefined, { maximumFractionDigits: 2 }));
  assert.equal(credits(1), '< 0.01', 'a tiny balance is not shown as nothing');
  assert.equal(credits(0), '0');
});
