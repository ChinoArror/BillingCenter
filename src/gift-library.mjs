// Saved gifts ("what to give", versioned) and sending a gift to several people at once. Each recipient gets an
// ordinary admin gift (createGift + fulfillGift), so delivery, retries, audit and notifications are unchanged.
import { apiError, noStore } from './account-session.mjs';
import { createGift, fulfillGift, normalizeComponents } from './gifts.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: noStore });
const epoch = () => Math.floor(Date.now() / 1000);
const userPattern = /^[A-Za-z0-9_-]{1,100}$/;
const keyPattern = /^[A-Za-z0-9_.:-]{8,160}$/;
const templatePattern = /^gt_[a-f0-9]{32}$/;
const validReason = value => typeof value === 'string' && value.trim().length >= 3 && value.length <= 300;
const validName = value => typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= 80;
const expiring = ['credits', 'storage', 'reset_cards', 'meter'];

/** Turns "expires N days after it's given" into a date (end of that UTC day); a fixed date or no expiry is kept. */
export function resolveExpiry(components, now = epoch()) {
  if (!Array.isArray(components)) return components;
  return components.map(component => {
    if (!component || typeof component !== 'object' || component.expires_in_days === undefined) return component;
    const { expires_in_days: days, ...rest } = component;
    if (!Number.isSafeInteger(days) || days < 1 || days > 3650) return { ...rest, expires_at: -1 }; // rejected by validation
    const end = new Date((now + days * 86400) * 1000); end.setUTCHours(23, 59, 59, 0);
    return { ...rest, expires_at: Math.floor(end.getTime() / 1000) };
  });
}

/** Validates saved contents: same rules as a gift, with "days after it's given" allowed for expiries. */
async function validateTemplate(env, components) {
  if (!Array.isArray(components)) return { error: 'invalid_gift_components' };
  for (const component of components) {
    if (component?.expires_in_days !== undefined && component?.expires_at !== undefined && component.expires_at !== null) return { error: 'invalid_gift_expiry' };
    if (component?.expires_in_days !== undefined && !expiring.includes(component.kind)) return { error: 'invalid_gift_expiry' };
  }
  const checked = await normalizeComponents(env, resolveExpiry(components), epoch());
  if (checked.error) return checked;
  // Store what the administrator chose (relative expiries stay relative), in the engine's order.
  const order = checked.components.map(item => item.kind);
  const stored = components.map(raw => {
    const { kind } = raw; const clean = { kind };
    for (const field of ['app_ids', 'units', 'bytes', 'reset_kind', 'count', 'app_id', 'meter_code', 'quantity', 'expires_at', 'expires_in_days'])
      if (raw[field] !== undefined && raw[field] !== null) clean[field] = field === 'app_ids' ? [...new Set(raw.app_ids)].sort() : raw[field];
    return clean;
  }).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { components: stored };
}

async function audit(env, actor, action, subject, target, reason, detail) {
  await env.DB.prepare('INSERT INTO billing_admin_audit (id,actor,action,subject,target,reason,detail_json) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, subject ?? null, target ?? null, reason ?? null, detail ? JSON.stringify(detail) : null).run();
}

export async function listTemplates(env, { includeArchived = false } = {}) {
  const { results } = await env.DB.prepare(`SELECT t.template_id, t.name, t.current_version, t.state, t.created_by, t.updated_at, v.components_json,
      (SELECT count(*) FROM admin_gifts g WHERE g.template_id = t.template_id) AS delivered
    FROM gift_templates t JOIN gift_template_versions v ON v.template_id = t.template_id AND v.version = t.current_version
    WHERE ? OR t.state = 'active' ORDER BY t.state, t.updated_at DESC LIMIT 200`).bind(includeArchived ? 1 : 0).all();
  return results.map(({ components_json: components, ...row }) => ({ ...row, components: JSON.parse(components) }));
}

async function templateVersion(env, templateId, version) {
  const row = await env.DB.prepare(`SELECT t.name, t.state, v.version, v.components_json FROM gift_templates t
    JOIN gift_template_versions v ON v.template_id = t.template_id AND v.version = COALESCE(?, t.current_version) WHERE t.template_id = ?`)
    .bind(version ?? null, templateId).first();
  return row ? { name: row.name, state: row.state, version: row.version, components: JSON.parse(row.components_json) } : null;
}

/** POST /v1/admin/gift-templates: create a saved gift, or a new version of one (template_id given). */
export async function saveTemplate(env, principal, body) {
  if (!validName(body?.name)) return apiError('invalid_gift_name', 400);
  if (!validReason(body.reason)) return apiError('reason_required', 400);
  const checked = await validateTemplate(env, body.components);
  if (checked.error) return apiError(checked.error, 400);
  const contents = JSON.stringify(checked.components);
  if (body.template_id !== undefined) {
    if (!templatePattern.test(body.template_id ?? '')) return apiError('gift_template_not_found', 404);
    const current = await env.DB.prepare('SELECT current_version FROM gift_templates WHERE template_id = ?').bind(body.template_id).first();
    if (!current) return apiError('gift_template_not_found', 404);
    if (body.version !== current.current_version) return apiError('gift_template_changed', 409);
    const version = current.current_version + 1;
    const results = await env.DB.batch([
      env.DB.prepare(`UPDATE gift_templates SET name = ?, current_version = ?, state = 'active', updated_at = unixepoch()
        WHERE template_id = ? AND current_version = ?`).bind(body.name.trim(), version, body.template_id, current.current_version),
      env.DB.prepare(`INSERT INTO gift_template_versions (template_id, version, components_json, created_by)
        SELECT ?, ?, ?, ? WHERE changes() = 1`).bind(body.template_id, version, contents, principal.userUuid),
    ]);
    if (!results[1].meta?.changes) return apiError('gift_template_changed', 409);
    await audit(env, principal.userUuid, 'gift_template.update', null, body.template_id, body.reason.trim(), { version });
    return json({ template_id: body.template_id, version });
  }
  const templateId = 'gt_' + crypto.randomUUID().replaceAll('-', '');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO gift_templates (template_id, name, current_version, created_by) VALUES (?, ?, 1, ?)').bind(templateId, body.name.trim(), principal.userUuid),
    env.DB.prepare('INSERT INTO gift_template_versions (template_id, version, components_json, created_by) VALUES (?, 1, ?, ?)').bind(templateId, contents, principal.userUuid),
  ]);
  await audit(env, principal.userUuid, 'gift_template.create', null, templateId, body.reason.trim(), { version: 1 });
  return json({ template_id: templateId, version: 1 }, 201);
}

