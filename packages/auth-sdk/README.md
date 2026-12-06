# @aryuki-dev/auth-sdk

AuthCenter V2 client for Apps: authorization URL, code exchange with PKCE, idempotent refresh, App-scoped revocation,
server-side user-token verification with optional scopes (`storage:meter`, `meter:report`, `ai:generate`), App
configuration and Test Access exchange. Use it from server code with the App service credential, over HTTPS
(`HttpTransport`) or a Cloudflare Service Binding (`ServiceBindingTransport`).

## Install

The packages are private on GitHub Packages under `@aryuki-dev`. Add this to the project `.npmrc` and authenticate with a
read-only Packages token that has access to the `@aryuki-dev` packages (keep the token out of the repository):

```
@aryuki-dev:registry=https://npm.pkg.github.com
```

```sh
npm install @aryuki-dev/auth-sdk@0.1.0-alpha.3 @aryuki-dev/shared-types@0.1.0-alpha.1
```

Prereleases are published with the `alpha` dist-tag. Pin exact versions.

## Verify a user token

```ts
import { AuthClient } from '@aryuki-dev/auth-sdk';
import { ServiceBindingTransport } from '@aryuki-dev/shared-types';

const auth = new AuthClient(new ServiceBindingTransport(env.AUTH, 'https://accounts.aryuki.com'), 'notes');
const user = await auth.verifyUserToken({ serviceToken: env.AUTH_SERVICE_TOKEN, accessToken }, 'meter:report');
// user.sub, user.client_id, user.sid, and user.acr ('aal1' | 'aal2') / user.amr when AuthCenter reports them
```

A token without the requested scope is refused with `ApiError` status 403; an inactive, revoked or foreign token with 401.
Contract-tested against the real AuthCenter V2 Worker handler.

## Multiple accounts (optional)

AuthCenter lets a person stay signed in to up to five accounts in one browser and switch without a password. Supporting
this in a SubApp is optional; an App that ignores it keeps working with the account it signed in with.

The contract:

- An App session belongs to one subject (`sub`) for its whole life. Refresh never changes the subject. A switch in
  AuthCenter only affects the next sign-in.
- `authorizeUrl(origin, { ..., prompt })` with `prompt: 'select_account'` shows the account chooser, `'login'` adds
  another account, and `'none'` fails with `login_required` instead of showing a page. Omit it for the normal flow.
- Ordinary Apps never receive the account list. `GET /api/accounts/active?client_id=` returns only
  `{ signed_in, account_hint }`. The hint is a pairwise value: the first 22 characters of base64url(SHA-256(`clientId:sub`)).
  It cannot be linked across Apps.
- When the active account no longer matches, end the App session and start a new sign-in. Never switch subjects inside
  an existing session, and never trust a client-supplied user ID.

```ts
import { watchActiveAccount, accountChooserUrl } from '@aryuki-dev/auth-sdk';

const stop = watchActiveAccount({
  origin: 'https://accounts.aryuki.com', clientId: 'notes', sub: session.sub,
  onChange: () => location.assign('/auth/account-changed'), // server: delete the App session, then start authorize again
});
// "Switch account" button in the App:
const chooser = accountChooserUrl('https://accounts.aryuki.com', authorizeUrlWithoutPrompt);
```

`checkActiveAccount` returns `match`, `mismatch`, `signed_out` or `unavailable` (network error or CORS: keep the
current session). The request is allowed only from an origin registered as one of the App's callbacks.

