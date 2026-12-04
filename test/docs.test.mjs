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
test('Billing serves the public app shell and its own assets without accepting writes', async () => {
  const env = { ASSETS: { fetch: async request => new Response(new URL(request.url).pathname) } };
  for (const method of ['GET','HEAD']) {
    const response = await worker.fetch(new Request('https://example.invalid/?ref=public', {method}), env);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(await response.text(), method === 'HEAD' ? '' : '/app/index.html');
  }
  for (const path of ['/app/assets/app-r7.js', '/app/theme-init.js', '/app/favicon.svg']) {
    assert.equal((await worker.fetch(new Request('https://example.invalid' + path), env)).status, 200);
  }
  assert.equal((await worker.fetch(new Request('https://example.invalid/app/config.json'), env)).status,404);
  assert.equal((await worker.fetch(new Request('https://example.invalid/',{method:'POST'}),{})).status,404);
});
