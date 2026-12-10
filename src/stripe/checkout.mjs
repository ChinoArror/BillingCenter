import { accountPrincipal, apiError, noStore, validWriteOrigin } from '../account-session.mjs';
import { readJsonBody } from '../json-body.mjs';
import { stripeClient } from './adapter.mjs';
import { checkoutCurrency } from './currency.mjs';
import { accountEmail, drainReceipts, orderReceiptStatement } from '../receipts.mjs';
import { triggerEventStatement } from '../gift-rules.mjs';
import { deliverBundle } from '../gift-products.mjs';
import { deliverTopup, TOPUP_MAX, TOPUP_MIN, TOPUP_PRODUCT } from '../credit-topup.mjs';

const validCode = /^[A-Za-z0-9_-]{1,128}$/;
const validOperation = /^[A-Za-z0-9_-]{12,128}$/;
const eligible = `p.kind = 'lifetime_access' AND p.state = 'live' AND p.sale_enabled = 1 AND a.status = 'active' AND a.access_model = 'lifetime'
  AND r.active = 1 AND r.billing_interval IS NULL AND r.unit_amount > 0 AND r.currency = '${checkoutCurrency}'
  AND p.generation = r.product_generation
  AND p.stripe_account = r.stripe_account AND p.stripe_mode = r.stripe_mode`;
// Subscription offers: an active plan of a subscription-model App with an enabled monthly or annual price.
export const eligibleSubscription = `p.kind = 'subscription_plan' AND p.state = 'live' AND p.sale_enabled = 1 AND a.status = 'active'
  AND (a.access_model = 'subscription' OR EXISTS (SELECT 1 FROM subscription_plans g WHERE g.product_id = p.product_id AND g.plan_group IN ('ai','storage')))
  AND r.active = 1 AND r.billing_interval IN ('month','year') AND r.unit_amount > 0
  AND r.currency = '${checkoutCurrency}' AND p.generation = r.product_generation
  AND p.stripe_account = r.stripe_account AND p.stripe_mode = r.stripe_mode
  AND EXISTS (SELECT 1 FROM subscription_plans s WHERE s.product_id = p.product_id AND s.state = 'active')`;
// Custom products (a saved gift for sale, no App): live, on sale, an active one-time price and an active saved gift.
const eligibleBundle = `p.kind = 'gift_bundle' AND p.state = 'live' AND p.sale_enabled = 1 AND r.active = 1 AND r.billing_interval IS NULL
  AND r.unit_amount > 0 AND r.currency = '${checkoutCurrency}' AND p.generation = r.product_generation
  AND p.stripe_account = r.stripe_account AND p.stripe_mode = r.stripe_mode
  AND EXISTS (SELECT 1 FROM custom_products cp JOIN gift_templates t ON t.template_id = cp.gift_template_id WHERE cp.product_id = p.product_id AND t.state = 'active')`;
// One live subscription per App for App plans, per group (one AI tier, one storage plan) for platform plans.
const activeSubscription = `SELECT 1 FROM subscriptions s JOIN subscription_plans held ON held.plan_id = s.plan_id
  JOIN subscription_plans offered ON offered.product_id = p.product_id
  WHERE s.user_uuid = ? AND s.status IN ('active','trialing','past_due','incomplete')
  AND ((offered.plan_group = 'app' AND s.app_id = p.app_id) OR (offered.plan_group <> 'app' AND held.plan_group = offered.plan_group))`;
// Credit top-ups have no stored price (Stripe gets one per session): on sale while the offer is on and the order's
// Stripe Product (kept in stripe_price_id for top-ups) is still the top-up product's.
const topupPurchasable = `(orders.topup_credits IS NOT NULL AND EXISTS (SELECT 1 FROM products p JOIN credit_topup_settings s ON s.singleton = 1
  WHERE p.product_id = orders.product_id AND p.kind = 'credit_topup' AND p.state = 'live' AND p.sale_enabled = 1 AND s.enabled = 1
  AND p.stripe_product_id = orders.stripe_price_id AND p.stripe_account = orders.stripe_account AND p.stripe_mode = orders.stripe_mode))`;
const purchasable = `(${topupPurchasable} OR (orders.topup_credits IS NULL AND EXISTS (SELECT 1 FROM prices r JOIN products p ON p.product_id = r.product_id
  JOIN registered_apps a ON a.app_id = p.app_id WHERE r.price_code = orders.price_code AND r.version = orders.price_version
  AND r.stripe_account = orders.stripe_account AND r.stripe_mode = orders.stripe_mode
  AND p.product_id = orders.product_id AND p.generation = orders.product_generation
  AND ((orders.order_kind = 'lifetime' AND (${eligible} OR ${eligibleBundle})) OR (orders.order_kind = 'subscription' AND ${eligibleSubscription})))))`;
const json = value => Response.json(value, { headers: noStore });
const now = () => Math.floor(Date.now() / 1000);

function orderByOperation(env, userUuid, operation) {
  return env.DB.prepare('SELECT * FROM orders WHERE stripe_account = ? AND stripe_mode = ? AND user_uuid = ? AND operation_id = ?')
    .bind(env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, userUuid, operation).first();
}

function stripeModeMatches(value, mode) {
  return value?.livemode === (mode === 'live');
}

