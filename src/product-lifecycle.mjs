// Default lifetime price, durable lifetime product provisioning and product retirement
// (V2.4 §3.2, §3.2.1, §3.3, §3.3.1). Billing is the sole Product/Price authority; Stripe is a
// projection. Every external side effect is preceded by a durable command row and uses a
// stable idempotency key; uncertain outcomes stop for reconciliation instead of blind replay.
import { apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { requireRecentLogin, requireScope } from './operations.mjs';
import { checkoutCurrency } from './stripe/currency.mjs';
import { stripeClient } from './stripe/adapter.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const RECOVERY_SECONDS = 15 * 86400;
const IDEMPOTENCY_WINDOW = 23 * 3600;
const productPattern = /^[A-Za-z0-9_-]{1,128}$/;
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
const epoch = () => Math.floor(Date.now() / 1000);

async function audit(env, actor, action, target, reason, detail) {
  await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, null, target, reason, detail ? JSON.stringify(detail) : null).run();
}

export async function currentDefaultPrice(env) {
  return env.DB.prepare('SELECT * FROM default_lifetime_prices ORDER BY version DESC LIMIT 1').bind().first();
}

async function currentOverride(env, appId) {
  const row = await env.DB.prepare('SELECT * FROM app_lifetime_price_overrides WHERE app_id=? ORDER BY version DESC LIMIT 1').bind(appId).first();
  return row?.unit_amount ? row : null;
}

// The price a lifetime product is provisioned at: the App override when one is set, otherwise the
// platform default. Changing either never edits existing prices; it applies on the next provisioning.
export async function effectiveLifetimePrice(env, appId) {
  const override = await currentOverride(env, appId);
  if (override) return { ref: `override:${appId}:v${override.version}`, source: 'override', version: override.version,
    currency: override.currency, unit_amount: override.unit_amount, tax_behavior: override.tax_behavior };
  const price = await currentDefaultPrice(env);
  return price ? { ref: `default:v${price.version}`, source: 'default', version: price.version, currency: price.currency,
    unit_amount: price.unit_amount, tax_behavior: price.tax_behavior } : null;
}

async function lifetimeOverrides(request, env, principal) {
  if (request.method === 'GET') {
    const { results } = await env.DB.prepare(`SELECT o.* FROM app_lifetime_price_overrides o WHERE o.version =
      (SELECT MAX(version) FROM app_lifetime_price_overrides i WHERE i.app_id=o.app_id) ORDER BY o.app_id`).bind().all();
    return json({ items: results.filter(row => row.unit_amount !== null), default_price: await currentDefaultPrice(env), checkout_currency: checkoutCurrency,
      latest_versions: Object.fromEntries(results.map(row => [row.app_id, row.version])) });
  }
  const body = await readJsonBody(request, 2048);
  const written = await writeOverride(env, body, principal.userUuid, false);
  return written.error ? apiError(written.error, written.status) : json(written, 201);
}

