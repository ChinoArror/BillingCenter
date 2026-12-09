import { apiError, noStore } from './account-session.mjs';
import { requireBillingAdmin } from './admin.mjs';
import { readJsonBody } from './json-body.mjs';

export const publicMediaPath = /^\/catalog-media\/([a-f0-9-]{36}\.(?:png|jpe?g|webp|gif))$/u;
export const catalogProductId = /^[A-Za-z0-9_-]{1,128}$/u;
export const catalogPage = /^\/products\/[A-Za-z0-9_-]{1,128}$/u;
const productPath = /^\/v1\/admin\/catalog\/products(?:\/([A-Za-z0-9_-]{1,128}))?$/u;
const uploadPath = '/v1/admin/catalog/media';
const limit = 3 * 1024 * 1024;
const json = value => Response.json(value, { headers: noStore });

export function presentation(row) {
  const listing = row.listing_json ? JSON.parse(row.listing_json) : {};
  const detail = row.detail_json ? JSON.parse(row.detail_json) : {};
  return { revision: row.revision ?? 0,
    listing: { visible: true, title: '', summary: '', image_url: '', image_ratio: '16:9', badge: '', position: 0, ...listing },
    detail: { visible: true, title: '', summary: '', body: '', images: [], image_ratios: [], features: [], ...detail } };
}

function text(value, size) {
  if (typeof value !== 'string' || value.length > size || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw new Error('Invalid presentation text');
  return value.trim();
}

// Aspect ratios an administrator can choose for the card image and each gallery image.
export const imageRatios = ['1:1', '4:3', '3:2', '16:9', '21:9', '9:16'];
const ratio = value => (value === undefined || value === null || value === '' ? '16:9' : imageRatios.includes(value) ? value : (() => { throw new Error('Invalid image ratio'); })());

function media(value) {
  if (value === '' || (typeof value === 'string' && publicMediaPath.test(value))) return value;
  throw new Error('Invalid presentation media');
}

// Gallery images with one ratio each (image_ratios runs parallel to images; older content has no ratios).
function galleryOf(detail) {
  if (detail.image_ratios !== undefined && (!Array.isArray(detail.image_ratios) || detail.image_ratios.length > 8)) throw new Error('Invalid image ratios');
  const items = detail.images.map((url, index) => ({ url: media(url), ratio: ratio(detail.image_ratios?.[index]) })).filter(item => item.url);
  return { images: items.map(item => item.url), image_ratios: items.map(item => item.ratio) };
}

function content(body) {
  const { revision, listing, detail } = body ?? {};
  if (!Number.isSafeInteger(revision) || revision < 0 || typeof listing?.visible !== 'boolean'
      || typeof detail?.visible !== 'boolean' || !Number.isInteger(listing.position) || Math.abs(listing.position) > 100000
      || !Array.isArray(detail.images) || detail.images.length > 8 || !Array.isArray(detail.features) || detail.features.length > 16) return null;
  try {
    return { revision, listing: { visible: listing.visible, title: text(listing.title, 120), summary: text(listing.summary, 320),
      image_url: media(listing.image_url), image_ratio: ratio(listing.image_ratio), badge: text(listing.badge, 40), position: listing.position },
    detail: { visible: detail.visible, title: text(detail.title, 160), summary: text(detail.summary, 640), body: text(detail.body, 12000),
      ...galleryOf(detail), features: detail.features.map(value => text(value, 240)).filter(Boolean) } };
  } catch { return null; }
}

async function list(env) {
  const { results } = await env.DB.prepare(`SELECT p.product_id, p.name, p.state, c.revision, c.listing_json, c.detail_json
    FROM products p LEFT JOIN catalog_presentations c ON c.product_id = p.product_id
    WHERE p.stripe_account IS NULL OR (p.stripe_account = ? AND p.stripe_mode = ?) ORDER BY p.name, p.product_id LIMIT 300`)
    .bind(env.STRIPE_ACCOUNT_ID ?? '', env.STRIPE_WEBHOOK_MODE ?? '').all();
  return json({ items: results.map(({ product_id, name, state, ...row }) => ({ product_id, name, state, presentation: presentation(row) })) });
}

async function save(request, env, productId, userUuid) {
  const value = content(await readJsonBody(request, 64000));
  if (!value) return apiError('invalid_catalog_presentation', 400);
  const { revision, listing, detail } = value;
  const product = await env.DB.prepare(`SELECT 1 AS found FROM products WHERE product_id = ? AND (
    stripe_account IS NULL OR (stripe_account = ? AND stripe_mode = ?))`)
    .bind(productId, env.STRIPE_ACCOUNT_ID ?? '', env.STRIPE_WEBHOOK_MODE ?? '').first();
  if (!product) return apiError('catalog_product_not_found', 404);
  const row = await env.DB.prepare(`INSERT INTO catalog_presentations
    (product_id,revision,listing_visible,listing_position,listing_json,detail_visible,detail_json,updated_by)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ? = 0 OR EXISTS (SELECT 1 FROM catalog_presentations WHERE product_id = ?)
    ON CONFLICT(product_id) DO UPDATE SET revision = excluded.revision, listing_visible = excluded.listing_visible,
      listing_position = excluded.listing_position, listing_json = excluded.listing_json, detail_visible = excluded.detail_visible,
      detail_json = excluded.detail_json, updated_by = excluded.updated_by, updated_at = unixepoch()
    WHERE catalog_presentations.revision = ? RETURNING revision`)
    .bind(productId, revision + 1, Number(listing.visible), listing.position, JSON.stringify(listing), Number(detail.visible),
      JSON.stringify(detail), userUuid, revision, productId, revision).first();
  return row ? json({ revision: row.revision, listing, detail }) : apiError('catalog_revision_conflict', 409);
}

const types = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp', 'image/gif': 'gif' };

function imageMatches(bytes, type) {
  if (bytes.length < 16) return false;
  const tag = (start, count) => String.fromCharCode(...bytes.subarray(start, start + count));
  if (type === 'image/png') return [137,80,78,71,13,10,26,10].every((byte, i) => bytes[i] === byte) && tag(12, 4) === 'IHDR';
  if (type === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (type === 'image/webp') return tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP';
  return ['GIF87a', 'GIF89a'].includes(tag(0, 6));
}

async function upload(request, env) {
  const type = request.headers.get('content-type')?.trim().toLowerCase();
  if (!Object.hasOwn(types, type ?? '') || !request.body || Number(request.headers.get('content-length')) > limit) {
    return apiError('invalid_catalog_image', 400);
  }
  if (!env.BILLING_ASSETS) return apiError('catalog_media_unavailable', 503);
  const reader = request.body.getReader();
  const data = new Uint8Array(limit);
  let at = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > limit) {
        void reader.cancel().catch(() => {});
        return apiError('catalog_image_too_large', 413);
      }
      data.set(value, at);
      at += value.length;
    }
  } finally { reader.releaseLock(); }
  const bytes = data.subarray(0, at);
  if (!imageMatches(bytes, type)) return apiError('invalid_catalog_image', 400);
  const filename = `${crypto.randomUUID()}.${types[type]}`;
  await env.BILLING_ASSETS.put(`catalog/${filename}`, bytes, { httpMetadata: { contentType: type } });
  return json({ url: `/catalog-media/${filename}` });
}