async function customer(env, stripe, userUuid) {
  const db = env.DB;
  const id = crypto.randomUUID();
  const created = await db.prepare(`INSERT INTO billing_accounts (id, stripe_account, stripe_mode, user_uuid, state, created_at)
    VALUES (?, ?, ?, ?, 'dispatching', ?) ON CONFLICT(stripe_account,stripe_mode,user_uuid) DO NOTHING RETURNING id, created_at`)
    .bind(id, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, userUuid, now()).first();
  const row = created ? { id, state: 'dispatching', created_at: now(), stripe_customer_id: null, customer_email: null }
    : await db.prepare(`SELECT id, state, created_at, stripe_customer_id, customer_email FROM billing_accounts
      WHERE stripe_account = ? AND stripe_mode = ? AND user_uuid = ?`).bind(env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, userUuid).first();
  if (!row) return null;
  let customerId = row.state === 'confirmed' ? row.stripe_customer_id : null;
  // Create, or recover a creation that failed or never reported back (a Stripe outage must not block purchases for good).
  const recoverable = created || row.state === 'unknown' || (row.state === 'dispatching' && now() - row.created_at > 120);
  if (!customerId && recoverable) {
    try {
      let item = now() - row.created_at < 23 * 3600 ? await stripe.createCustomer(row.id) : await stripe.findCustomer(row.id);
      if (!item) item = await stripe.createCustomer(row.id);
      if (item.object !== 'customer' || !stripeModeMatches(item, env.STRIPE_WEBHOOK_MODE)
          || !/^cus_[A-Za-z0-9_]+$/.test(item.id) || item.metadata?.aryuki_customer_id !== row.id) throw new Error('Invalid customer association');
      const confirmed = await db.prepare(`UPDATE billing_accounts SET state = 'confirmed', stripe_customer_id = ?, customer_email = CASE WHEN ? THEN customer_email ELSE NULL END
        WHERE id = ? AND state IN ('dispatching','unknown') RETURNING stripe_customer_id`).bind(item.id, item.email ? 1 : 0, row.id).first();
      customerId = confirmed?.stripe_customer_id ?? null;
    } catch {
      await db.prepare("UPDATE billing_accounts SET state = 'unknown' WHERE id = ? AND state = 'dispatching'").bind(row.id).run();
      return null;
    }
  }
  if (!customerId) return null;
  // The account's verified email goes on the Stripe customer so Checkout shows it pre-filled; kept in step when it changes.
  const email = await accountEmail(env, userUuid);
  if (email && row.customer_email !== email) {
    try {
      const updated = await stripe.updateCustomerEmail(customerId, email);
      if (updated?.id === customerId) await db.prepare('UPDATE billing_accounts SET customer_email = ? WHERE id = ?').bind(email, row.id).run();
    } catch { /* Checkout still works: the customer types an email and the receipt goes there too. */ }
  }
  return customerId;
}

function hasAssociation(item, order) {
  return item?.object === 'checkout.session' && /^cs_[A-Za-z0-9_]{1,125}$/.test(item.id ?? '') && stripeModeMatches(item, order.stripe_mode)
    && item.mode === (order.order_kind === 'subscription' ? 'subscription' : 'payment') && item.customer === order.stripe_customer_id && item.client_reference_id === order.order_id
    && item.metadata?.aryuki_service === 'billing' && item.metadata.aryuki_order_id === order.order_id
    && (!order.stripe_session_id || order.stripe_session_id === item.id);
}

function hasQuote(item, order) {
  return item.currency === order.currency && item.amount_total === order.unit_amount * order.quantity;
}

function hasOrderLine(item,order) {
  const lines=item.line_items;
  if (!lines || lines.has_more || lines.data?.length!==1 || lines.data[0].quantity!==order.quantity) return false;
  const price=lines.data[0].price;
  // A top-up's price is created for the session: it must be on the top-up product, for the quoted amount.
  if (order.topup_credits!==null && order.topup_credits!==undefined) {
    return price?.product===order.stripe_price_id && price.unit_amount===order.unit_amount && price.currency===order.currency;
  }
  return price?.id===order.stripe_price_id;
}

function hostedUrl(value) {
  try {
    const url = new URL(value);
    // Only Stripe's own hosted Checkout host (HTTPS, default port, no credentials). The path is Stripe's to choose: it
    // differs between API versions, and requiring '/c/pay/' rejected every live session.
    if (url.origin === 'https://checkout.stripe.com' && !url.username && !url.password && url.pathname.length > 1) return url.href;
  } catch { /* A malformed provider URL is never presented to a customer. */ }
  return null;
}

async function closeHeld(env, stripe, orderId, sessionId) {
  try {
    const expired = await stripe.expireSession(sessionId);
    if (expired.id !== sessionId || expired.status !== 'expired') return;
    await env.DB.prepare(`UPDATE orders SET checkout_state = 'expired', updated_at = ?
      WHERE order_id = ? AND stripe_session_id = ? AND checkout_state = 'held' AND payment_status <> 'paid'`)
      .bind(now(), orderId, sessionId).run();
  } catch { /* A payment can race expiration. Keep the session reference for reconciliation. */ }
}