// Shared by the Billing admin and the Auth Center conversion wizard (internal registry).
// createPaused lets the wizard price an App before its first conversion: the paused row exposes no sale.
async function writeOverride(env, body, actor, createPaused) {
  const clearing = body?.unit_amount === null;
  if (!body || typeof body.app_id !== 'string' || !productPattern.test(body.app_id) || !validReason(body.reason)
      || !Number.isSafeInteger(body.expected_version) || body.expected_version < 0
      || (!clearing && (body.currency !== checkoutCurrency || !Number.isSafeInteger(body.unit_amount) || body.unit_amount <= 0
        || body.unit_amount > 100_000_000 || !['unspecified','inclusive','exclusive'].includes(body.tax_behavior)))) {
    return { error: 'invalid_lifetime_override', status: 400 };
  }
  if (body.app_id === 'billing') return { error: 'app_not_found', status: 404 };
  if (createPaused) await env.DB.prepare(`INSERT INTO registered_apps(app_id,registry_version,access_model,status)
    VALUES (?,0,'lifetime','paused') ON CONFLICT(app_id) DO NOTHING`).bind(body.app_id).run();
  const app = await env.DB.prepare("SELECT access_model FROM registered_apps WHERE app_id=? AND app_id<>'billing'").bind(body.app_id).first();
  if (!app) return { error: 'app_not_found', status: 404 };
  const latest = await env.DB.prepare('SELECT MAX(version) AS v FROM app_lifetime_price_overrides WHERE app_id=?').bind(body.app_id).first();
  if ((latest?.v ?? 0) !== body.expected_version) return { error: 'lifetime_override_version_conflict', status: 409 };
  const version = body.expected_version + 1;
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO app_lifetime_price_overrides (app_id,version,currency,unit_amount,tax_behavior,created_by,reason) VALUES (?,?,?,?,?,?,?)`)
        .bind(body.app_id, version, clearing ? null : body.currency, clearing ? null : body.unit_amount, clearing ? null : body.tax_behavior,
          actor, body.reason.trim()),
      env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,target,reason,detail_json) VALUES (?,?,?,?,?,?)')
        .bind(crypto.randomUUID(), actor, clearing ? 'catalog.lifetime_override_clear' : 'catalog.lifetime_override', body.app_id,
          body.reason.trim(), JSON.stringify({ version, currency: body.currency ?? null, unit_amount: body.unit_amount, tax_behavior: body.tax_behavior ?? null })),
    ]);
  } catch { return { error: 'lifetime_override_version_conflict', status: 409 }; }
  return { app_id: body.app_id, version, effective: await effectiveLifetimePrice(env, body.app_id) };
}

const pricingActor = value => typeof value === 'string' && /^[A-Za-z0-9_.:@-]{1,120}$/.test(value) ? 'auth-admin:' + value : null;

// Pricing view and actions for the Auth Center App conversion wizard (service binding only).
// read: platform default, App override, effective lifetime price, subscription plans, lifetime product state.
// set_override: same validation as the Billing admin. provision: create the Stripe Product/Price for
// the lifetime product (no charge is made). Prices are never invented here: only stored values are used.
export async function appPricingInternal(env, input) {
  if (!input || typeof input.app_id !== 'string' || !productPattern.test(input.app_id) || input.app_id === 'billing')
    return { error: 'invalid_app_registry', status: 400 };
  const appId = input.app_id;
  if (input.action === 'set_override') {
    const actor = pricingActor(input.actor);
    if (!actor) return { error: 'invalid_actor', status: 400 };
    return writeOverride(env, input, actor, true);
  }
  if (input.action === 'provision') {
    const actor = pricingActor(input.actor);
    if (!actor || !validReason(input.reason)) return { error: 'reason_required', status: 400 };
    const product = await env.DB.prepare("SELECT product_id FROM products WHERE app_id=? AND kind='lifetime_access' ORDER BY generation DESC LIMIT 1").bind(appId).first();
    if (!product) return { error: 'lifetime_product_not_found', status: 404 };
    const result = await provisionLifetime(env, product.product_id, actor);
    await audit(env, actor, 'catalog.provision', product.product_id, input.reason.trim(), { result: result.state ?? result.error, via: 'auth_conversion_wizard' });
    return result.error ? result : { product_id: product.product_id, ...result };
  }
  if (input.action !== 'read') return { error: 'invalid_action', status: 400 };
  const [app, latest, product, plans, defaults] = await Promise.all([
    env.DB.prepare('SELECT access_model,status,registry_version FROM registered_apps WHERE app_id=?').bind(appId).first(),
    env.DB.prepare('SELECT MAX(version) AS v FROM app_lifetime_price_overrides WHERE app_id=?').bind(appId).first(),
    env.DB.prepare(`SELECT p.product_id,p.state,p.generation,p.stripe_product_id IS NOT NULL AS in_stripe,
        (SELECT json_object('currency',r.currency,'unit_amount',r.unit_amount,'pricing_ref',r.pricing_ref) FROM prices r WHERE r.product_id=p.product_id AND r.active=1) AS active_price,
        (SELECT state FROM catalog_commands c WHERE c.product_id=p.product_id AND c.command='provision_lifetime' ORDER BY c.updated_at DESC LIMIT 1) AS provisioning_state
      FROM products p WHERE p.app_id=? AND p.kind='lifetime_access' ORDER BY p.generation DESC LIMIT 1`).bind(appId).first(),
    env.DB.prepare(`SELECT p.plan_id,p.name,p.state,p.version,
        (SELECT json_group_array(json_object('interval',x.interval,'currency',x.currency,'unit_amount',x.unit_amount,'tax_behavior',x.tax_behavior))
          FROM subscription_plan_prices x WHERE x.plan_id=p.plan_id AND x.enabled=1
            AND x.version=(SELECT MAX(version) FROM subscription_plan_prices y WHERE y.plan_id=x.plan_id AND y.interval=x.interval)) AS prices
      FROM subscription_plans p WHERE p.app_id=? AND p.state<>'retired' ORDER BY p.position,p.plan_code LIMIT 20`).bind(appId).all(),
    currentDefaultPrice(env),
  ]);
  const override = await currentOverride(env, appId);
  return {
    app_id: appId, checkout_currency: checkoutCurrency, registered: !!app && app.registry_version > 0, access_model: app?.access_model ?? null,
    default_price: defaults ? { version: defaults.version, currency: defaults.currency, unit_amount: defaults.unit_amount, tax_behavior: defaults.tax_behavior } : null,
    override: override ? { version: override.version, currency: override.currency, unit_amount: override.unit_amount, tax_behavior: override.tax_behavior, reason: override.reason } : null,
    override_version: latest?.v ?? 0, effective: await effectiveLifetimePrice(env, appId),
    lifetime_product: product ? { product_id: product.product_id, state: product.state, in_stripe: product.in_stripe === 1,
      active_price: product.active_price ? JSON.parse(product.active_price) : null, provisioning_state: product.provisioning_state ?? null } : null,
    subscription_plans: plans.results.map(plan => ({ plan_id: plan.plan_id, name: plan.name, state: plan.state, version: plan.version, prices: JSON.parse(plan.prices || '[]') })),
    stripe_configured: !!stripeClient(env), auto_provision: env.CATALOG_AUTO_PROVISION === 'true',
  };
}

async function setSale(env, productId, principal, reason, enabled) {
  if (typeof enabled !== 'boolean') return apiError('invalid_request', 400);
  const product = await env.DB.prepare('SELECT product_id FROM products WHERE product_id=?').bind(productId).first();
  if (!product) return apiError('product_not_found', 404);
  await env.DB.batch([
    env.DB.prepare('UPDATE products SET sale_enabled=? WHERE product_id=?').bind(Number(enabled), productId),
    env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,target,reason,detail_json) VALUES (?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), principal.userUuid, enabled ? 'catalog.sale_on' : 'catalog.sale_off', productId, reason, null),
  ]);
  // Hidden products keep existing open Checkout sessions out of reach as well.
  if (!enabled) {
    const now = epoch();
    const stripe = stripeClient(env);
    const { results } = await env.DB.prepare("SELECT order_id,stripe_session_id FROM orders WHERE product_id=? AND checkout_state='open'").bind(productId).all();
    for (const order of results) {
      await env.DB.prepare("UPDATE orders SET checkout_state='held', checkout_url=NULL, updated_at=? WHERE order_id=? AND checkout_state='open'").bind(now, order.order_id).run();
      if (stripe && order.stripe_session_id) { try { await stripe.expireSession(order.stripe_session_id); } catch { /* reconciled later */ } }
    }
  }
  return json({ product_id: productId, sale_enabled: enabled });
}

async function defaultPrice(request, env, principal) {
  if (request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM default_lifetime_prices ORDER BY version DESC LIMIT 20').bind().all();
    return json({ current: results[0] ?? null, history: results, checkout_currency: checkoutCurrency });
  }
  const body = await readJsonBody(request, 2048);
  if (!body || body.currency !== checkoutCurrency || !Number.isSafeInteger(body.unit_amount) || body.unit_amount <= 0
      || body.unit_amount > 100_000_000 || !['unspecified','inclusive','exclusive'].includes(body.tax_behavior)
      || !validReason(body.reason) || !Number.isSafeInteger(body.expected_version) || body.expected_version < 0) {
    return apiError('invalid_default_price', 400);
  }
  const current = await currentDefaultPrice(env);
  if ((current?.version ?? 0) !== body.expected_version) return apiError('default_price_version_conflict', 409);
  const version = body.expected_version + 1;
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO default_lifetime_prices (version,currency,unit_amount,tax_behavior,created_by,reason) VALUES (?,?,?,?,?,?)`)
        .bind(version, body.currency, body.unit_amount, body.tax_behavior, principal.userUuid, body.reason.trim()),
      env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,target,reason,detail_json) VALUES (?,?,?,?,?,?)')
        .bind(crypto.randomUUID(), principal.userUuid, 'catalog.default_price', 'v' + version, body.reason.trim(),
          JSON.stringify({ currency: body.currency, unit_amount: body.unit_amount, tax_behavior: body.tax_behavior })),
    ]);
  } catch { return apiError('default_price_version_conflict', 409); }
  return json(await currentDefaultPrice(env), 201);
}

