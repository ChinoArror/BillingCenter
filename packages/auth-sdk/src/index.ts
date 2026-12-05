import { ApiError, requireString, requestJson, verifiedOrigin } from '@aryuki-dev/shared-types';
import type { RequestOptions, SessionGrant, StorageAppConfig, Transport } from '@aryuki-dev/shared-types';

export class AuthClient {
  constructor(private readonly transport: Transport, private readonly appId: string) {
    requireString(appId, 'appId');
  }

  authorizeUrl(origin: string, input: {redirectUri: string; state: string; challenge: string}) {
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
    return requestJson<{active:true; sub:string; client_id:string; sid:string; acr?:'aal1'|'aal2'; amr?:string[]; storage?:StorageAppConfig}>(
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
