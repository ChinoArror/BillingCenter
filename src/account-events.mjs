// Private Service Binding from AuthCenter (host billing-signup.internal, SIGNUP_GIFT_SERVICE_TOKEN).
//   POST /account-created  { accounts: [{ user_uuid, method?, email? }] }  new active accounts (sent once each by
//   AuthCenter's scheduled job); each becomes a 'registration' trigger event for automatic gifts. method (how the account
//   was created) and email let rules choose who qualifies; an unknown method or invalid email is recorded as missing.
//   POST /gift-arrival  { user_uuid, app_id }  whether a lifetime App is on its way to them as a gift (gift-arrival.mjs).
import { apiError, noStore } from './account-session.mjs';
import { readJsonBody } from './json-body.mjs';
import { processTriggerEvents, triggerEventStatement } from './gift-rules.mjs';
import { normalizeEmail, signupMethods } from './account-criteria.mjs';
import { giftArrival } from './gift-arrival.mjs';

export const signupBindingHost = 'billing-signup.internal';
const encoder = new TextEncoder();
const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const userPattern = /^[A-Za-z0-9_-]{1,128}$/;

export async function serviceAuthenticated(request, env) {
  const key = env.SIGNUP_GIFT_SERVICE_TOKEN;
  const header = request.headers.get('authorization') ?? '';
  if (typeof key !== 'string' || key.length < 32 || header.length > 512) return false;
  const [a, b] = await Promise.all([digest(header), digest('Bearer ' + key)]);
  return a.reduce((difference, byte, index) => difference | (byte ^ b[index]), 0) === 0;
}

export async function accountEventService(request, env, ctx) {
  if (request.method !== 'POST' || !await serviceAuthenticated(request, env)) return apiError('not_found', 404);
  const path = new URL(request.url).pathname;
  if (path === '/gift-arrival') {
    const body = await readJsonBody(request, 1024);
    if (typeof body?.user_uuid !== 'string' || !userPattern.test(body.user_uuid) || typeof body?.app_id !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(body.app_id)) {
      return apiError('invalid_gift_arrival', 400);
    }
    return Response.json(await giftArrival(env, ctx, body.user_uuid, body.app_id), { headers: noStore });
  }
  if (path !== '/account-created') return apiError('not_found', 404);
  const body = await readJsonBody(request, 65536);
  const accounts = Array.isArray(body?.accounts) ? body.accounts : null;
  if (!accounts || accounts.length > 100 || !accounts.every(item => typeof item?.user_uuid === 'string' && userPattern.test(item.user_uuid) && item.user_uuid !== 'admin')) {
    return apiError('invalid_account_events', 400);
  }
  if (accounts.length) await env.DB.batch(accounts.map(item => triggerEventStatement(env.DB, { key: 'registration:' + item.user_uuid, kind: 'registration', userUuid: item.user_uuid,
    signupMethod: signupMethods.includes(item.method) ? item.method : null, email: normalizeEmail(item.email) })));
  ctx?.waitUntil?.(processTriggerEvents(env).catch(() => {}));
  return Response.json({ recorded: accounts.length }, { headers: noStore });
}