export async function startCheckout(env, stripe, userUuid, input, publicOrigin) {
  if (!stripe || env.STRIPE_CHECKOUT_ENABLED !== 'true' || (env.ENVIRONMENT === 'production' && !env.STRIPE_WEBHOOK_SECRET)) {
    return apiError('checkout_unavailable', 503);
  }
  if (input?.topup_amount !== undefined) return startTopup(env, stripe, userUuid, input, publicOrigin);
  const { price_code: priceCode, operation_id: operation, quantity } = input ?? {};
  if (typeof priceCode !== 'string' || !validCode.test(priceCode) || typeof operation !== 'string'
      || !validOperation.test(operation) || quantity !== 1) return apiError('invalid_checkout_request', 400);
  const db = env.DB;
  if (!await orderByOperation(env, userUuid, operation)) {
    const started = await db.prepare(`SELECT o.order_id FROM orders o JOIN prices r ON r.price_code = ? AND r.stripe_account = o.stripe_account
        AND r.stripe_mode = o.stripe_mode JOIN products p ON p.product_id = r.product_id
      WHERE o.user_uuid = ? AND o.stripe_account = ? AND o.stripe_mode = ? AND o.app_id = p.app_id AND ${unsettled}
      ORDER BY o.created_at DESC LIMIT 1`).bind(priceCode, userUuid, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE).first();
    if (started) return Response.json({ code: 'checkout_in_progress', order_id: started.order_id }, { status: 409, headers: noStore });
  }
  const fingerprint = JSON.stringify([priceCode, quantity, publicOrigin]);
  const orderId = crypto.randomUUID();
  const timestamp = now();
  await db.prepare(`INSERT INTO orders (order_id, stripe_account, stripe_mode, user_uuid, operation_id, request_fingerprint,
    product_id, product_generation, price_code, price_version, stripe_price_id, app_id, quantity, currency, unit_amount,
    checkout_state, created_at, updated_at, order_kind, plan_id, gift_template_id, gift_template_version)
    SELECT ?, r.stripe_account, r.stripe_mode, ?, ?, ?, p.product_id, p.generation, r.price_code, r.version,
      r.stripe_price_id, a.app_id, 1, r.currency, r.unit_amount, 'pending', ?, ?,
      CASE WHEN r.billing_interval IS NULL THEN 'lifetime' ELSE 'subscription' END,
      (SELECT s.plan_id FROM subscription_plans s WHERE s.product_id = p.product_id),
      -- Custom products: the saved gift and the version this order buys.
      (SELECT cp.gift_template_id FROM custom_products cp WHERE cp.product_id = p.product_id AND p.kind = 'gift_bundle'),
      (SELECT t.current_version FROM custom_products cp JOIN gift_templates t ON t.template_id = cp.gift_template_id WHERE cp.product_id = p.product_id AND p.kind = 'gift_bundle')
    FROM prices r JOIN products p ON p.product_id = r.product_id JOIN registered_apps a ON a.app_id = p.app_id
    WHERE r.price_code = ? AND r.stripe_account = ? AND r.stripe_mode = ?
      AND ((r.billing_interval IS NULL AND ${eligible}
          AND NOT EXISTS (SELECT 1 FROM app_entitlements WHERE user_uuid = ? AND app_id = p.app_id AND permanent = 1 AND revoked_at IS NULL))
        OR (r.billing_interval IS NOT NULL AND ${eligibleSubscription} AND NOT EXISTS (${activeSubscription}))
        OR (r.billing_interval IS NULL AND ${eligibleBundle}))
    ON CONFLICT DO NOTHING`)
    .bind(orderId, userUuid, operation, fingerprint, timestamp, timestamp, priceCode, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, userUuid, userUuid).run();
  return dispatchOrder(env, stripe, userUuid, operation, fingerprint, publicOrigin);
}

/**
 * AI credit top-up: the customer's amount (HKD, whole dollars) within the owner's range; credits = amount x the rate
 * now in force, recorded on the order. Same order lifecycle as other one-time purchases from here on.
 */
async function startTopup(env, stripe, userUuid, input, publicOrigin) {
  const { topup_amount: amount, operation_id: operation, quantity } = input;
  if (!Number.isSafeInteger(amount) || amount < TOPUP_MIN || amount > TOPUP_MAX || typeof operation !== 'string'
      || !validOperation.test(operation) || quantity !== 1) return apiError('invalid_topup_amount', 400);
  const db = env.DB;
  if (!await orderByOperation(env, userUuid, operation)) {
    const started = await db.prepare(`SELECT o.order_id FROM orders o WHERE o.user_uuid = ? AND o.stripe_account = ? AND o.stripe_mode = ?
      AND o.app_id = 'billing' AND ${unsettled} ORDER BY o.created_at DESC LIMIT 1`).bind(userUuid, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE).first();
    if (started) return Response.json({ code: 'checkout_in_progress', order_id: started.order_id }, { status: 409, headers: noStore });
  }
  const fingerprint = JSON.stringify(['topup', amount, publicOrigin]);
  const timestamp = now();
  await db.prepare(`INSERT INTO orders (order_id, stripe_account, stripe_mode, user_uuid, operation_id, request_fingerprint,
    product_id, product_generation, price_code, price_version, stripe_price_id, app_id, quantity, currency, unit_amount,
    checkout_state, created_at, updated_at, order_kind, topup_credits, topup_rate)
    SELECT ?, p.stripe_account, p.stripe_mode, ?, ?, ?, p.product_id, p.generation, ?, 1, p.stripe_product_id, 'billing', 1, ?, ?,
      'pending', ?, ?, 'lifetime', ? * s.credits_per_hkd, s.credits_per_hkd
    FROM products p JOIN credit_topup_settings s ON s.singleton = 1
    WHERE p.product_id = ? AND p.kind = 'credit_topup' AND p.state = 'live' AND p.sale_enabled = 1 AND s.enabled = 1 AND s.credits_per_hkd IS NOT NULL
      AND p.stripe_account = ? AND p.stripe_mode = ?
    ON CONFLICT DO NOTHING`)
    .bind(crypto.randomUUID(), userUuid, operation, fingerprint, TOPUP_PRODUCT, checkoutCurrency, amount * 100, timestamp, timestamp, amount,
      TOPUP_PRODUCT, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE).run();
  return dispatchOrder(env, stripe, userUuid, operation, fingerprint, publicOrigin);
}

