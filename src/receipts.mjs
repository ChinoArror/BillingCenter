// Receipts and purchase confirmations. A row is recorded with the payment (see orderReceiptStatement and
// recordInvoiceReceipt); drainReceipts adds Stripe's receipt or invoice link and asks AuthCenter to email it from
// payment@billing.aryuki.com to the account's verified email, and to the email given at Checkout when that differs.
// Delivery is idempotent per receipt and address (AuthCenter dedupe keys), so a retry never sends a second copy.
const emailPattern = /^[^\s@<>"']{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const zeroDecimal = new Set(['bif','clp','djf','gnf','jpy','kmf','krw','mga','pyg','rwf','ugx','vnd','vuv','xaf','xof','xpf']);
const timeZone = 'Asia/Hong_Kong';
const maxAttempts = 6;
const now = () => Math.floor(Date.now() / 1000);

export const cleanEmail = value => typeof value === 'string' && emailPattern.test(value.trim()) ? value.trim().slice(0, 254) : null;

export function formatAmount(minor, currency) {
  const code = String(currency || '').toUpperCase();
  const value = zeroDecimal.has(code.toLowerCase()) ? minor : minor / 100;
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: code, currencyDisplay: 'symbol' }).format(value).replace(/^HK\$/, 'HK$'); }
  catch { return `${code} ${value.toFixed(2)}`; }
}

export function formatPaidAt(epochSeconds) {
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone, timeZoneName: 'shortOffset' })
    .format(new Date(epochSeconds * 1000));
}

/** The receipt row for a paid one-time order, for the same batch that marks the order paid. */
export function orderReceiptStatement(db, orderId, extraEmail, paidAt = now()) {
  return db.prepare(`INSERT INTO billing_receipts (receipt_id,user_uuid,order_kind,item,currency,amount,paid_at,reference,stripe_payment_intent,
      extra_email,next_attempt_at,created_at)
    SELECT 'order:' || o.order_id, o.user_uuid, o.order_kind, CASE WHEN o.topup_credits IS NOT NULL THEN 'AI credits top-up (' || printf('%.2f', o.topup_credits / 1000000.0) || ' credits)'
      ELSE COALESCE((SELECT name FROM products p WHERE p.product_id = o.product_id), 'Purchase') END,
      o.currency, o.unit_amount * o.quantity, ?, o.order_id, o.stripe_payment_intent_id, ?, ?, ?
    FROM orders o WHERE o.order_id = ? AND o.payment_status = 'paid' AND o.order_kind = 'lifetime'
    ON CONFLICT(receipt_id) DO NOTHING`).bind(paidAt, cleanEmail(extraEmail), paidAt, paidAt, orderId);
}

/** A receipt for a paid subscription invoice (first payment or renewal). */
export async function recordInvoiceReceipt(env, invoice, order) {
  if (!Number.isSafeInteger(invoice.amount_paid) || invoice.amount_paid <= 0) return;
  const paidAt = Number.isSafeInteger(invoice.status_transitions?.paid_at) ? invoice.status_transitions.paid_at : now();
  await env.DB.prepare(`INSERT INTO billing_receipts (receipt_id,user_uuid,order_kind,item,currency,amount,paid_at,reference,stripe_invoice,
      extra_email,next_attempt_at,created_at)
    SELECT ?, ?, 'subscription', COALESCE((SELECT name FROM products WHERE product_id = ?), 'Subscription'), ?, ?, ?, ?, ?, ?, ?, ?
    ON CONFLICT(receipt_id) DO NOTHING`).bind('invoice:' + invoice.id, order.user_uuid, order.product_id, invoice.currency, invoice.amount_paid,
    paidAt, String(invoice.number || invoice.id).slice(0, 160), invoice.id, cleanEmail(invoice.customer_email), now(), now()).run();
}

async function receiptLink(stripe, row) {
  try {
    if (row.stripe_invoice) { const invoice = await stripe.getInvoice(row.stripe_invoice); return invoice?.hosted_invoice_url ?? null; }
    if (row.stripe_payment_intent) {
      const intent = await stripe.getPaymentIntent(row.stripe_payment_intent);
      const charge = typeof intent?.latest_charge === 'string' ? await stripe.getCharge(intent.latest_charge) : intent?.latest_charge;
      return charge?.receipt_url ?? null;
    }
  } catch { /* The email still goes out; it links to Billing instead of Stripe's receipt. */ }
  return null;
}

async function serviceCall(env, operation, body) {
  return env.AUTH_SERVICE.fetch(new Request(new URL('/v2/auth/' + operation, env.AUTH_SERVER_ORIGIN), {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
    headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + env.BILLING_AUTH_SERVICE_TOKEN },
    body: JSON.stringify({ client_id: 'billing', ...body }),
  }));
}

const serviceReady = env => env.AUTH_SERVICE && typeof env.BILLING_AUTH_SERVICE_TOKEN === 'string' && env.AUTH_SERVER_ORIGIN;

/** The account's verified email from AuthCenter, or null (none, unverified, or AuthCenter unavailable). */
export async function accountEmail(env, userUuid) {
  if (!serviceReady(env)) return null;
  try {
    const response = await serviceCall(env, 'billing-email', { user_uuid: userUuid });
    return response.ok ? cleanEmail((await response.json()).email) : null;
  } catch { return null; }
}

export async function drainReceipts(env, stripe, limit = 10) {
  if (!serviceReady(env)) return 0;
  const { results } = await env.DB.prepare(`SELECT * FROM billing_receipts WHERE state = 'pending' AND next_attempt_at <= ?
    ORDER BY next_attempt_at LIMIT ?`).bind(now(), limit).all();
  let sent = 0;
  for (const row of results) {
    let outcome = null;
    try {
      const link = stripe ? await receiptLink(stripe, row) : null;
      const response = await serviceCall(env, 'notify-email', { kind: 'receipt', user_uuid: row.user_uuid, receipt_id: row.receipt_id,
        item: row.item.slice(0, 160), amount: formatAmount(row.amount, row.currency), paid_at: formatPaidAt(row.paid_at),
        reference: row.reference, order_kind: row.order_kind, ...(link ? { receipt_url: link } : {}), ...(row.extra_email ? { extra_recipient: row.extra_email } : {}),
        dedupe_key: 'receipt:' + row.receipt_id, title: 'Receipt', message: 'Receipt' });
      if (response.ok) {
        const result = await response.json().catch(() => ({}));
        outcome = result.status === 'queued' ? ['queued', null] : ['skipped', String(result.status || 'not_queued')];
      } else if (response.status >= 400 && response.status < 500 && response.status !== 429) outcome = ['failed', 'http_' + response.status];
    } catch { outcome = null; }
    if (outcome) {
      await env.DB.prepare('UPDATE billing_receipts SET state = ?, last_error = ?, attempts = attempts + 1 WHERE receipt_id = ?').bind(outcome[0], outcome[1], row.receipt_id).run();
      if (outcome[0] === 'queued') sent++;
    } else {
      const attempts = row.attempts + 1;
      await env.DB.prepare('UPDATE billing_receipts SET state = ?, attempts = ?, next_attempt_at = ?, last_error = ? WHERE receipt_id = ?')
        .bind(attempts >= maxAttempts ? 'failed' : 'pending', attempts, now() + Math.min(3600, 60 * 2 ** attempts), 'unavailable', row.receipt_id).run();
    }
  }
  return sent;
}
