import { computed, reactive } from 'vue';
import type { ResourceState, SessionResponse } from './api-types';
import { BILLING_ENDPOINTS, fetchResource, parseSessionResponse } from './billing-api';

// One session per page load. Every request the server receives is authorized independently; this store only
// decides which shell to render and never establishes identity on its own.
type Session = SessionResponse & { account_origin?: string | null };
export const session = reactive<{ state: ResourceState<Session> }>({ state: { kind: 'loading' } });

let inflight: Promise<void> | null = null;
export function loadSession(force = false) {
  if (inflight && !force) return inflight;
  inflight = (async () => {
    const result = await fetchResource(BILLING_ENDPOINTS.session, payload => {
      const parsed = parseSessionResponse(payload);
      if (!parsed) return null;
      const origin = (payload as Record<string, unknown>).account_origin;
      return { ...parsed, account_origin: typeof origin === 'string' && /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/.test(origin) ? origin : null };
    });
    session.state = result;
  })();
  return inflight;
}

export const identity = computed(() => session.state.kind === 'ready' && session.state.data.authenticated ? session.state.data : null);
export const signedOut = computed(() => session.state.kind === 'unauthenticated' || (session.state.kind === 'ready' && !session.state.data.authenticated));
export const scopes = computed(() => identity.value?.admin_scopes ?? []);
export const isOwner = computed(() => scopes.value.includes('owner'));
export function hasScope(scope: string) { return scopes.value.includes('owner') || scopes.value.includes(scope); }
export const isAdmin = computed(() => identity.value?.principal_kind === 'admin');
// AuthCenter's browser origin for this ingress, from the server. The fallback keeps links usable on older servers.
export const accountOrigin = computed(() => identity.value?.account_origin ?? (session.state.kind === 'ready' ? session.state.data.account_origin : null) ?? 'https://accounts.aryuki.com');

export function loginPath(returnTo = location.pathname + location.search) {
  if (!returnTo.startsWith('/') || returnTo.startsWith('//')) return '/auth/login';
  return '/auth/login?return_to=' + encodeURIComponent(returnTo);
}