/** Opens Stripe Checkout for the order recorded under this operation (or returns the session already open). */
async function dispatchOrder(env, stripe, userUuid, operation, fingerprint, publicOrigin) {
  const db = env.DB;
  const order = await orderByOperation(env, userUuid, operation);
  if (!order) return apiError('offer_unavailable', 409);
  if (order.request_fingerprint !== fingerprint) return apiError('idempotency_conflict', 409);
  if (order.checkout_state === 'open') {
    const sale = await db.prepare(`SELECT checkout_url FROM orders WHERE order_id = ? AND checkout_state = 'open' AND ${purchasable}`).bind(order.order_id).first();
    if (sale?.checkout_url) return json({ order_id: order.order_id, url: sale.checkout_url });
    await db.prepare("UPDATE orders SET checkout_state = 'held', checkout_url = NULL WHERE order_id = ? AND checkout_state = 'open'").bind(order.order_id).run();
    await closeHeld(env, stripe, order.order_id, order.stripe_session_id);
    return apiError('offer_unavailable', 409);
  }
  if (['complete','expired','held'].includes(order.checkout_state)) return apiError('checkout_closed', 409);
  if (order.checkout_state !== 'pending') return apiError('checkout_reconciliation_required', 503);

  const customerId = await customer(env, stripe, userUuid);
  if (!customerId) return apiError('customer_reconciliation_required', 503);
  const dispatch = await db.prepare(`UPDATE orders SET checkout_state = 'dispatching', stripe_customer_id = ?, updated_at = ?
    WHERE order_id = ? AND checkout_state = 'pending' AND ${purchasable}
    RETURNING *`).bind(customerId, now(), order.order_id).first();
  if (!dispatch) return apiError('checkout_not_dispatchable', 409);

  try {
    const item = await stripe.createSession(dispatch, publicOrigin);
    const url = hostedUrl(item?.url);
    if (!hasAssociation(item, dispatch) || item.status !== 'open' || !url) throw new Error('Invalid Checkout association');
    const updated = hasQuote(item, dispatch) && await db.prepare(`UPDATE orders SET stripe_session_id = ?, checkout_url = ?, checkout_state = 'open', updated_at = ?
      WHERE order_id = ? AND checkout_state = 'dispatching' AND ${purchasable} RETURNING order_id`)
      .bind(item.id, url, now(), order.order_id).first();
    if (updated) return json({ order_id: order.order_id, url });
    const held = await db.prepare(`UPDATE orders SET stripe_session_id = ?, checkout_state = 'held', checkout_url = NULL, updated_at = ?
      WHERE order_id = ? AND checkout_state = 'dispatching' RETURNING order_id`).bind(item.id, now(), order.order_id).first();
    if (held) await closeHeld(env, stripe, order.order_id, item.id);
    return apiError('checkout_closed', 409);
  } catch {
    await db.prepare("UPDATE orders SET checkout_state = 'unknown', updated_at = ? WHERE order_id = ? AND checkout_state = 'dispatching'")
      .bind(now(), order.order_id).run();
    return apiError('checkout_reconciliation_required', 503);
  }
}

