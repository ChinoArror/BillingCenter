import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpTransport } from '@aryuki-dev/shared-types';
import { AuthClient } from '@aryuki-dev/auth-sdk';
import { BillingClient } from '@aryuki-dev/billing-sdk';

const tooling = createRequire(process.argv[2] ? resolve(process.argv[2]) : new URL('../package.json', import.meta.url));
const { build } = tooling('esbuild');
const { Miniflare, convertV4MiniflareOptions } = tooling('miniflare');
const compile = async (entry) => (await build({
  entryPoints:[fileURLToPath(new URL(entry, import.meta.url))],
  bundle:true,
  platform:'browser',
  format:'esm',
  write:false,
})).outputFiles[0].text;

const [client, target] = await Promise.all([
  compile('./worker-binding-client.mjs'), compile('./worker-binding-target.mjs')
]);
const fixtureWorker = (name, script) => ({name, script, modules:true, compatibilityDate:'2025-09-01'});
const options = {
  host:'127.0.0.1',
  port:0,
  workers:[
    {...fixtureWorker('consumer', client), serviceBindings:{AUTH:'auth-fixture', BILLING:'billing-fixture'}},
    fixtureWorker('auth-fixture', target),
    fixtureWorker('billing-fixture', target),
  ]
};
const mf = new Miniflare(convertV4MiniflareOptions?.(options) ?? options);
try {
  const response = await mf.dispatchFetch('http://fixture.invalid/');
  assert.equal(response.status, 200);
  const {usage, text} = await response.json();
  assert.equal(usage.session.remaining_percent, 76);
  assert.equal(usage.session.absolute_units, undefined);
  assert.equal(text, 'Hello — there');
  const http = new HttpTransport((await mf.ready).origin);
  const auth = new AuthClient(http, 'demo');
  const {access_token} = await auth.exchange({
    code: 'fixture-code', verifier: 'fixture-verifier', redirectUri: 'https://app.example.invalid/callback'
  }, {serviceToken:'fixture-service'});
  const externalUsage = await new BillingClient(http).usage({accessToken:access_token});
  assert.equal(externalUsage.session.remaining_percent, 76);
  console.log('Local workerd Service Binding and loopback HTTP validated using synthetic Auth and Billing Workers.');
} finally {
  await mf.dispose();
}