export async function readCatalogMedia(path, request, env) {
  const match = publicMediaPath.exec(path);
  if (!match || !env.BILLING_ASSETS || !['GET','HEAD'].includes(request.method)) return apiError('catalog_image_not_found', 404);
  const key = 'catalog/' + match[1];
  const object = request.method === 'HEAD' ? await env.BILLING_ASSETS.head(key) : await env.BILLING_ASSETS.get(key);
  const type = object?.httpMetadata?.contentType;
  if (!object || !Object.hasOwn(types, type ?? '')) return apiError('catalog_image_not_found', 404);
  return new Response(object.body ?? null, { headers: { 'content-type': type, 'content-length': String(object.size),
    'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' } });
}

export async function catalogAdmin(path, request, env, ingress) {
  const match = productPath.exec(path);
  if (!match && path !== uploadPath) return null;
  try {
    const principal = await requireBillingAdmin(request, env, ingress, 'catalog:write');
    if (principal instanceof Response) return principal;
    if (path === uploadPath && request.method === 'POST') return await upload(request, env);
    if (match && !match[1] && request.method === 'GET') return await list(env);
    if (match?.[1] && request.method === 'PUT') return await save(request, env, match[1], principal.userUuid);
    return apiError('method_not_allowed', 405);
  } catch { return apiError('catalog_admin_unavailable', 503); }
}