export async function settleCheckoutEvent(env, stripe, event) {
  const session = await stripe.getSession(event.stripe_object_id);
  const orderId = session?.metadata?.aryuki_order_id;
  if (typeof orderId !== 'string' || !validOperation.test(orderId)) return;
  const db = env.DB;
  const order = await db.prepare('SELECT * FROM orders WHERE order_id = ? AND stripe_account = ? AND stripe_mode = ?')
    .bind(orderId, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE).first();
  if (!order) return;
  if (session.id !== event.stripe_object_id || !hasAssociation(session, order)) throw new Error('Mismatched Checkout association');
  if (order.order_kind === 'subscription') {
    if (session.status === 'expired' || session.status !== 'complete') {
      if (session.status === 'expired') await db.prepare(`UPDATE orders SET stripe_session_id = ?, checkout_state = 'expired', checkout_url = NULL,
        payment_status = 'failed', updated_at = ? WHERE order_id = ? AND payment_status <> 'paid'`).bind(session.id, now(), orderId).run();
      return;
    }
    const { settleSubscriptionCheckout } = await import('../subscriptions.mjs');
    return settleSubscriptionCheckout(env, stripe, session, order);
  }
  if (session.status === 'expired') {
    await db.prepare(`UPDATE orders SET stripe_session_id = ?, checkout_state = 'expired', checkout_url = NULL,
      payment_status = 'failed', updated_at = ? WHERE order_id = ? AND payment_status <> 'paid'`)
      .bind(session.id, now(), orderId).run();
    return;
  }
  if (session.status !== 'complete') return;
  if (session.payment_status !== 'paid') {
    const outcome = event.event_type === 'checkout.session.async_payment_failed' ? 'failed' : 'unpaid';
    await db.prepare(`UPDATE orders SET stripe_session_id = ?, checkout_state = 'complete', checkout_url = NULL,
      payment_status = CASE WHEN payment_status = 'failed' THEN 'failed' ELSE ? END, updated_at = ?
      WHERE order_id = ? AND payment_status <> 'paid'`).bind(session.id, outcome, now(), orderId).run();
    return;
  }
  const paymentIntent = session.payment_intent;
  if (!hasQuote(session, order) || !/^pi_[A-Za-z0-9_]{1,125}$/.test(paymentIntent ?? '')
      || (order.stripe_payment_intent_id && order.stripe_payment_intent_id !== paymentIntent)
      || !hasOrderLine(session,order)) throw new Error('Unexpected Checkout settlement totals');
  if (order.topup_credits !== null && order.topup_credits !== undefined) {
    // A credit top-up: record the payment and the receipt, then grant the credits (no App access, no gift trigger).
    await db.batch([
      db.prepare(`UPDATE orders SET stripe_session_id = ?, stripe_payment_intent_id = ?, checkout_state = 'complete', checkout_url = NULL,
        payment_status = 'paid', updated_at = ? WHERE order_id = ? AND (stripe_session_id IS NULL OR stripe_session_id = ?)
          AND (stripe_payment_intent_id IS NULL OR stripe_payment_intent_id = ?)`)
        .bind(session.id, paymentIntent, now(), orderId, session.id, paymentIntent),
      orderReceiptStatement(db, orderId, session.customer_details?.email),
    ]);
    try { await deliverTopup(env, orderId); } catch { /* The scheduled run retries the delivery. */ }
    return;
  }
  if (order.gift_template_id) {
    // A custom product: record the payment (no App access), the receipt and the trigger, then give its saved gift.
    await db.batch([
      db.prepare(`UPDATE orders SET stripe_session_id = ?, stripe_payment_intent_id = ?, checkout_state = 'complete', checkout_url = NULL,
        payment_status = 'paid', updated_at = ? WHERE order_id = ? AND (stripe_session_id IS NULL OR stripe_session_id = ?)
          AND (stripe_payment_intent_id IS NULL OR stripe_payment_intent_id = ?)`)
        .bind(session.id, paymentIntent, now(), orderId, session.id, paymentIntent),
      orderReceiptStatement(db, orderId, session.customer_details?.email),
      triggerEventStatement(db, { key: 'order:' + orderId, kind: 'product_purchase', target: order.product_id, userUuid: order.user_uuid, orderId }),
    ]);
    try { await deliverBundle(env, orderId); } catch { /* The scheduled run retries the delivery. */ }
    return;
  }
  await db.batch([
    db.prepare(`UPDATE orders SET stripe_session_id = ?, stripe_payment_intent_id = ?, checkout_state = 'complete', checkout_url = NULL,
      payment_status = 'paid', updated_at = ? WHERE order_id = ? AND (stripe_session_id IS NULL OR stripe_session_id = ?)
        AND (stripe_payment_intent_id IS NULL OR stripe_payment_intent_id = ?)`)
      .bind(session.id, paymentIntent, now(), orderId, session.id, paymentIntent),
    db.prepare(`INSERT INTO app_entitlements (entitlement_id, user_uuid, app_id, source, source_event_id, permanent)
      SELECT order_id, user_uuid, app_id, 'stripe_lifetime', order_id, 1 FROM orders
      WHERE order_id = ? AND stripe_session_id = ? AND stripe_payment_intent_id = ? AND payment_status = 'paid'
      AND unit_amount * quantity > (SELECT COALESCE(SUM(amount),0) FROM stripe_refunds
        WHERE order_id = orders.order_id AND status = 'succeeded')
      AND EXISTS (
        SELECT 1 FROM registered_apps WHERE app_id = orders.app_id AND status = 'active')
      ON CONFLICT(user_uuid,app_id,source,source_event_id) DO NOTHING`).bind(orderId, session.id, paymentIntent),
    db.prepare(`UPDATE orders SET fulfillment_status = CASE WHEN EXISTS (
      SELECT 1 FROM app_entitlements WHERE entitlement_id = orders.order_id AND source = 'stripe_lifetime'
    ) THEN 'fulfilled' ELSE 'manual_review' END, updated_at = ?
    WHERE order_id = ? AND payment_status = 'paid'`).bind(now(), orderId),
    orderReceiptStatement(db, orderId, session.customer_details?.email),
    // Automatic gifts for this App purchase (processed right after; one delivery per rule).
    triggerEventStatement(db, { key: 'order:' + orderId, kind: 'app_purchase', target: order.app_id, userUuid: order.user_uuid, orderId }),
  ]);
}

