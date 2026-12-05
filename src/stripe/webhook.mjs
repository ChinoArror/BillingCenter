import { refundEventObject } from './refunds.mjs';
import { disputeEventObject } from './disputes.mjs';
import { subscriptionEventObject } from '../subscriptions.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const MaxBodyBytes = 1024 * 1024;
const SignatureAgeSeconds = 300;
const headers = { 'cache-control': 'no-store' };
const checkoutEvents = new Set([
  'checkout.session.completed', 'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed', 'checkout.session.expired',
]);

function parseSignature(value, now) {
  if (!value || value.length > 4096) return null;
  let timestamp;
  const signatures = [];
  for (const part of value.split(',')) {
    const field = part.trim();
    if (field.startsWith('t=')) {
      if (timestamp !== undefined || !/^t=[0-9]{1,12}$/.test(field)) return null;
      timestamp = field.slice(2);
    } else if (/^v1=[a-f\d]{64}$/i.test(field)) {
      signatures.push(Uint8Array.from(field.slice(3).match(/../g), pair => Number.parseInt(pair, 16)));
    }
  }
  if (timestamp === undefined || Math.abs(now - Number(timestamp)) > SignatureAgeSeconds || !signatures.length) return null;
  return { timestamp, signatures };
}

async function readBody(stream) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MaxBodyBytes) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const raw = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.length;
  }
  return raw;
}

async function hasValidSignature(raw, signature, secret) {
  const prefix = encoder.encode(signature.timestamp + '.');
  const message = new Uint8Array(prefix.length + raw.length);
  message.set(prefix);
  message.set(raw, prefix.length);
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const checks = await Promise.all(signature.signatures.map(tag => crypto.subtle.verify('HMAC', key, tag, message)));
  return checks.includes(true);
}

function parseEvent(raw, mode, account) {
  const event = JSON.parse(decoder.decode(raw));
  if (!event || event.object !== 'event' || typeof event.id !== 'string' || !/^evt_[A-Za-z\d_]{1,124}$/.test(event.id)
      || typeof event.type !== 'string' || !/^[a-z][a-z\d_.]{1,127}$/.test(event.type)
      || !Number.isSafeInteger(event.created) || event.created < 1
      || event.livemode !== (mode === 'live')
      || (event.account != null && event.account !== account)) {
    return null;
  }
  return event;
}

export async function receiveStripeWebhook(request, env) {
  const { STRIPE_WEBHOOK_SECRET: secret, STRIPE_WEBHOOK_MODE: mode, STRIPE_ACCOUNT_ID: account } = env;
  if (!secret || !['test', 'live'].includes(mode) || !/^acct_[A-Za-z\d]+$/.test(account || '') || !env.DB) {
    return Response.json({ error: 'webhook_not_configured' }, { status: 503, headers });
  }
  const now = Math.floor(Date.now() / 1000);
  const signature = parseSignature(request.headers.get('stripe-signature'), now);
  if (!signature) return invalidEvent();
  const declaredBytes = Number(request.headers.get('content-length'));
  if (declaredBytes > MaxBodyBytes) return oversizedEvent();

  let event;
  try {
    const raw = await readBody(request.body);
    if (!raw) return oversizedEvent();
    if (!await hasValidSignature(raw, signature, secret)) return invalidEvent();
    event = parseEvent(raw, mode, account);
    if (!event) return invalidEvent();
  } catch {
    return invalidEvent();
  }

  const object = event.data?.object;
  const checkout = checkoutEvents.has(event.type) && object?.object === 'checkout.session'
    && object.metadata?.aryuki_service === 'billing'
    && /^[A-Za-z0-9_-]{12,128}$/.test(object.metadata?.aryuki_order_id ?? '');
  if (!checkout && !refundEventObject(event) && !disputeEventObject(event) && !subscriptionEventObject(event)) {
    return Response.json({ received: true, ignored: true }, { headers });
  }
  const objectId = object.id;
  try {
    await env.DB.prepare(`
      INSERT INTO stripe_events
        (account, mode, event_id, event_type, stripe_object_id, api_version, provider_created_at, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (account, mode, event_id) DO NOTHING
    `).bind(
      account, mode, event.id, event.type,
      typeof objectId === 'string' && /^[A-Za-z\d_]{1,128}$/.test(objectId) ? objectId : null,
      typeof event.api_version === 'string' ? event.api_version.slice(0, 64) : null,
      event.created, now
    ).run();
  } catch {
    return Response.json({ error: 'webhook_inbox_unavailable' }, { status: 503, headers });
  }
  return Response.json({ received: true }, { headers });
}

function invalidEvent() {
  return Response.json({ error: 'invalid_stripe_event' }, { status: 400, headers });
}

function oversizedEvent() {
  return Response.json({ error: 'stripe_event_too_large' }, { status: 413, headers });
}
