import { accountPrincipal, apiError, noStore, validWriteOrigin } from '../account-session.mjs';
import { stripeClient } from './adapter.mjs';

const validConfiguration = /^bpc_[A-Za-z0-9]+$/;
const validCustomer = /^cus_[A-Za-z0-9]+$/;

async function portalCustomer(env, userUuid) {
  const row = await env.DB.prepare(`SELECT stripe_customer_id FROM billing_accounts
    WHERE stripe_account = ? AND stripe_mode = ? AND user_uuid = ? AND state = 'confirmed'`)
    .bind(env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, userUuid).first();
  return validCustomer.test(row?.stripe_customer_id ?? '') ? row.stripe_customer_id : null;
}

export async function portalAvailable(env, userUuid) {
  return env.STRIPE_PORTAL_ENABLED === 'true' && validConfiguration.test(env.STRIPE_PORTAL_CONFIGURATION_ID ?? '')
    && Boolean(stripeClient(env) && await portalCustomer(env, userUuid));
}

export async function createPortal(env, stripe, userUuid, origin) {
  const configuration = env.STRIPE_PORTAL_CONFIGURATION_ID;
  if (!stripe || env.STRIPE_PORTAL_ENABLED !== 'true' || !validConfiguration.test(configuration ?? '')) {
    return apiError('portal_unavailable', 503);
  }
  try {
    const customer = await portalCustomer(env, userUuid);
    if (!customer) return apiError('billing_customer_not_found', 404);

    const returnUrl = new URL('/user?view=transactions', origin).href;
    const item = await stripe.createPortalSession(customer, configuration, returnUrl);
    const hosted = new URL(item.url);
    if (item.object !== 'billing_portal.session' || item.customer !== customer || item.configuration !== configuration
        || item.return_url !== returnUrl || item.livemode !== (env.STRIPE_WEBHOOK_MODE === 'live')
        || hosted.origin !== 'https://billing.stripe.com' || hosted.username || hosted.password
        || !/^\/p\/session(?:\/|$)/.test(hosted.pathname)) return apiError('portal_unavailable', 503);
    return Response.json({ url: hosted.href }, { headers: noStore });
  } catch {
    return apiError('portal_unavailable', 503);
  }
}

export async function portalRoute(request, env, ingress) {
  if (request.method !== 'POST') return apiError('method_not_allowed', 405);
  if (!validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
  const principal = await accountPrincipal(request, env, ingress);
  if (principal instanceof Response) return principal;
  return createPortal(env, stripeClient(env), principal.userUuid, ingress.publicOrigin);
}