async function lifecycleList(env) {
  const { results } = await env.DB.prepare(`SELECT p.product_id,p.app_id,p.name,p.kind,p.generation,p.state,p.stripe_product_id,p.sale_enabled,
      (SELECT json_object('price_code',r.price_code,'version',r.version,'currency',r.currency,'unit_amount',r.unit_amount,'pricing_ref',r.pricing_ref)
        FROM prices r WHERE r.product_id=p.product_id AND r.active=1) AS active_price,
      j.retire_after, j.state AS retirement_state, j.reason AS retirement_reason,
      (SELECT state FROM catalog_commands c WHERE c.product_id=p.product_id AND c.command='provision_lifetime'
        ORDER BY c.updated_at DESC LIMIT 1) AS provisioning_state
    FROM products p LEFT JOIN product_retirement_jobs j ON j.product_id=p.product_id AND j.generation=p.generation
    WHERE p.kind='lifetime_access' ORDER BY p.app_id,p.product_id LIMIT 300`).bind().all();
  const items = [];
  for (const row of results) {
    const effective = row.app_id ? await effectiveLifetimePrice(env, row.app_id) : null;
    items.push({ ...row, sale_enabled: row.sale_enabled === 1, active_price: row.active_price ? JSON.parse(row.active_price) : null, effective_price: effective });
  }
  return json({ items, default_price: await currentDefaultPrice(env) });
}

