// Private Service Binding from AuthCenter (host billing-signup.internal, SIGNUP_GIFT_SERVICE_TOKEN). The legacy sign-up gift
// endpoints were removed with the old gift code system; account events for automatic gifts are added in Phase 1 step 4.
import { apiError } from './account-session.mjs';

export const signupBindingHost = 'billing-signup.internal';
const encoder = new TextEncoder();
const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));

export async function serviceAuthenticated(request, env) {
  const key = env.SIGNUP_GIFT_SERVICE_TOKEN;
  const header = request.headers.get('authorization') ?? '';
  if (typeof key !== 'string' || key.length < 32 || header.length > 512) return false;
  const [a, b] = await Promise.all([digest(header), digest('Bearer ' + key)]);
  return a.reduce((difference, byte, index) => difference | (byte ^ b[index]), 0) === 0;
}

export async function accountEventService(request, env) {
  if (request.method !== 'POST' || !await serviceAuthenticated(request, env)) return apiError('not_found', 404);
  return apiError('not_found', 404);
}
