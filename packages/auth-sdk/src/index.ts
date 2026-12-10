import { ApiError, requireString, requestJson, verifiedOrigin } from '@aryuki-dev/shared-types';
import type { RequestOptions, SessionGrant, StorageAppConfig, Transport } from '@aryuki-dev/shared-types';

export class AuthClient {
  constructor(private readonly transport: Transport, private readonly appId: string) {
    requireString(appId, 'appId');
  }

  authorizeUrl(origin: string, input: {redirectUri: string; state: string; challenge: string; prompt?: AuthorizePrompt}) {
    const url = new URL('/v2/auth/authorize', verifiedOrigin(origin));
    const redirect = new URL(input.redirectUri);
    if (redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.hash) {
      throw new TypeError('An exact HTTPS redirect URI is required');
    }
    url.search = new URLSearchParams({
      client_id: this.appId, redirect_uri: redirect.href, response_type: 'code',
      state: requireString(input.state, 'state'), code_challenge: requireString(input.challenge, 'challenge'),
      code_challenge_method: 'S256'
    }).toString();
    if (input.prompt !== undefined) {
      if (!['select_account', 'login', 'none'].includes(input.prompt)) throw new TypeError('prompt must be select_account, login or none');
      url.searchParams.set('prompt', input.prompt);
    }
    return url;
  }

  exchange(input: {code: string; verifier: string; redirectUri: string}, options: RequestOptions) {
    return this.token({
      grant_type:'authorization_code', code:input.code, code_verifier:input.verifier, redirect_uri:input.redirectUri
    }, options);
  }

  refresh(refreshToken: string, requestId: string, options: RequestOptions) {
    return this.token({
      grant_type:'refresh_token', refresh_token:requireString(refreshToken, 'refreshToken'),
      refresh_request_id:requireString(requestId, 'refresh request ID')
    }, {...options, idempotencyKey:requestId});
  }

  async revoke(input: {scope:'app'}, options: RequestOptions) {
    const response = await this.transport.send('/v2/auth/revoke', 'POST', options, {client_id:this.appId, ...input});
    if (!response.ok) {
      const { checked } = await import('@aryuki-dev/shared-types');
      await checked(response);
    }
  }

  /**
   * Introspects a user access token for this App. Without a scope the result also reports session assurance:
   * acr is 'aal1' (one factor) or 'aal2' (second factor completed); amr lists 'mfa' plus how it was proven
   * ('otp' authenticator, 'email' email code, 'hwk' passkey, 'rec' recovery code). Require 'hwk' for phishing-resistant step-up.
   */
  verifyUserToken(options: RequestOptions, scope?: 'storage:meter' | 'meter:report' | 'ai:generate') {
    requireString(options.serviceToken,'service credential');
    requireString(options.accessToken,'access token');
    return requestJson<{active:true; sub:string; client_id:string; sid:string; acr?:'aal1'|'aal2'; amr?:string[]; storage?:StorageAppConfig} & Partial<UserProfile> & {role?:'admin'|'user'}>(
      this.transport,'/v2/auth/introspect','POST',options,
      {client_id:this.appId,...(scope ? {required_scope:scope} : {})});
  }

  getAppConfig(options: RequestOptions) {
    requireString(options.serviceToken,'service credential');
    return requestJson<{app_id:string; scopes:string[]; storage:StorageAppConfig | null}>(
      this.transport,'/v2/auth/app-config','POST',options,{client_id:this.appId});
  }

  verifyServiceIdentity(options: RequestOptions) {
    return this.getAppConfig(options);
  }

  authorizeAppAccess(options: RequestOptions) {
    return this.verifyUserToken(options);
  }

  async checkScope(scope:'storage:meter',options:RequestOptions) {
    const configuration=await this.getAppConfig(options);
    return configuration.scopes.includes(scope);
  }

  exchangeTestAccess(input: {name:string; secret:string; targetSubapp?:string}, options: RequestOptions = {}) {
    if (input.targetSubapp && input.targetSubapp !== this.appId) throw new TypeError('Target app mismatch');
    return requestJson<{ok:true; one_time_token_expires_in:number; test_session_ttl_minutes:number; login_url:string; target_subapp:string}>(
      this.transport, '/api/test-auth/exchange', 'POST', options,
      {name:input.name, secret:input.secret, target_subapp:input.targetSubapp ?? this.appId}
    );
  }