// Provisions (or resumes provisioning of) the Stripe Product and one-time Price for a lifetime
// product. Recovery fills only missing steps; a lost response outside the idempotency window
// is resolved through metadata search, and absence of a search hit is not treated as proof.
export async function provisionLifetime(env, productId, operator) {
  const product = await env.DB.prepare(`SELECT p.*, a.status AS app_status, a.access_model FROM products p
    JOIN registered_apps a ON a.app_id=p.app_id WHERE p.product_id=?`).bind(productId).first();
  if (!product || product.kind !== 'lifetime_access') return { error: 'lifetime_product_not_found', status: 404 };
  if (product.app_status !== 'active' || product.access_model !== 'lifetime') return { error: 'app_not_lifetime', status: 409 };
  if (!['draft','live'].includes(product.state)) return { error: 'product_not_provisionable', status: 409 };
  const price = await effectiveLifetimePrice(env, product.app_id);
  const commandId = `provision:${productId}:${product.generation}`;
  await env.DB.prepare(`INSERT INTO catalog_commands (command_id,app_id,product_id,command,generation,state,detail_json)
    VALUES (?,?,?,'provision_lifetime',?,'pending',?) ON CONFLICT(command_id) DO NOTHING`)
    .bind(commandId, product.app_id, productId, product.generation, JSON.stringify({ operator })).run();
  const stripe = stripeClient(env);
  if (!price || !stripe) {
    await env.DB.prepare("UPDATE catalog_commands SET state='configuration_required', updated_at=unixepoch() WHERE command_id=? AND state<>'completed'")
      .bind(commandId).run();
    return { state: 'configuration_required', reason: !price ? 'default_price_missing' : 'stripe_not_configured' };
  }
  const command = await env.DB.prepare('SELECT * FROM catalog_commands WHERE command_id=?').bind(commandId).first();
  const detail = JSON.parse(command.detail_json ?? '{}');
  let stripeProduct = product.stripe_product_id ?? detail.stripe_product_id ?? null;
  try {
    if (!stripeProduct) {
      const dispatchedAt = detail.product_dispatched_at ?? null;
      if (dispatchedAt && epoch() - dispatchedAt > IDEMPOTENCY_WINDOW) {
        const found = await stripe.findProduct(productId, product.generation);
        if (!found) {
          await env.DB.prepare("UPDATE catalog_commands SET state='failed', detail_json=?, updated_at=unixepoch() WHERE command_id=?")
            .bind(JSON.stringify({ ...detail, reconciliation: 'manual_review_required' }), commandId).run();
          return { error: 'provisioning_reconciliation_required', status: 503 };
        }
        stripeProduct = found.id;
      } else {
        detail.product_dispatched_at = dispatchedAt ?? epoch();
        await env.DB.prepare('UPDATE catalog_commands SET detail_json=?, updated_at=unixepoch() WHERE command_id=?').bind(JSON.stringify(detail), commandId).run();
        const created = await stripe.createProduct(productId, product.generation, product.name);
        if (!/^prod_/.test(created?.id ?? '') || created.metadata?.aryuki_product_id !== productId) throw new Error('Unexpected Stripe product');
        stripeProduct = created.id;
      }
      detail.stripe_product_id = stripeProduct;
      await env.DB.prepare('UPDATE catalog_commands SET detail_json=?, updated_at=unixepoch() WHERE command_id=?').bind(JSON.stringify(detail), commandId).run();
    }
    const priceCode = 'lifetime-' + product.app_id;
    const existing = await env.DB.prepare('SELECT * FROM prices WHERE product_id=? AND product_generation=? AND active=1').bind(productId, product.generation).first();
    const existingRef = existing ? (existing.pricing_ref ?? `default:v${existing.version}`) : null;
    if (!existing || existingRef !== price.ref) {
      // Price rows are versioned per price code; the next version number is stable across retries,
      // so a retried Stripe call reuses the same idempotency key.
      const next = ((await env.DB.prepare('SELECT MAX(version) AS v FROM prices WHERE price_code=?').bind(priceCode).first())?.v ?? 0) + 1;
      const created = await stripe.createPrice(stripeProduct, productId, product.generation, next, price.currency, price.unit_amount, price.tax_behavior);
      if (!/^price_/.test(created?.id ?? '') || created.unit_amount !== price.unit_amount || created.currency !== price.currency) throw new Error('Unexpected Stripe price');
      await env.DB.batch([
        env.DB.prepare('UPDATE prices SET active=0 WHERE price_code=? AND active=1').bind(priceCode),
        env.DB.prepare(`INSERT INTO prices (price_code,version,product_id,product_generation,currency,unit_amount,billing_interval,
          stripe_account,stripe_mode,stripe_price_id,active,pricing_ref) VALUES (?,?,?,?,?,?,NULL,?,?,?,1,?)
          ON CONFLICT(price_code,version) DO UPDATE SET active=1`)
          .bind(priceCode, next, productId, product.generation, price.currency, price.unit_amount,
            env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, created.id, price.ref),
      ]);
    }
    await env.DB.batch([
      env.DB.prepare(`UPDATE products SET state='live', stripe_account=?, stripe_mode=?, stripe_product_id=? WHERE product_id=? AND state IN ('draft','live')`)
        .bind(env.STRIPE_ACCOUNT_ID, env.STRIPE_WEBHOOK_MODE, stripeProduct, productId),
      env.DB.prepare("UPDATE catalog_commands SET state='completed', updated_at=unixepoch() WHERE command_id=?").bind(commandId),
      env.DB.prepare(`UPDATE app_catalog_configuration_tasks SET state='retired', updated_at=unixepoch() WHERE app_id=? AND task_type='lifetime'`).bind(product.app_id),
    ]);
    return { state: 'completed', stripe_product_id: stripeProduct };
  } catch {
    await env.DB.prepare("UPDATE catalog_commands SET state='pending', updated_at=unixepoch() WHERE command_id=? AND state<>'completed'").bind(commandId).run();
    return { error: 'stripe_provisioning_pending', status: 503 };
  }
}