export async function reconcileCheckoutOrders(env,stripe) {
  if (!stripe) return;
  const db=env.DB;
  const cutoff=now()-300;
  const candidate=`payment_status='unpaid' AND stripe_customer_id IS NOT NULL AND updated_at<=?
    AND checkout_state IN ('dispatching','unknown','held','open','complete')`;
  const {results}=await db.prepare(`SELECT order_id FROM orders WHERE stripe_account=? AND stripe_mode=? AND ${candidate}
    ORDER BY updated_at,order_id LIMIT 5`).bind(env.STRIPE_ACCOUNT_ID,env.STRIPE_WEBHOOK_MODE,cutoff).all();
  for (const entry of results) {
    const order=await db.prepare(`UPDATE orders SET updated_at=? WHERE order_id=? AND ${candidate} RETURNING *`)
      .bind(now(),entry.order_id,cutoff).first();
    if (!order) continue;
    try {
      const located=order.stripe_session_id ? await stripe.getSession(order.stripe_session_id) : await stripe.findCheckoutSession(order);
      if (!hasAssociation(located,order)) continue;
      const item=located.status==='open' && !located.line_items ? await stripe.getSession(located.id) : located;
      if (!hasAssociation(item,order)) continue;
      if (item.status==='expired' || item.status==='complete') {
        await settleCheckoutEvent(env,stripe,{stripe_object_id:item.id});
        continue;
      }
      if (item.status!=='open') continue;
      const url=hostedUrl(item.url);
      const current=hasQuote(item,order) && hasOrderLine(item,order) && url && await db.prepare(`UPDATE orders SET stripe_session_id=?,checkout_url=?,checkout_state='open'
        WHERE order_id=? AND payment_status='unpaid' AND checkout_state IN ('dispatching','unknown','open') AND ${purchasable}
        AND (stripe_session_id IS NULL OR stripe_session_id=?) RETURNING order_id`).bind(item.id,url,order.order_id,item.id).first();
      if (current) continue;
      const held=await db.prepare(`UPDATE orders SET stripe_session_id=?,checkout_state='held',checkout_url=NULL
        WHERE order_id=? AND payment_status='unpaid' AND checkout_state IN ('dispatching','unknown','open','held')
        AND (stripe_session_id IS NULL OR stripe_session_id=?) RETURNING order_id`).bind(item.id,order.order_id,item.id).first();
      if (held) await closeHeld(env,stripe,order.order_id,item.id);
    } catch {
      // Ambiguous or unavailable provider data never authorizes another Checkout creation.
    }
  }
}

// A checkout the customer started and hasn't paid or closed: it can be continued or canceled.
const unsettled = `o.payment_status = 'unpaid' AND o.checkout_state IN ('pending','dispatching','unknown','open','held')`;

// The Stripe session behind an order, read from Stripe with its line items, or null when Stripe has none for it.
async function locateSession(stripe, order) {
  const found = order.stripe_session_id ? await stripe.getSession(order.stripe_session_id) : await stripe.findCheckoutSession(order);
  if (!found) return null;
  if (!hasAssociation(found, order)) throw new Error('Mismatched Checkout association');
  const item = found.line_items ? found : await stripe.getSession(found.id);
  if (!hasAssociation(item, order)) throw new Error('Mismatched Checkout association');
  return item;
}

function checkoutView(order) {
  return { order_id: order.order_id, product_name: order.product_name, app_id: order.app_id, order_kind: order.order_kind,
    currency: order.currency, unit_amount: order.unit_amount, interval: order.billing_interval ?? null,
    state: order.checkout_state === 'open' && order.checkout_url ? 'open' : order.checkout_state === 'held' ? 'closing' : 'starting',
    created_at: new Date(order.created_at * 1000).toISOString() };
}

const selectStarted = `SELECT o.*, (SELECT name FROM products p WHERE p.product_id = o.product_id) AS product_name,
  (SELECT billing_interval FROM prices r WHERE r.price_code = o.price_code AND r.version = o.price_version
    AND r.stripe_account = o.stripe_account AND r.stripe_mode = o.stripe_mode) AS billing_interval
  FROM orders o WHERE o.user_uuid = ? AND o.stripe_account = ? AND o.stripe_mode = ? AND ${unsettled}`;

// Brings an order that never reported back (start failed or was interrupted) up to date with Stripe. Returns the
// order's resulting state: 'open' (with its URL stored), 'closed', 'paid', or 'unresolved' when Stripe can't tell yet.
async function settleStarted(env, stripe, order) {
  const db = env.DB;
  if (order.checkout_state === 'pending') {
    // No Stripe session is ever created before 'dispatching', so a pending order can simply be closed.
    const closed = await db.prepare(`UPDATE orders SET checkout_state = 'expired', updated_at = ? WHERE order_id = ? AND checkout_state = 'pending'
      RETURNING order_id`).bind(now(), order.order_id).first();
    return closed ? 'closed' : 'unresolved';
  }
  if (order.checkout_state === 'open') return order.checkout_url ? 'open' : 'unresolved';
  if (!['dispatching', 'unknown'].includes(order.checkout_state)) return 'unresolved';
  let item;
  try { item = await locateSession(stripe, order); } catch { return 'unresolved'; }
  if (!item) {
    // Stripe lists no session for this order. A session created seconds ago may not be listed yet, so only close it
    // once the start is at least a minute old. Nobody received a payment link for it either way.
    if (now() - order.updated_at < 60) return 'unresolved';
    const closed = await db.prepare(`UPDATE orders SET checkout_state = 'expired', updated_at = ? WHERE order_id = ?
      AND checkout_state IN ('dispatching','unknown') AND stripe_session_id IS NULL AND payment_status = 'unpaid' RETURNING order_id`)
      .bind(now(), order.order_id).first();
    return closed ? 'closed' : 'unresolved';
  }
  if (item.status === 'complete' || item.status === 'expired') {
    try { await settleCheckoutEvent(env, stripe, { stripe_object_id: item.id }); } catch { return 'unresolved'; }
    return item.status === 'complete' ? 'paid' : 'closed';
  }
  if (item.status !== 'open') return 'unresolved';
  const url = hostedUrl(item.url);
  const opened = url && hasQuote(item, order) && hasOrderLine(item, order) && await db.prepare(`UPDATE orders SET stripe_session_id = ?,
    checkout_url = ?, checkout_state = 'open', updated_at = ? WHERE order_id = ? AND payment_status = 'unpaid'
    AND checkout_state IN ('dispatching','unknown') AND ${purchasable} AND (stripe_session_id IS NULL OR stripe_session_id = ?) RETURNING order_id`)
    .bind(item.id, url, now(), order.order_id, item.id).first();
  if (opened) { order.checkout_url = url; order.checkout_state = 'open'; return 'open'; }
  // The session no longer matches what's on sale: close it so it can't be paid.
  const held = await db.prepare(`UPDATE orders SET stripe_session_id = ?, checkout_state = 'held', checkout_url = NULL, updated_at = ?
    WHERE order_id = ? AND payment_status = 'unpaid' AND checkout_state IN ('dispatching','unknown')
    AND (stripe_session_id IS NULL OR stripe_session_id = ?) RETURNING order_id`).bind(item.id, now(), order.order_id, item.id).first();
  if (held) await closeHeld(env, stripe, order.order_id, item.id);
  return 'closed';
}