/** POST /v1/admin/gift-templates/<id>/archive|restore */
export async function setTemplateState(env, principal, templateId, action, body) {
  if (!validReason(body?.reason)) return apiError('reason_required', 400);
  const state = action === 'archive' ? 'archived' : 'active';
  const row = await env.DB.prepare('UPDATE gift_templates SET state = ?, updated_at = unixepoch() WHERE template_id = ? RETURNING template_id').bind(state, templateId).first();
  if (!row) return apiError('gift_template_not_found', 404);
  await audit(env, principal.userUuid, 'gift_template.' + action, null, templateId, body.reason.trim());
  return json({ template_id: templateId, state });
}

/**
 * POST /v1/admin/gifts/send: give the same gift to 1–100 people. Contents come from a saved gift (template_id, optional
 * version) or are given inline. preview: true validates and returns what each person would receive, without sending.
 * send_key makes the whole send idempotent; each recipient's gift is keyed by send_key + person.
 */
export async function sendGift(env, principal, body) {
  const recipients = Array.isArray(body?.recipients) ? [...new Set(body.recipients)] : [];
  if (!recipients.length || recipients.length > 100 || !recipients.every(id => typeof id === 'string' && userPattern.test(id) && id !== 'admin')) return apiError('invalid_recipients', 400);
  if (typeof body.send_key !== 'string' || !keyPattern.test(body.send_key)) return apiError('invalid_command_key', 400);
  if (body.preview !== true && !validReason(body.reason)) return apiError('reason_required', 400);
  let template = null;
  let raw = body.components;
  if (body.template_id !== undefined) {
    if (!templatePattern.test(body.template_id ?? '')) return apiError('gift_template_not_found', 404);
    template = await templateVersion(env, body.template_id, Number.isSafeInteger(body.template_version) ? body.template_version : null);
    if (!template) return apiError('gift_template_not_found', 404);
    if (template.state !== 'active') return apiError('gift_template_archived', 409);
    raw = template.components;
  }
  const normalized = await normalizeComponents(env, resolveExpiry(raw), epoch());
  if (normalized.error) return apiError(normalized.error, 400);
  if (body.preview === true) return json({ preview: true, recipients, components: normalized.components, template: template ? { name: template.name, version: template.version } : null });

  const existing = await env.DB.prepare('SELECT send_id FROM gift_sends WHERE send_key = ?').bind(body.send_key).first();
  const sendId = existing?.send_id ?? 'send_' + crypto.randomUUID().replaceAll('-', '');
  if (!existing) {
    await env.DB.prepare(`INSERT INTO gift_sends (send_id, send_key, template_id, template_version, operator, reason, recipient_count)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(send_key) DO NOTHING`).bind(sendId, body.send_key, body.template_id ?? null, template?.version ?? null,
      principal.userUuid, body.reason.trim(), recipients.length).run();
  }
  const results = [];
  for (const target of recipients) {
    try {
      const created = await createGift(env, { commandKey: body.send_key + ':' + target, targetUuid: target, operator: principal.userUuid,
        reason: body.reason.trim(), components: normalized.components,
        meta: { templateId: body.template_id ?? null, templateVersion: template?.version ?? null, sendId } });
      if (created.conflict) { results.push({ user_uuid: target, state: 'conflict' }); continue; }
      const gift = await fulfillGift(env, created.giftId);
      results.push({ user_uuid: target, gift_id: created.giftId, state: gift?.state ?? 'pending' });
    } catch { results.push({ user_uuid: target, state: 'pending' }); }
  }
  const delivered = results.filter(item => item.state === 'fulfilled').length;
  return json({ send_id: sendId, delivered, total: recipients.length, results }, existing ? 200 : 201);
}