async function retire(env, productId, principal, reason) {
  const product = await env.DB.prepare('SELECT * FROM products WHERE product_id=?').bind(productId).first();
  if (!product) return apiError('product_not_found', 404);
  if (!['draft','live'].includes(product.state)) return apiError('product_not_retirable', 409);
  const now = epoch();
  const writes = [
    env.DB.prepare("UPDATE products SET state='pending_retirement' WHERE product_id=? AND state IN ('draft','live')").bind(productId),
    env.DB.prepare(`INSERT INTO product_retirement_jobs (product_id,generation,reason,operator,retired_requested_at,retire_after,state,updated_at)
      VALUES (?,?,?,?,?,?,'scheduled',?) ON CONFLICT(product_id,generation) DO UPDATE SET reason=excluded.reason,operator=excluded.operator,
      retired_requested_at=excluded.retired_requested_at,retire_after=excluded.retire_after,state='scheduled',updated_at=excluded.updated_at
      WHERE product_retirement_jobs.state='cancelled'`)
      .bind(productId, product.generation, reason, principal.userUuid, now, now + RECOVERY_SECONDS, now),
    env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,target,reason,detail_json) VALUES (?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), principal.userUuid, 'catalog.retire', productId, reason, JSON.stringify({ generation: product.generation, retire_after: now + RECOVERY_SECONDS })),
  ];
  await env.DB.batch(writes);
  // Open Checkout sessions for the product are expired so no late payable URL survives delisting.
  const stripe = stripeClient(env);
  const { results } = await env.DB.prepare(`SELECT order_id,stripe_session_id FROM orders WHERE product_id=? AND checkout_state='open'`).bind(productId).all();
  for (const order of results) {
    await env.DB.prepare("UPDATE orders SET checkout_state='held', checkout_url=NULL, updated_at=? WHERE order_id=? AND checkout_state='open'").bind(now, order.order_id).run();
    if (stripe && order.stripe_session_id) { try { await stripe.expireSession(order.stripe_session_id); } catch { /* Checkout reconciliation retries. */ } }
  }
  return json({ product_id: productId, state: 'pending_retirement', retire_after: new Date((now + RECOVERY_SECONDS) * 1000).toISOString(),
    held_checkouts: results.length });
}

