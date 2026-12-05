import { AuthClient } from '@aryuki-dev/auth-sdk';
import { BillingClient } from '@aryuki-dev/billing-sdk';
import { AiClient } from '@aryuki-dev/ai-sdk';
import { ServiceBindingTransport } from '@aryuki-dev/shared-types';

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/v2/auth/token') return env.AUTH.fetch(request);
    if (path === '/v1/me/usage') return env.BILLING.fetch(request);
    const auth = new AuthClient(new ServiceBindingTransport(env.AUTH), 'demo');
    const billing = new BillingClient(new ServiceBindingTransport(env.BILLING));
    const ai = new AiClient(new ServiceBindingTransport(env.BILLING));
    const {access_token} = await auth.exchange({
      code: 'fixture-code', verifier: 'fixture-verifier', redirectUri: 'https://app.example.invalid/callback'
    }, {serviceToken:'fixture-service'});
    const options = {accessToken:access_token, serviceToken:'fixture-service'};
    const usage = await billing.usage(options);
    let text = '';
    for await (const event of ai.stream({input:'hello', model_code:'fixture-model', operation_id:'fixture-binding'}, options)) {
      if (event.type === 'delta') text += event.text;
    }
    return Response.json({usage, text});
  }
};
