import assert from 'node:assert/strict';
import { AuthClient } from '@aryuki-dev/auth-sdk';
import { BillingClient } from '@aryuki-dev/billing-sdk';
import { AiClient } from '@aryuki-dev/ai-sdk';
import { HttpTransport, ServiceBindingTransport } from '@aryuki-dev/shared-types';
import { createFixture } from './fixture.mjs';

for (const mode of ['HTTP', 'Service Binding']) {
  const fixture = createFixture();
  const transport = mode === 'HTTP'
    ? new HttpTransport('https://fixture.invalid', fixture.fetch)
    : new ServiceBindingTransport({fetch:fixture.fetch});
  const auth = new AuthClient(transport, 'demo');
  const sdk = new BillingClient(transport);
  const ai = new AiClient(transport);
  const {access_token} = await auth.exchange({
    code:'fixture-code', verifier:'fixture-verifier', redirectUri:'https://app.example.invalid/callback'
  }, {serviceToken:'fixture-service'});
  const options = {accessToken:access_token, serviceToken:'fixture-service'};
  const usage = await sdk.usage(options);
  const {items} = await sdk.listModels(options, 'stream');
  assert.equal((await sdk.storageReserve({operation_id:'reserve-example', resource:'files', bytes:16}, options)).state, 'reserved');
  const selected = items[0].model_code;
  let output = '';
  for await (const event of ai.stream({input:'hello', model_code:selected, operation_id:'example-stream'}, options)) {
    if (event.type === 'delta') output += event.text;
  }
  assert.equal(output, '你好');
  console.log(mode + ' fixture validated, 5h ' + usage.session.remaining_percent + '%, stream ' + output);
}
