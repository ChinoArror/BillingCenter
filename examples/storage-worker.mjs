import { AuthClient } from '@aryuki-dev/auth-sdk';
import { BillingClient } from '@aryuki-dev/billing-sdk';
import { ServiceBindingTransport } from '@aryuki-dev/shared-types';
import { createStorageHandler, reconcilePrivateStorage, R2BindingAdapter } from '@aryuki-dev/storage-sdk';

// Standalone SubApp Worker example. Replace this bearer ingress with the App's own
// BFF session/ACL before shipping a browser-facing file manager.
export default {
  async fetch(request, env) {
    const auth = new AuthClient(new ServiceBindingTransport(env.AUTH_SERVICE,env.AUTH_ORIGIN),env.APP_ID);
    const billing = new BillingClient(new ServiceBindingTransport(env.BILLING_SERVICE,'https://billing-storage-control.internal'));
    const handler = createStorageHandler({
      appId:env.APP_ID, db:env.APP_DB, adapter:new R2BindingAdapter(env.APP_BUCKET,'app-private'), billing,
      async authenticate(req) {
        const accessToken = /^Bearer ([A-Za-z0-9._~-]{1,4096})$/.exec(req.headers.get('authorization') ?? '')?.[1];
        if (!accessToken) return null;
        const credentials = { accessToken,serviceToken:env.APP_SERVICE_TOKEN };
        const identity = await auth.verifyUserToken(credentials,'storage:meter');
        return identity.active === true && identity.client_id === env.APP_ID && typeof identity.sub === 'string'
          ? {subject:identity.sub,credentials} : null;
      },
    });
    return await handler(request) ?? new Response('Not found',{status:404});
  },
  scheduled(_event,env) {
    return reconcilePrivateStorage(env.APP_DB,new R2BindingAdapter(env.APP_BUCKET,'app-private'));
  },
};
