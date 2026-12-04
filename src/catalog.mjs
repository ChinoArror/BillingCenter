const headers = { 'cache-control': 'no-store' };

export async function readCatalog(env) {
  const { DB: db, STRIPE_ACCOUNT_ID: account, STRIPE_WEBHOOK_MODE: mode } = env;
  if (!db || !/^acct_[A-Za-z0-9]+$/.test(account ?? '') || !['live', 'test'].includes(mode)) {
    return Response.json({ code: 'catalog_unavailable' }, { status: 503, headers });
  }
  try {
    const { results } = await db.prepare(`
      SELECT r.price_code AS id, p.product_id, p.name, p.description, p.kind, p.app_id,
             a.access_model, r.price_code, r.currency, r.unit_amount, r.billing_interval
      FROM prices r
      JOIN products p ON p.product_id = r.product_id AND p.generation = r.product_generation
        AND p.stripe_account = r.stripe_account AND p.stripe_mode = r.stripe_mode
      LEFT JOIN registered_apps a ON a.app_id = p.app_id
      WHERE r.active = 1 AND p.state = 'live' AND r.stripe_account = ? AND r.stripe_mode = ?
        AND (p.app_id IS NULL OR a.status = 'active')
      ORDER BY p.name, r.price_code
    `).bind(account, mode).all();
    return Response.json({ items: results }, { headers });
  } catch {
    return Response.json({ code: 'catalog_unavailable' }, { status: 503, headers });
  }
}