async function restore(env, productId, principal, reason) {
  const product = await env.DB.prepare('SELECT * FROM products WHERE product_id=?').bind(productId).first();
  if (!product) return apiError('product_not_found', 404);
  if (product.state !== 'pending_retirement') return apiError('product_not_restorable', 409);
  const job = await env.DB.prepare('SELECT * FROM product_retirement_jobs WHERE product_id=? AND generation=?').bind(productId, product.generation).first();
  // Restoration only wins against a job that has not started its external effect.
  const cancelled = await env.DB.prepare(`UPDATE product_retirement_jobs SET state='cancelled', updated_at=unixepoch()
    WHERE product_id=? AND generation=? AND state='scheduled' AND (lease_until IS NULL OR lease_until < unixepoch()) RETURNING product_id`)
    .bind(productId, product.generation).first();
  if (!cancelled) return apiError(job?.state === 'executing' || job?.state === 'unknown' ? 'retirement_in_progress' : 'product_not_restorable', 409);
  const target = product.stripe_product_id ? 'live' : 'draft';
  await env.DB.batch([
    env.DB.prepare("UPDATE products SET state=? WHERE product_id=? AND state='pending_retirement'").bind(target, productId),
    env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,target,reason,detail_json) VALUES (?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), principal.userUuid, 'catalog.restore', productId, reason, JSON.stringify({ generation: product.generation })),
  ]);
  return json({ product_id: productId, state: target });
}

// Cron: archive the Stripe Product and its Prices once the recovery window has elapsed.
export async function runRetirementJobs(env, limit = 5) {
  const stripe = stripeClient(env);
  const now = epoch();
  const { results } = await env.DB.prepare(`SELECT * FROM product_retirement_jobs WHERE state IN ('scheduled','unknown','executing')
    AND retire_after <= ? AND (lease_until IS NULL OR lease_until < ?) ORDER BY retire_after LIMIT ?`).bind(now, now, limit).all();
  for (const job of results) {
    const lease = crypto.randomUUID();
    const claimed = await env.DB.prepare(`UPDATE product_retirement_jobs SET state='executing', lease_id=?, lease_until=?, updated_at=?
      WHERE product_id=? AND generation=? AND state=? AND (lease_until IS NULL OR lease_until < ?) RETURNING product_id`)
      .bind(lease, now + 300, now, job.product_id, job.generation, job.state, now).first();
    if (!claimed) continue;
    const product = await env.DB.prepare('SELECT * FROM products WHERE product_id=? AND generation=?').bind(job.product_id, job.generation).first();
    if (!product || product.state !== 'pending_retirement') {
      await env.DB.prepare("UPDATE product_retirement_jobs SET state='cancelled', lease_id=NULL, lease_until=NULL WHERE product_id=? AND generation=? AND lease_id=?")
        .bind(job.product_id, job.generation, lease).run();
      continue;
    }
    try {
      await env.DB.prepare("UPDATE products SET state='retirement_executing' WHERE product_id=? AND state='pending_retirement'").bind(product.product_id).run();
      if (product.stripe_product_id) {
        if (!stripe) throw new Error('Stripe unavailable');
        for (const price of await stripe.listProductPrices(product.stripe_product_id)) {
          if (price.active) await stripe.archivePrice(price.id);
        }
        await stripe.archiveProduct(product.stripe_product_id);
      }
      await env.DB.batch([
        env.DB.prepare('UPDATE prices SET active=0 WHERE product_id=?').bind(product.product_id),
        env.DB.prepare("UPDATE products SET state='archived' WHERE product_id=?").bind(product.product_id),
        env.DB.prepare("UPDATE product_retirement_jobs SET state='archived', lease_id=NULL, lease_until=NULL, last_error=NULL, updated_at=? WHERE product_id=? AND generation=? AND lease_id=?")
          .bind(epoch(), job.product_id, job.generation, lease),
      ]);
    } catch (error) {
      await env.DB.batch([
        env.DB.prepare("UPDATE products SET state='retirement_unknown' WHERE product_id=? AND state='retirement_executing'").bind(product.product_id),
        env.DB.prepare("UPDATE product_retirement_jobs SET state='unknown', lease_id=NULL, lease_until=NULL, last_error=?, updated_at=? WHERE product_id=? AND generation=? AND lease_id=?")
          .bind(String(error?.message ?? 'retirement_failed').slice(0, 120), epoch(), job.product_id, job.generation, lease),
      ]);
    }
  }
}

