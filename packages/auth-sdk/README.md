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