async function startedOrder(env, userUuid, orderId) {
  return env.DB.prepare(selectStarted + ' AND o.order_id = ?').bind(userUuid, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, orderId).first();
}

// Settles an open order from Stripe right away when its session is complete or expired. Returns 'paid', 'closed' or null.
async function sessionOutcome(env, stripe, order) {
  let item;
  try { item = await locateSession(stripe, order); } catch { return null; }
  if (!item || (item.status !== 'complete' && item.status !== 'expired')) return null;
  try { await settleCheckoutEvent(env, stripe, { stripe_object_id: item.id }); } catch { return null; }
  return item.status === 'complete' && item.payment_status === 'paid' ? 'paid' : item.status === 'expired' ? 'closed' : null;
}

// After Stripe sends the customer back: bring the order up to date now instead of waiting for Stripe's event.
async function refreshOrder(env, stripe, userUuid, orderId) {
  const select = () => env.DB.prepare(`SELECT * FROM orders WHERE order_id = ? AND user_uuid = ? AND stripe_account = ? AND stripe_mode = ?`)
    .bind(orderId, userUuid, env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE).first();
  const order = orderId && await select();
  if (!order) return apiError('checkout_not_found', 404);
  if (order.payment_status === 'unpaid' && order.checkout_state === 'open' && order.stripe_session_id) await sessionOutcome(env, stripe, order);
  else if (order.payment_status === 'unpaid' && ['dispatching', 'unknown'].includes(order.checkout_state)) await settleStarted(env, stripe, order);
  if (order.order_kind === 'lifetime') await drainReceipts(env, stripe, 3).catch(() => 0);
  const after = await select();
  const state = after.payment_status === 'paid' ? (after.fulfillment_status === 'fulfilled' ? 'fulfilled' : 'paid')
    : after.checkout_state === 'expired' || after.payment_status === 'failed' ? 'closed' : 'pending';
  return json({ order_id: after.order_id, state, product_name: after.product_id ? (await env.DB.prepare('SELECT name FROM products WHERE product_id = ?').bind(after.product_id).first())?.name ?? null : null });
}