  verifyLegacy(token: string, options: RequestOptions = {}) {
    const query = new URLSearchParams({app_id:this.appId});
    return requestJson<{valid:boolean; user:{uuid?:string; sub?:string; identity_type?:string}}>(
      this.transport, '/api/verify?' + query, 'GET', {...options, accessToken:token}
    );
  }

  private async token(fields: Record<string, string>, options: RequestOptions) {
    requireString(options.serviceToken, 'service credential');
    const grant = await requestJson<SessionGrant>(this.transport, '/v2/auth/token', 'POST', options, {
      client_id:this.appId, ...fields
    });
    if (!grant || typeof grant.access_token !== 'string' || !grant.access_token
        || typeof grant.refresh_token !== 'string' || !grant.refresh_token
        || grant.token_type !== 'Bearer' || !Number.isInteger(grant.expires_in) || grant.expires_in <= 0) {
      throw new ApiError(502, 'invalid_auth_response');
    }
    return {access_token:grant.access_token, refresh_token:grant.refresh_token,
      token_type:grant.token_type, expires_in:grant.expires_in};
  }
}

/** select_account: show the account chooser; login: add another account; none: never show UI (fails with login_required). */
export type AuthorizePrompt = 'select_account' | 'login' | 'none';

export type ActiveAccountStatus = 'match' | 'mismatch' | 'signed_out' | 'unavailable';

/**
 * Pairwise reference for an App's user: base64url(SHA-256(clientId + ':' + sub)), first 22 characters.
 * Auth Center returns the same value for its active account, so an App can detect an account switch
 * without learning which other accounts are signed in.
 */
/** The person's profile in V2 access tokens and introspection (as in the legacy JWT). Key users by uuid (= sub). */
export interface UserProfile {
  uuid: string;
  username: string | null;
  name: string | null;
  email: string | null;
  email_verified: boolean;
  avatar_url: string | null;
}

export async function accountHint(clientId: string, sub: string) {
  requireString(clientId, 'clientId'); requireString(sub, 'sub');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${clientId}:${sub}`)));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 22);
}

/**
 * Browser helper: compares the App's signed-in subject with Auth Center's active account.
 * Call it on load and when the tab becomes visible; on 'mismatch' or 'signed_out' re-run authorization
 * (or sign the App out). 'unavailable' means the check could not run: keep the current session.
 */
export async function checkActiveAccount(input: {origin: string; clientId: string; sub: string; fetch?: typeof fetch}): Promise<ActiveAccountStatus> {
  const url = new URL('/api/accounts/active', verifiedOrigin(input.origin));
  url.searchParams.set('client_id', requireString(input.clientId, 'clientId'));
  try {
    const response = await (input.fetch || fetch)(url, { credentials: 'include', headers: { accept: 'application/json' } });
    if (!response.ok) return 'unavailable';
    const body = await response.json() as { signed_in?: boolean; account_hint?: string | null };
    if (!body.signed_in) return 'signed_out';
    return body.account_hint === await accountHint(input.clientId, input.sub) ? 'match' : 'mismatch';
  } catch {
    return 'unavailable';
  }
}

/** Runs checkActiveAccount whenever the page becomes visible (and every intervalMs, default 60 s). Returns a stop function. */
export function watchActiveAccount(input: {origin: string; clientId: string; sub: string; intervalMs?: number;
  onChange(status: Exclude<ActiveAccountStatus, 'match' | 'unavailable'>): void; fetch?: typeof fetch}) {
  let stopped = false;
  const run = async () => {
    if (stopped || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
    const status = await checkActiveAccount(input);
    if (!stopped && (status === 'mismatch' || status === 'signed_out')) input.onChange(status);
  };
  const onVisible = () => { void run(); };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  const timer = setInterval(run, Math.max(15_000, input.intervalMs ?? 60_000));
  void run();
  return () => { stopped = true; clearInterval(timer); if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible); };
}

/** URL of Auth Center's account chooser; after a choice the browser continues to continueUrl (an authorize URL). */
export function accountChooserUrl(origin: string, continueUrl?: URL | string) {
  const url = new URL('/accounts/choose', verifiedOrigin(origin));
  if (continueUrl) {
    const next = new URL(String(continueUrl));
    if (next.origin !== url.origin || next.pathname !== '/v2/auth/authorize') throw new TypeError('continueUrl must be an Auth Center authorize URL');
    next.searchParams.delete('prompt');
    url.searchParams.set('continue', next.pathname + next.search);
  }
  return url;
}
