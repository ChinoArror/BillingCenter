import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.mjs';

test('public documentation endpoints and the privacy boundary', async () => {
  const mock = {
    ASSETS: {
      fetch: async request => {
        const path = new URL(request.url).pathname;
        return /^\/(?:dev|user)\/docs\/(?:index\.html|(?:installation|api|usage|payments)\.html)$/.test(path)
          ? new Response('public document', {headers:{'content-type':'text/html'}}) : new Response('Missing', {status:404});
      }
    }
  };
  for (const prefix of ['dev','user']) {
    const response = await worker.fetch(new Request('https://example.invalid/' + prefix + '/docs'), mock);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
  }
  assert.equal((await worker.fetch(new Request('https://example.invalid/internal/docs'), mock)).status, 404);
  assert.equal((await worker.fetch(new Request('https://example.invalid/v1/checkout/session', {method:'POST'}), mock)).status, 404);
});
test('the public Billing root leads to customer documentation without accepting writes', async () => {
  for (const method of ['GET','HEAD']) {
    const response = await worker.fetch(new Request('https://example.invalid/?ref=public', {method}), {});
    assert.equal(response.status,302);
    assert.equal(response.headers.get('location'),'/user/docs');
  }
  assert.equal((await worker.fetch(new Request('https://example.invalid/',{method:'POST'}),{})).status,404);
});
