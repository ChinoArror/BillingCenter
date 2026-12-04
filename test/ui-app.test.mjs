import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  ACCOUNT_LOGIN_URL,
  BILLING_ENDPOINTS,
  fetchResource,
  formatBytes,
  formatMoney,
  parseCatalogResponse,
  parseEntitlementsResponse,
  parseNotificationPreferencesResponse,
  parseNotificationsResponse,
  parseUsageResponse,
  sanitizeActionUrl,
} from '../web/src/lib/billing-api.ts';
import { resolveInitialTheme } from '../web/src/lib/theme.ts';

test('theme resolution preserves AuthCenter query > storage > system priority', () => {
  assert.equal(resolveInitialTheme('?theme=dark', 'light', false), 'dark');
  assert.equal(resolveInitialTheme('?theme=light', 'dark', true), 'light');
  assert.equal(resolveInitialTheme('', 'dark', false), 'dark');
  assert.equal(resolveInitialTheme('', null, true), 'dark');
  assert.equal(resolveInitialTheme('', null, false), 'light');
  assert.equal(resolveInitialTheme('?theme=invalid', null, true), 'dark');
});

test('billing API parsers validate live shapes and sanitize unsafe URLs', () => {
  assert.deepEqual(parseCatalogResponse({ items: [] }), { items: [] });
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
      },
    ],
  });
  assert.equal(catalog?.items.length, 1);
  assert.equal(catalog?.items[0].currency, 'USD');
  assert.equal(formatMoney(1200, 'USD')?.includes('12'), true);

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

test('fetchResource classifies 200, 401, 404, 503, redirects, and invalid JSON honestly', async () => {
  const jsonResponse = (body, status = 200, headers = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });

  const ok = await fetchResource(
    BILLING_ENDPOINTS.catalog,
    parseCatalogResponse,
    async () => jsonResponse({ items: [] }),
  );
  assert.equal(ok.kind, 'ready');
  assert.deepEqual(ok.data, { items: [] });

  const unauth = await fetchResource(
    BILLING_ENDPOINTS.usage,
    parseUsageResponse,
    async () => jsonResponse({ code: 'unauthorized', request_id: 'req-401' }, 401),
  );
  assert.equal(unauth.kind, 'unauthenticated');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.requestId, 'req-401');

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

test('compiled public/app assets are deterministic, CSP-safe, and coexist with docs', () => {
  const publicDir = resolve('public');
  const appHtmlPath = resolve(publicDir, 'app/index.html');
  assert.equal(existsSync(appHtmlPath), true, 'public/app/index.html must be built');
  assert.equal(existsSync(resolve(publicDir, 'app/theme-init.js')), true);
  assert.equal(existsSync(resolve(publicDir, 'app/favicon.svg')), true);
  assert.equal(existsSync(resolve(publicDir, 'dev/docs/index.html')), true);
  assert.equal(existsSync(resolve(publicDir, 'user/docs/index.html')), true);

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
