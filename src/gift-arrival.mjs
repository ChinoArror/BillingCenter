// Whether a lifetime App is on its way to someone as a gift, for AuthCenter's App access page: instead of asking them to
// buy an App a gift is about to give, it shows a waiting state, then a welcome once access arrives.
//   pending  a gift with this App not yet applied (an admin gift, a redeemed code, an automatic gift being given), a
//            delivery an automatic rule has reserved, or a recorded trigger event an active rule will turn into one
//   recent   this App was given to them by a gift within the last hour (the welcome is shown only then)
import { rulesForEvent, processTriggerEvents } from './gift-rules.mjs';

const includesApp = column => `EXISTS (SELECT 1 FROM json_each(${column}) part, json_each(part.value, '$.app_ids') app
  WHERE json_extract(part.value, '$.kind') = 'lifetime_apps' AND app.value = ?)`;
const currentTemplate = `SELECT v.components_json FROM gift_templates t JOIN gift_template_versions v
  ON v.template_id = t.template_id AND v.version = t.current_version WHERE t.template_id = r.template_id AND t.state = 'active'`;

export async function giftArrival(env, ctx, userUuid, appId) {
  const db = env.DB;
  const [pendingGift, reserved, recent, events] = await Promise.all([
    db.prepare(`SELECT 1 AS ok FROM admin_gifts g JOIN admin_gift_components c ON c.gift_id = g.gift_id
      WHERE g.target_uuid = ? AND g.state = 'pending' AND c.kind = 'lifetime_apps' AND c.state = 'pending'
      AND EXISTS (SELECT 1 FROM json_each(c.payload_json, '$.app_ids') app WHERE app.value = ?) LIMIT 1`).bind(userUuid, appId).first(),
    db.prepare(`SELECT 1 AS ok FROM gift_rule_deliveries d JOIN gift_rules r ON r.rule_id = d.rule_id
      WHERE d.user_uuid = ? AND d.gift_id IS NULL AND ${includesApp(`(${currentTemplate})`)} LIMIT 1`).bind(userUuid, appId).first(),
    db.prepare(`SELECT 1 AS ok FROM admin_gifts g JOIN admin_gift_components c ON c.gift_id = g.gift_id
      WHERE g.target_uuid = ? AND c.kind = 'lifetime_apps' AND c.state = 'applied' AND c.applied_at > unixepoch() - 3600
      AND EXISTS (SELECT 1 FROM json_each(c.payload_json, '$.app_ids') app WHERE app.value = ?) LIMIT 1`).bind(userUuid, appId).first(),
    db.prepare(`SELECT * FROM gift_trigger_events WHERE user_uuid = ? AND processed_at IS NULL AND attempts < 8 LIMIT 5`).bind(userUuid).all(),
  ]);
  let pending = Boolean(pendingGift || reserved);
  if (!pending && events.results.length) {
    // Process them now rather than at the next scheduled run (the same work, done sooner).
    ctx?.waitUntil?.(processTriggerEvents(env).catch(() => {}));
    for (const event of events.results) {
      for (const rule of await rulesForEvent(env, event)) {
        if (rule.delivered >= rule.max_deliveries) continue;
        const row = await db.prepare(`SELECT ${includesApp(`(${currentTemplate})`)} AS ok FROM gift_rules r WHERE r.rule_id = ?`).bind(appId, rule.rule_id).first();
        if (row?.ok) { pending = true; break; }
      }
      if (pending) break;
    }
  }
  return { pending, recent: Boolean(recent) };
}
