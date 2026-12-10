import { presentation } from './catalog-presentation.mjs';
import { checkoutCurrency } from './stripe/currency.mjs';
import { topupOffer } from './credit-topup.mjs';

const headers = { 'cache-control': 'no-store' };

export async function readCatalog(env, productId = null) {
  const { DB: db, STRIPE_ACCOUNT_ID: account, STRIPE_WEBHOOK_MODE: mode } = env;
  if (!db || !/^acct_[A-Za-z0-9]+$/.test(account ?? '') || !['live', 'test'].includes(mode)) {
    return Response.json({ code: 'catalog_unavailable' }, { status: 503, headers });
  }
  try {
    const { results } = await db.prepare(`
      SELECT r.price_code AS id, p.product_id, p.name, p.description, p.kind, p.app_id,
             a.access_model, r.price_code, r.currency, r.unit_amount, r.billing_interval,
             c.revision, c.listing_json, c.detail_json,
             (SELECT s.plan_group FROM subscription_plans s WHERE s.product_id = p.product_id) AS plan_group,
             (SELECT v.components_json FROM custom_products cp JOIN gift_templates t ON t.template_id = cp.gift_template_id
               JOIN gift_template_versions v ON v.template_id = t.template_id AND v.version = t.current_version
               WHERE cp.product_id = p.product_id AND p.kind = 'gift_bundle') AS includes_json
      FROM prices r
      JOIN products p ON p.product_id = r.product_id AND p.generation = r.product_generation
        AND p.stripe_account = r.stripe_account AND p.stripe_mode = r.stripe_mode
      LEFT JOIN registered_apps a ON a.app_id = p.app_id
      LEFT JOIN catalog_presentations c ON c.product_id = p.product_id
      WHERE r.active = 1 AND p.state = 'live' AND p.sale_enabled = 1 AND r.stripe_account = ? AND r.stripe_mode = ? AND r.currency = ?
        AND (p.kind <> 'subscription_plan' OR EXISTS (SELECT 1 FROM subscription_plans s WHERE s.product_id = p.product_id AND s.state = 'active'))
        AND (p.app_id IS NULL OR a.status = 'active')
        AND (${productId === null ? 'COALESCE(c.listing_visible,1) = 1' : 'p.product_id = ? AND COALESCE(c.detail_visible,1) = 1'})
      ORDER BY COALESCE(c.listing_position,0), p.name, r.price_code
    `).bind(account, mode, checkoutCurrency, ...(productId === null ? [] : [productId])).all();
    if (productId !== null) {
      const first = results[0];
      if (!first) return Response.json({ code: 'catalog_product_not_found' }, { status: 404, headers });
      const detail = presentation(first).detail;
      return Response.json({ product_id: first.product_id, title: detail.title || first.name, summary: detail.summary || first.description || '',
        body: detail.body, images: detail.images, image_ratios: detail.images.map((_, i) => detail.image_ratios?.[i] ?? '16:9'), features: detail.features, offers: results.map(publicOffer) }, { headers });
    }
    const items = results.map(row => {
      const { revision, listing, detail } = presentation(row);
      const offer = publicOffer(row);
      return revision ? { ...offer, name: listing.title || offer.name, description: listing.summary || offer.description,
        listing_image_url: listing.image_url, listing_image_ratio: listing.image_ratio ?? '16:9', listing_badge: listing.badge, detail_available: detail.visible } : offer;
    });
    // The AI credit top-up (customer-chosen amount) is offered next to the products while the owner has it on.
    return Response.json({ items, topup: await topupOffer(env) }, { headers });
  } catch {
    return Response.json({ code: 'catalog_unavailable' }, { status: 503, headers });
  }
}

// Custom products list what they include (the saved gift's contents; expiries as dates or days after purchase).
function publicOffer({ revision: _, listing_json: _listing, detail_json: _detail, includes_json: includes, plan_group: group, ...plain }) {
  // Subscription plans say which group they belong to (an App's plan, a platform AI tier or a storage plan).
  const offer = group ? { ...plain, plan_group: group } : plain;
  if (!includes) return offer;
  const parts = JSON.parse(includes).map(({ kind, app_ids, units, bytes, count, reset_kind, quantity, meter_code, expires_at, expires_in_days }) =>
    ({ kind, app_ids, units, bytes, count, reset_kind, quantity, meter_code, expires_at, expires_in_days }));
  return { ...offer, app_id: null, includes: parts };
}
