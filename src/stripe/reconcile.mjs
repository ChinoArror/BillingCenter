import { stripeClient } from './adapter.mjs';
import { settleCheckoutEvent } from './checkout.mjs';
import { refundEvents, settleRefundEvent } from './refunds.mjs';
import { disputeEvents, settleDisputeEvent } from './disputes.mjs';
import { settleSubscriptionEvent, subscriptionEvents } from '../subscriptions.mjs';

const time = () => Math.floor(Date.now() / 1000);

export async function drainStripeInbox(env, stripe = stripeClient(env)) {
  if (!stripe) return;
  const db = env.DB;
  const account = env.STRIPE_ACCOUNT_ID;
  const mode = env.STRIPE_WEBHOOK_MODE;
  for (let i = 0; i < 10; i++) {
    const now = time();
    const lease = crypto.randomUUID();
    const event = await db.prepare(`UPDATE stripe_events SET status = 'processing', lease_id = ?, lease_until = ?, attempts = attempts + 1
      WHERE (account, mode, event_id) = (
        SELECT account, mode, event_id FROM stripe_events WHERE account = ? AND mode = ?
          AND ((status = 'pending' AND retry_at <= ?) OR (status = 'processing' AND lease_until <= ?))
        ORDER BY received_at, event_id LIMIT 1
      ) RETURNING event_id, event_type, stripe_object_id, provider_created_at, attempts`).bind(lease, now + 120, account, mode, now, now).first();
    if (!event) break;
    try {
      if (refundEvents.has(event.event_type)) await settleRefundEvent(env, stripe, event);
      else if (disputeEvents.has(event.event_type)) await settleDisputeEvent(env,stripe,event);
      else if (subscriptionEvents.has(event.event_type)) await settleSubscriptionEvent(env,stripe,event);
      else await settleCheckoutEvent(env, stripe, event);
      await db.prepare(`UPDATE stripe_events SET status = 'processed', lease_id = NULL, lease_until = NULL
        WHERE account = ? AND mode = ? AND event_id = ? AND lease_id = ?`).bind(account, mode, event.event_id, lease).run();
    } catch {
      await db.prepare(`UPDATE stripe_events SET status = ?, retry_at = ?, lease_id = NULL, lease_until = NULL
        WHERE account = ? AND mode = ? AND event_id = ? AND lease_id = ?`).bind(event.attempts >= 8 ? 'failed' : 'pending',
        time() + Math.min(3600, 30 * 2 ** event.attempts), account, mode, event.event_id, lease).run();
    }
  }
}
