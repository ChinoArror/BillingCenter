import { drainEmailOutbox } from './email-outbox.mjs';
import { resumeAiAllowances } from './ai-allowance.mjs';
import { receiveStripeWebhook } from './stripe/webhook.mjs';
import { drainReceipts } from './receipts.mjs';
import { retryRevocations } from './gift-revoke.mjs';
import { processTriggerEvents } from './gift-rules.mjs';
import { retryBundleDeliveries } from './gift-products.mjs';
import { retryTopupDeliveries } from './credit-topup.mjs';
import { processStorageOverages } from './storage-overage.mjs';
import { rejectIngress, resolveIngress } from './ingress.mjs';
import { readCatalog } from './catalog.mjs';
import { accountOrigin, accountPrincipal, accountRoute, billingAdminScopes, noStore, workspacePath } from './account-session.mjs';
import { accountData } from './account-data.mjs';
import { commerceRoute,reconcileCheckoutOrders } from './stripe/checkout.mjs';
import { listRefunds } from './stripe/refunds.mjs';
import { listDisputes } from './stripe/disputes.mjs';
import { adminRefundCommand,drainRefundCommands } from './stripe/refund-commands.mjs';
import { stripeClient } from './stripe/adapter.mjs';
import { checkoutCurrency } from './stripe/currency.mjs';
import { portalRoute } from './stripe/portal.mjs';
import { drainStripeInbox } from './stripe/reconcile.mjs';
import { aiRoute } from './ai/gateway.mjs';
import { scanQuotaOutboxes } from './quota/project.mjs';
import { catalogAdmin, catalogPage, readCatalogMedia } from './catalog-presentation.mjs';
import { accountEventService, signupBindingHost } from './account-events.mjs';
import { privateStorage, storageBindingHost } from './private-storage.mjs';
import { storageControl, storageControlHost, storageOperationsAdmin, storagePolicyAdmin } from './storage-control.mjs';
import { registryBindingHost, storageRegistry } from './storage-registry.mjs';
import { adminDirectory, adminOverview, manageBillingAccess } from './admin.mjs';
import { meterRoute, operationsAdmin, personalOperations, resetRoute } from './operations.mjs';
import { appBillingRoute } from './app-billing.mjs';
import { billingMcpRoute, syncBillingManifest } from './billing-mcp.mjs';
import { retryPendingGifts } from './gifts.mjs';
import { productLifecycleAdmin, resumeProvisioning, runRetirementJobs } from './product-lifecycle.mjs';
import { impactAdmin } from './impact.mjs';
import { resumePlanSync, subscriptionAdmin, userSubscriptionsRoute } from './subscriptions.mjs';
import { applyScheduledPlanChanges, planChangeRoute } from './plan-changes.mjs';
import { aiAdmin } from './ai/admin.mjs';
import { ownerAllowanceAdmin } from './owner-allowance.mjs';
import { supportContactRoute } from './support-contact.mjs';
import { giftCodeRoute, retryCodeDeliveries } from './gift-codes.mjs';
export { ProviderRate } from './ai/provider-rate.mjs';
export { UserQuota } from './quota/user-quota.mjs';
const publicDocs = /^(\/(?:dev|user)\/docs)(?:\/(en|ja|zh))?(?:\/([a-z-]+\.html|search\.json))?$/;
const appAsset = /^\/app\/(?:assets\/[\w.-]+\.(?:js|css)|theme-init\.js|favicon\.svg)$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.protocol === 'https:' && url.host === signupBindingHost) return accountEventService(request, env, ctx);
    if (url.protocol === 'https:' && url.host === storageBindingHost && env.ENVIRONMENT !== 'production') return privateStorage(request, env);
    if (url.protocol === 'https:' && url.host === storageControlHost) return await storageControl(url.pathname,request,env) ?? rejectIngress();
    // Auth Center reads the public support contact through its Billing binding (same handler as the public route).
    if (url.protocol === 'https:' && url.host === registryBindingHost && url.pathname === '/v1/public/support-contact') return supportContactRoute(url.pathname, request, env, null);
    if (url.protocol === 'https:' && url.host === registryBindingHost) return storageRegistry(request,env);
    const ingress = await resolveIngress(request, env);
    if (!ingress) return rejectIngress();
    if (url.pathname==='/v1/admin/overview' && request.method==='GET') return adminOverview(request,env,ingress);
    if (url.pathname==='/v1/admin/access') return manageBillingAccess(request,env,ingress);
    if (url.pathname==='/v1/admin/directory') return adminDirectory(request,env,ingress);
    if (url.pathname==='/v1/admin/refunds') return listRefunds(request,env,ingress);
    if (url.pathname==='/v1/admin/refund-requests') return adminRefundCommand(request,env,ingress);
    if (url.pathname==='/v1/admin/disputes') return listDisputes(request,env,ingress);
    if (url.pathname.startsWith('/v1/admin/storage/') || url.pathname === '/v1/storage/reconcile') {
      const response = await storageOperationsAdmin(url.pathname,request,env,ingress);
      if (response) return response;
    }
    if (url.pathname === '/mcp' || url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      const response = await billingMcpRoute(url,request,env,ctx);
      if (response) return response;
    }
    if (url.pathname.startsWith('/v1/apps/')) {
      const response = await appBillingRoute(url.pathname,request,env);
      if (response) return response;
    }
    if (url.pathname.startsWith('/v1/meters/')) {
      const response = await meterRoute(url.pathname,request,env);
      if (response) return response;
    }
    if (url.pathname === '/v1/resets/redeem') return await resetRoute(url.pathname,request,env);
    if (url.pathname.startsWith('/v1/admin/subscription')) {
      const response = await subscriptionAdmin(url.pathname,request,env,ingress);
      if (response) return response;
    }
    if (url.pathname.startsWith('/v1/admin/ai/')) {
      const response = await aiAdmin(url.pathname,request,env,ingress);
      if (response) return response;
    }
    if (url.pathname === '/v1/me/subscriptions') return userSubscriptionsRoute(request,env,ingress);
    if (url.pathname.startsWith('/v1/me/subscriptions/')) { const changed = await planChangeRoute(url.pathname, request, env, ingress); if (changed) return changed; }
    if (url.pathname.startsWith('/v1/admin/')) {
      const response = await operationsAdmin(url.pathname,request,env,ingress);
      if (response) return response;
    }
    if (url.pathname.startsWith('/v1/storage/')) {
      const response = await storageControl(url.pathname,request,env);
      if (response) return response;
    }
    if (url.pathname === '/v1/admin/owner-allowance') return ownerAllowanceAdmin(url.pathname, request, env, ingress);
    if (url.pathname.startsWith('/v1/me/gift-codes')) { const response = await giftCodeRoute(url.pathname, request, env, ingress); if (response) return response; }
    if (url.pathname === '/v1/admin/support-contact' || url.pathname === '/v1/public/support-contact') return supportContactRoute(url.pathname, request, env, ingress);
    if (url.pathname.startsWith('/v1/admin/storage/')) {
      const response = await storagePolicyAdmin(url.pathname,request,env,ingress);
      if (response) return response;
    }
    if (url.pathname === '/v1/webhooks/stripe' && request.method === 'POST') {
      if (ingress.kind === 'china') return rejectIngress();
      const received = await receiveStripeWebhook(request, env);
      // Process the stored event now (orders settle within seconds); the scheduled run remains the safety net.
      if (received.status === 200) ctx?.waitUntil?.(afterStripeEvent(env));
      return received;
    }
    if (url.pathname === '/healthz' && request.method === 'GET') {
      return health(env);
    }
    if (url.pathname === '/v1/catalog' && request.method === 'GET') {
      return readCatalog(env);
    }
    const catalogDetail = /^\/v1\/catalog\/products\/([A-Za-z0-9_-]{1,128})$/u.exec(url.pathname);
    if (catalogDetail && request.method === 'GET') return readCatalog(env, catalogDetail[1]);
    if (url.pathname.startsWith('/catalog-media/')) return readCatalogMedia(url.pathname, request, env);
    if (url.pathname.startsWith('/v1/admin/catalog/')) {
      const impact = await impactAdmin(url.pathname, request, env, ingress);
      if (impact) return impact;
      const lifecycle = await productLifecycleAdmin(url.pathname, request, env, ingress);
      if (lifecycle) return lifecycle;
      const admin = await catalogAdmin(url.pathname, request, env, ingress);
      if (admin) return admin;
    }
    if (url.pathname.startsWith('/auth/')) return accountRoute(url.pathname, request, env, ingress);
    if (url.pathname==='/user' || url.pathname==='/user/') return accountRoute('/user',request,env,ingress);
    if (url.pathname.startsWith('/v1/me/')) {
      const personal = await personalOperations(url.pathname, request, env, ingress);
      if (personal) return personal;
      const account = await accountData(url.pathname, request, env, ingress);
      if (account) return account;
    }
    if (url.pathname === '/v1/billing/portal') return portalRoute(request, env, ingress);
    const commerce = await commerceRoute(url.pathname, request, env, ingress);
    if (commerce) return commerce;
    const ai = await aiRoute(url.pathname, request, env, ingress);
    if (ai) return ai;
    const readOnly = request.method === 'GET' || request.method === 'HEAD';
    const path = url.pathname.replace(/\/$/, '');
    const workspace = workspacePath(path);
    let workspaceStatus=200;
    if (workspace && readOnly) {
      const principal=await accountPrincipal(request,env,ingress);
      if (principal instanceof Response) {
        if (principal.status===401) {
          const target=new URLSearchParams({return_to:path+url.search});
          return new Response(null,{status:302,headers:{...noStore,location:'/auth/login?'+target}});
        }
        workspaceStatus=principal.status;
      } else if (workspace.kind==='admin') {
        try {
          if (!(await billingAdminScopes(env,principal.userUuid)).length) workspaceStatus=403;
        } catch { workspaceStatus=503; }
      } else if (workspace.subject!==principal.userUuid || principal.userUuid==='admin') {
        workspaceStatus=403;
      }
    }
    const appPage = path === '' || path === '/store' || path === '/app' || path === '/app/index.html' || catalogPage.test(path)
      || ['/admin/catalog', '/admin/storage'].includes(path) || Boolean(workspace);
    const appRequest = appPage || appAsset.test(path);
    const docs = publicDocs.exec(path);
    const docsRequest = Boolean(docs) || path === '/docs.css' || path === '/docs-search.js';
    if ((!appRequest && !docsRequest) || !readOnly) {
      return new Response('Not found', {status:404});
    }
    if (docs && (!docs[2] || docs[2] === 'zh' || docs[3] === 'index.html')) {
      const [, base, language, file] = docs;
      const target = base + '/' + (language === 'ja' ? 'ja' : 'en') + (file && file !== 'index.html' ? '/' + file : '');
      return new Response(null, {status:308,headers:{Location:target}});
    }
    url.pathname = appPage ? '/app/index.html' : docs && !docs[3] ? path + '/index.html' : path;
    const response = await env.ASSETS.fetch(new Request(url, {method:request.method}));
    const headers = new Headers(response.headers);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('referrer-policy', 'no-referrer');
    if (workspace) {
      headers.set('cache-control','private, no-store');
      headers.set('x-robots-tag','noindex, nofollow');
    }
    // The account menu reads the signed-in account list and avatars from Auth Center (multi-account switching).
    // Same origin the session reports for this ingress (international or China), so the menu works on both.
    const sessionOrigin = accountOrigin(env, ingress);
    const accountsOrigin = sessionOrigin && /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/.test(sessionOrigin) ? ' ' + sessionOrigin : '';
    headers.set('content-security-policy', appRequest
      ? `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'${accountsOrigin}; connect-src 'self'${accountsOrigin}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
      : "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: workspaceStatus!==200 ? workspaceStatus : response.status, headers
    });
  },
  async scheduled(_event, env) {
    const stripe=stripeClient(env);
    await drainStripeInbox(env,stripe);
    await drainReceipts(env,stripe);
    await reconcileCheckoutOrders(env,stripe);
    await drainRefundCommands(env,stripe);
    if (env.RELEASE_MODE !== 'bootstrap') {
      const now = Math.floor(Date.now() / 1000);
      await env.DB.batch([
        env.DB.prepare('DELETE FROM billing_login_intents WHERE expires_at <= ?').bind(now),
        env.DB.prepare('DELETE FROM billing_web_sessions WHERE expires_at <= ?').bind(now),
      ]);
      await scanQuotaOutboxes(env);
      await retryPendingGifts(env);
      await retryRevocations(env);
      await retryCodeDeliveries(env);
      await processTriggerEvents(env);
      await retryBundleDeliveries(env);
      await retryTopupDeliveries(env);
      await processStorageOverages(env);
      await runRetirementJobs(env);
      await resumeProvisioning(env);
      await resumePlanSync(env);
      await applyScheduledPlanChanges(env);
      await resumeAiAllowances(env);
      await syncBillingManifest(env);
      await drainEmailOutbox(env);
    }
  },
};
async function afterStripeEvent(env) {
  try {
    const stripe = stripeClient(env);
    await drainStripeInbox(env, stripe);
    await drainReceipts(env, stripe);
    await processTriggerEvents(env);
  } catch { /* The scheduled run retries. */ }
}
async function health(env) {
  const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
  try {
    const [schema, , auth] = await Promise.all([
      env.DB.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'app_entitlements'").first(),
      env.BILLING_ASSETS.head('health/binding-proof'),
      env.AUTH_SERVICE?.fetch('https://accounts.aryuki.com/healthz')
    ]);
    const authReady = auth ? auth.ok : null;
    const ready = Boolean(schema) && authReady !== false;
    return Response.json({ ready, service: 'aryuki-billing-worker', mode: env.RELEASE_MODE ?? 'local', authReady,
      checkout:{ enabled:env.STRIPE_CHECKOUT_ENABLED === 'true', currency:checkoutCurrency.toUpperCase(),
        configured:Boolean(stripeClient(env) && env.STRIPE_WEBHOOK_SECRET) } }, { status: ready ? 200 : 503, headers });
  } catch {
    return Response.json({ ready: false, service: 'aryuki-billing-worker' }, { status: 503, headers });
  }
}