// GET /v1/me/checkouts, POST /v1/me/checkouts/<order>/continue, /cancel and /refresh.
async function startedCheckouts(path, request, env, userUuid) {
  const stripe = stripeClient(env);
  if (path === '/v1/me/checkouts') {
    const { results } = await env.DB.prepare(selectStarted + ' ORDER BY o.created_at DESC LIMIT 10')
      .bind(userUuid, env.STRIPE_ACCOUNT_ID ?? '', env.STRIPE_WEBHOOK_MODE ?? '').all();
    return json({ items: results.map(checkoutView) });
  }
  const [, orderId, action] = /^\/v1\/me\/checkouts\/([0-9a-f-]{36})\/(continue|cancel|refresh)$/.exec(path) ?? [];
  if (action === 'refresh') return refreshOrder(env, stripe, userUuid, orderId);
  const order = orderId && await startedOrder(env, userUuid, orderId);
  if (!order) return apiError('checkout_not_found', 404);
  if (!stripe) return apiError('checkout_unavailable', 503);
  if (action === 'continue') {
    if (order.checkout_state === 'held') return apiError('checkout_closed', 409);
    if (order.checkout_state === 'open' && order.checkout_url && order.stripe_session_id) {
      // Already paid or expired on Stripe (its event may still be on the way): settle it instead of sending the customer
      // to Stripe's "You're all done here" page.
      const done = await sessionOutcome(env, stripe, order);
      if (done) return json({ order_id: order.order_id, state: done });
    }
    if (order.checkout_state === 'open' && order.checkout_url) {
      // Re-check that the offer is still on sale before sending the customer back to pay.
      const sale = await env.DB.prepare(`SELECT checkout_url FROM orders WHERE order_id = ? AND checkout_state = 'open' AND ${purchasable}`).bind(order.order_id).first();
      if (sale?.checkout_url) return json({ order_id: order.order_id, url: sale.checkout_url });
      await env.DB.prepare("UPDATE orders SET checkout_state = 'held', checkout_url = NULL, updated_at = ? WHERE order_id = ? AND checkout_state = 'open'").bind(now(), order.order_id).run();
      await closeHeld(env, stripe, order.order_id, order.stripe_session_id);
      return apiError('offer_unavailable', 409);
    }
    const state = await settleStarted(env, stripe, order);
    if (state === 'open') return json({ order_id: order.order_id, url: order.checkout_url });
    if (state === 'paid') return json({ order_id: order.order_id, state: 'paid' });
    if (state === 'closed') return json({ order_id: order.order_id, state: 'closed' });
    return apiError('checkout_reconciliation_required', 503);
  }
  // Cancel: close the Stripe session so it can no longer be paid.
  if (order.checkout_state === 'open') {
    await env.DB.prepare("UPDATE orders SET checkout_state = 'held', checkout_url = NULL, updated_at = ? WHERE order_id = ? AND checkout_state = 'open'").bind(now(), order.order_id).run();
    order.checkout_state = 'held';
  }
  if (order.checkout_state !== 'held') {
    const state = await settleStarted(env, stripe, order);
    if (state === 'paid') return json({ order_id: order.order_id, state: 'paid' });
    if (state === 'closed') return json({ order_id: order.order_id, state: 'closed' });
    if (state !== 'open') return apiError('checkout_reconciliation_required', 503);
    await env.DB.prepare("UPDATE orders SET checkout_state = 'held', checkout_url = NULL, updated_at = ? WHERE order_id = ? AND checkout_state = 'open'").bind(now(), order.order_id).run();
  }
  const current = await env.DB.prepare('SELECT stripe_session_id FROM orders WHERE order_id = ?').bind(order.order_id).first();
  if (current?.stripe_session_id) await closeHeld(env, stripe, order.order_id, current.stripe_session_id);
  const after = await env.DB.prepare('SELECT checkout_state, payment_status FROM orders WHERE order_id = ?').bind(order.order_id).first();
  if (after?.payment_status && after.payment_status !== 'unpaid') return json({ order_id: order.order_id, state: 'paid' });
  // 'held' means Stripe didn't confirm the close yet; the scheduled reconciler keeps trying and it can't be paid from here.
  return json({ order_id: order.order_id, state: after?.checkout_state === 'expired' ? 'closed' : 'closing' });
}

export async function commerceRoute(path, request, env, ingress) {
  const started = path === '/v1/me/checkouts' || /^\/v1\/me\/checkouts\/[0-9a-f-]{36}\/(continue|cancel|refresh)$/.test(path);
  if (started) {
    if (request.method !== (path === '/v1/me/checkouts' ? 'GET' : 'POST')) return apiError('method_not_allowed', 405);
    if (request.method === 'POST' && !validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
    const principal = await accountPrincipal(request, env, ingress);
    if (principal instanceof Response) return principal;
    if (principal.userUuid === 'admin') return apiError('personal_account_required', 403);
    try { return await startedCheckouts(path, request, env, principal.userUuid); } catch { return apiError('commerce_unavailable', 503); }
  }
  if (!['/v1/checkout/session','/v1/me/orders'].includes(path)) return null;
  const checkout = path === '/v1/checkout/session';
  if (request.method !== (checkout ? 'POST' : 'GET')) return apiError('method_not_allowed', 405);
  if (checkout && !validWriteOrigin(request, ingress)) return apiError('invalid_origin', 403);
  const principal = await accountPrincipal(request, env, ingress);
  if (principal instanceof Response) return principal;
  if (principal.userUuid === 'admin') return apiError('personal_account_required',403);
  try {
    if (!checkout) {
      const { results } = await env.DB.prepare(`SELECT order_id, price_code, quantity, currency, unit_amount, refunded_amount,
        CASE WHEN refunded_amount = unit_amount * quantity THEN 'refunded'
          WHEN refund_pending THEN 'refund_pending' WHEN refunded_amount > 0 THEN 'partially_refunded'
          WHEN fulfillment_status = 'fulfilled' THEN 'fulfilled' WHEN fulfillment_status = 'manual_review' THEN 'review'
          WHEN payment_status <> 'unpaid' THEN payment_status ELSE checkout_state END AS status, created_at,
          app_id, order_kind, product_name, checkout_state, payment_status, topup_credits
        FROM (SELECT o.*, (SELECT name FROM products p WHERE p.product_id=o.product_id) AS product_name,
          (SELECT COALESCE(SUM(amount),0) FROM stripe_refunds WHERE order_id=o.order_id AND status='succeeded') AS refunded_amount,
          EXISTS(SELECT 1 FROM stripe_refunds WHERE order_id=o.order_id AND status IN ('requires_action','pending')) AS refund_pending
          FROM orders o WHERE user_uuid = ? AND stripe_account = ? AND stripe_mode = ?
          ORDER BY created_at DESC, order_id LIMIT 50)
        ORDER BY created_at DESC, order_id`)
        .bind(principal.userUuid, env.STRIPE_ACCOUNT_ID ?? '', env.STRIPE_WEBHOOK_MODE ?? '').all();
      return json({ items: results.map(order => ({ ...order, created_at: new Date(order.created_at * 1000).toISOString() })) });
    }
    const input = await readJsonBody(request, 2048);
    if (!input?.operation_id || input.operation_id !== request.headers.get('idempotency-key')) return apiError('invalid_checkout_request', 400);
    return await startCheckout(env, stripeClient(env), principal.userUuid, input, ingress.publicOrigin);
  } catch { return apiError('commerce_unavailable', 503); }
}
