import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthClient, accountHint, checkActiveAccount, accountChooserUrl } from '@aryuki-dev/auth-sdk';
import { BillingClient } from '@aryuki-dev/billing-sdk';
import { AiClient } from '@aryuki-dev/ai-sdk';
import { HttpTransport, ServiceBindingTransport, ApiError } from '@aryuki-dev/shared-types';
import { createFixture } from '../examples/fixture.mjs';

for (const name of ['http', 'service-binding']) {
  test(name + ' supports Auth, Billing and AI using a shared wire contract', async () => {
    const fixture = createFixture();
    const transport = name === 'http'
      ? new HttpTransport('https://fixture.invalid', fixture.fetch)
      : new ServiceBindingTransport({fetch: fixture.fetch}, 'https://fixture.invalid');
    const auth = new AuthClient(transport, 'demo');
    const options = {serviceToken: 'fixture-service'};
    const authorize = auth.authorizeUrl('https://auth.example.invalid', {
      redirectUri: 'https://app.example.invalid/callback', state: 'fixture', challenge: 'fixture-challenge'
    });
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    const login = await auth.exchange({ code: 'fixture-code', verifier: 'fixture-verifier', redirectUri: 'https://app.example.invalid/callback' }, options);
    assert.equal(login.access_token, 'fixture-user');
    assert.equal((await auth.refresh('fixture-refresh', 'refresh-1', options)).access_token, 'fixture-user');
    const bff = { ...options, accessToken: login.access_token };
    const billing = new BillingClient(transport);
    const usage = await billing.usage(bff);
    assert.deepEqual(usage.session, {remaining_percent: 76, resets_at: null});
    assert.equal(usage.extra_credits.available, 2500);
    assert.equal('raw_tokens' in usage, false);
    assert.equal((await billing.entitlements(bff)).items[0].app_id, 'demo');
    assert.equal((await billing.listModels(bff, 'stream')).items[0].model_code, 'fixture-model');
    const ai = new AiClient(transport);
    assert.equal((await ai.generate({model_code: 'fixture-model', input: 'demo', operation_id: 'gen-1'}, bff)).text, 'Hello — there');
    const events = [];
    for await (const frame of ai.stream({model_code: 'fixture-model', input: 'demo', operation_id: 'gen-2'}, bff)) events.push(frame);
    assert.deepEqual(events.map(frame => frame.type), ['start', 'delta', 'end']);
    assert.equal(events[1].text, 'Hello — there');
    await assert.rejects(billing.usage({accessToken: 'wrong'}), e => e instanceof ApiError && e.status === 401 && e.requestId === 'fixture-401');
    await auth.revoke({scope: 'app'}, bff);
    const legacy = await auth.exchangeTestAccess({name: 'fixture-test', secret: 'fixture-only', targetSubapp: 'demo'});
    assert.equal(legacy.one_time_token_expires_in, 60);
    assert.equal(legacy.test_session_ttl_minutes, 30);
    assert.equal((await auth.verifyLegacy('fixture-test-session')).user.identity_type, 'test');
    assert.equal(fixture.requests.filter(x => x.path === '/v1/ai/stream').length, 1);
  });
}

test('pre-aborted calls do not dispatch, and redirects do not forward credentials', async () => {
  let calls = 0;
  const transport = new HttpTransport('https://fixture.invalid', async () => {
    calls += 1;
    return new Response(null, {status: 302, headers: {Location: 'https://other.invalid/'}});
  });
  const billing = new BillingClient(transport);
  await assert.rejects(billing.usage({signal: AbortSignal.abort()}), {name: 'AbortError'});
  assert.equal(calls, 0);
  await assert.rejects(billing.usage({accessToken: 'fixture-user'}), e => e instanceof ApiError && e.status === 302);
  assert.equal(calls, 1);
});

test('breaking the iteration cancels the upstream body without reissuing the request', async () => {
  const fixture = createFixture();
  const ai = new AiClient(new ServiceBindingTransport({fetch: fixture.fetch}, 'https://fixture.invalid'));
  for await (const frame of ai.stream({input:'demo', operation_id:'gen-cancel'}, {accessToken:'fixture-user'})) {
    assert.equal(frame.type, 'start');
    break;
  }
  assert.equal(fixture.cancelled(), 1);
  assert.equal(fixture.requests.length, 1);
});

test('multi-account helpers: prompt, pairwise hint and active-account check', async () => {
  const auth = new AuthClient(new HttpTransport('https://fixture.invalid', fetch), 'notes');
  const url = auth.authorizeUrl('https://auth.example.invalid', { redirectUri: 'https://app.example.invalid/cb', state: 's', challenge: 'c', prompt: 'select_account' });
  assert.equal(url.searchParams.get('prompt'), 'select_account');
  assert.throws(() => auth.authorizeUrl('https://auth.example.invalid', { redirectUri: 'https://app.example.invalid/cb', state: 's', challenge: 'c', prompt: 'consent' }));
  const hint = await accountHint('notes', 'user-b');
  assert.match(hint, /^[A-Za-z0-9_-]{22}$/);
  const { createHash } = await import('node:crypto');
  assert.equal(hint, createHash('sha256').update('notes:user-b').digest('base64url').slice(0, 22), 'matches the Auth Center algorithm');
  const reply = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  const base = { origin: 'https://auth.example.invalid', clientId: 'notes', sub: 'user-b' };
  assert.equal(await checkActiveAccount({ ...base, fetch: reply({ signed_in: true, account_hint: hint }) }), 'match');
  assert.equal(await checkActiveAccount({ ...base, fetch: reply({ signed_in: true, account_hint: 'other' }) }), 'mismatch');
  assert.equal(await checkActiveAccount({ ...base, fetch: reply({ signed_in: false, account_hint: null }) }), 'signed_out');
  assert.equal(await checkActiveAccount({ ...base, fetch: reply({}, 500) }), 'unavailable');
  const chooser = accountChooserUrl('https://auth.example.invalid', new URL('/v2/auth/authorize?client_id=notes&prompt=login', 'https://auth.example.invalid'));
  assert.equal(chooser.searchParams.get('continue'), '/v2/auth/authorize?client_id=notes');
});