// Cron: resume provisioning commands that are pending and whose default price now exists.
export async function resumeProvisioning(env, limit = 5) {
  if (env.CATALOG_AUTO_PROVISION !== 'true' || !stripeClient(env)) return;
  const { results } = await env.DB.prepare(`SELECT p.product_id FROM products p JOIN registered_apps a ON a.app_id=p.app_id
    WHERE p.kind='lifetime_access' AND p.state='draft' AND a.status='active' AND a.access_model='lifetime' LIMIT ?`).bind(limit).all();
  for (const row of results) { try { await provisionLifetime(env, row.product_id, 'system'); } catch { /* Next scan. */ } }
}

export async function productLifecycleAdmin(path, request, env, ingress) {
  const action = /^\/v1\/admin\/catalog\/lifecycle(?:\/([A-Za-z0-9_-]{1,128})\/(provision|retire|restore|sale))?$/.exec(path);
  if (path !== '/v1/admin/catalog/default-price' && path !== '/v1/admin/catalog/lifetime-overrides' && !action) return null;
  try {
    const writing = request.method !== 'GET';
    if (path === '/v1/admin/catalog/lifetime-overrides') {
      if (!['GET','POST'].includes(request.method)) return apiError('method_not_allowed', 405);
      const principal = await requireScope(request, env, ingress, writing ? 'owner' : 'catalog:write');
      if (principal instanceof Response) return principal;
      if (writing) { const stale = requireRecentLogin(principal); if (stale) return stale; }
      return await lifetimeOverrides(request, env, principal);
    }
    if (path === '/v1/admin/catalog/default-price') {
      if (!['GET','POST'].includes(request.method)) return apiError('method_not_allowed', 405);
      // Price changes are commercial decisions: owner only.
      const principal = await requireScope(request, env, ingress, writing ? 'owner' : 'catalog:write');
      if (principal instanceof Response) return principal;
      if (writing) { const stale = requireRecentLogin(principal); if (stale) return stale; }
      return await defaultPrice(request, env, principal);
    }
    if (!action[1]) {
      if (request.method !== 'GET') return apiError('method_not_allowed', 405);
      const principal = await requireScope(request, env, ingress, 'catalog:write');
      if (principal instanceof Response) return principal;
      return await lifecycleList(env);
    }
    if (request.method !== 'POST') return apiError('method_not_allowed', 405);
    const principal = await requireScope(request, env, ingress, 'catalog:write');
    if (principal instanceof Response) return principal;
    const body = await readJsonBody(request, 2048);
    if (!validReason(body?.reason)) return apiError('reason_required', 400);
    const productId = action[1];
    if (!productPattern.test(productId)) return apiError('product_not_found', 404);
    if (action[2] === 'retire') return await retire(env, productId, principal, body.reason.trim());
    if (action[2] === 'restore') return await restore(env, productId, principal, body.reason.trim());
    if (action[2] === 'sale') return await setSale(env, productId, principal, body.reason.trim(), body.enabled);
    const result = await provisionLifetime(env, productId, principal.userUuid);
    await audit(env, principal.userUuid, 'catalog.provision', productId, body.reason.trim(), { result: result.state ?? result.error });
    return result.error ? apiError(result.error, result.status) : json({ product_id: productId, ...result });
  } catch { return apiError('catalog_lifecycle_unavailable', 503); }
}
