---
title: API and integration reference
summary: Endpoints, transports, identity binding, meters, storage, subscriptions and AI aliases, checked against the Billing implementation.
updated: 2026-12-10
---

## Public product catalog {#catalog}
`GET /v1/catalog` returns listed products and their available prices. Each item includes `price_code`, `currency`, and the price in the smallest currency unit as `unit_amount`. If no listed price exists, return `{"items":[]}`. Once published and meeting activation conditions, one-time items use HKD Checkout.

## Browser entry, profile, and notifications {#browser-entry}
Use `https://billing.aryuki.com/user` to enter the Billing Dashboard. Worker validates Session before sending HTML. Regular users enter `/user/{uuid}`; administrators enter `/dash`. Public homepage is `/`, marketplace is `/store`, documentation is fixed at `/dev/docs` and `/user/docs`. SubApp can link to corresponding pages via registered targets such as `/user?view=usage`, `/user?view=subscriptions`, `/user?view=transactions`, `/user?view=apps`, `/user?view=storage`, etc. Server-side routing determines specific target based on identity.

`GET /v1/me/profile` and `GET /v1/me/avatar` read current browser session holder’s profile from AuthCenter. `GET /v1/me/notifications?summary=1` returns `unread_count` and up to 8 unread messages. `POST /v1/me/notifications/read` accepts JSON `{ "id": "<NOTICE_ID>" }` or `{ "all": true }`; write requests require same-origin. Operational notifications are filtered by independent Billing permissions. Public applications must direct users to the Dashboard for managing notifications, profile, and billing.

App Registry supports multiple exact HTTPS Callback URLs. Retain App ID; Display Name may be modified. AI and storage operational statistics are read via internal Service Binding from AuthCenter admin pages, subject to App capabilities. Storage statistics use logical allocation records; collection time is based on interface.

## Backend identity binding {#identity-binding}
Auth SDK supports initiating authorization requests, server-side exchange of authorization codes, renewal and revocation by operation ID. BFF generates and stores state, PKCE verifier, and local redirect state, and validates state. Guest browsers only hold App Cookie. Service credentials and user credentials are independent; service credentials remain on backend.

Legacy CLI calls for Test Access are routed via Auth SDK’s exchangeTestAccess and verifyLegacy, with caller selecting an authorized App. Preview continues to use AuthCenter’s own pages and Cookie. V2’s dedicated test audience and Billing metrics are being adapted per contract.

## HTTP and Service Binding {#transports}
Choose `HttpTransport` or `ServiceBindingTransport`. Use separate origins for AuthCenter and Billing. The production origins are `https://accounts.aryuki.com` and `https://billing.aryuki.com`. Configure the HTTPS origin that matches your credentials. Same-account Workers can use the named service binding below.

~~~toml
[[services]]
binding = "BILLING_SERVICE"
service = "aryuki-billing-v24-local"
~~~

Usage is read via BillingClient.usage; entitlements are queried via entitlements. Fixed models are provided via controlled configuration; self-selected models first use listModels. AiClient.stream supports cancellation signals and consumer-side iteration termination. After stream initiation, retries may generate new metrics; check status by original request ID first.

## Measurement, Error Handling, and Idempotency {#metering-errors}
Upload process: first reserve, then upload to App private bucket and verify object, finally commit or release. Special Meter operations also use stable operation_id. Same operation uses same ID and parameters; changing parameters treats it as a new operation. Clients must not self-report actual object size.

Standard errors include code and request_id, may include retryable and Retry-After. On authentication failure, restore login first; rate limiting follows waiting time; idempotent conflict checks request content. SDK does not auto-replay writes. Legacy integrations retain existing callbacks and periodic measurement; pilot phase transitions via App switch after approval.
## PP Private Storage Control Plane {#private-storage}
SubApp passes App service credentials and user token with same audience to Billing. Use `GET /v1/storage/policies/{appId}` to obtain policy version, `POST /v1/storage/reserve` to reserve entire object byte estimate, `POST /v1/storage/commit` to submit verified actual size, object version, and ETag of App, `renew` to renew session quota, `release` to distinguish cancellation vs. deletion of reserved object. Write requests must have consistent `Idempotency-Key` and `operation_id`. Use `reservations/{id}`, `allocations/{id}`, `breakdown`, and `history` to query associated App and current user records.

File content is processed by SubApp Worker or its private bucket. Billing handles capacity, policy, audit, and transaction recovery. Service Binding uses `https://billing-storage-control.internal`.

## V2.4 Local Private Attachment Pilot {#attachment-pilot}
Configured pilot App accesses `https://billing-storage.internal/v1/storage/` via Billing Service Binding. Each request carries AuthCenter access token corresponding to the App. First, submit `operation_id`, `object_id`, `generation`, and estimated `bytes` via `POST reserve`; then upload single binary object via `PUT upload/{operation_id}`. Initial generation is 0; reservation 15 minutes valid; each object capped at 8 MiB.

When calling `POST commit`, pass reserved `operation_id`. Worker verifies actual size and version from R2; upon success, returns readable object ID and new generation. Can retry confirmation using same operation ID. Cancel reservation via `POST release` before submission. Download submitted object via `GET objects/{object_id}`. Delete via `POST remove`, passing `object_id` and current generation. Pilot is internally bound; scope is specific enabled environment.

## Storage over the limit {#storage-removals}
When a person's stored data stays above their storage limit (for example after a storage plan ends), Billing pauses new
reservations, tells the person, and after the deadline (30 days by default) chooses files above the limit in the order the
owner set. Your App receives them from `GET /v1/storage/removals?app_id={appId}` (same credentials as the other storage
control calls; SDK: `storageRemovals(appId, options)`). For each item, delete the file in your storage, then release the
allocation with `POST /v1/storage/release` (`resource_type: allocation`, `reason: object_deleted`) as usual. Call it when
the person opens your App or on your own schedule. Requests are withdrawn automatically if the person gets back under the
limit or an administrator extends the deadline.

## Storage Access Check {#storage-access}
Administrators with `storage:admin` permissions may input App ID via `/admin/storage` to check Registry version, storage protocol, and policy version applied by Billing. Page calls `GET /v1/admin/storage/integration-check?app_id=<APP_ID>`. AuthCenter App configuration page can perform cross-service checks and save reports. Checks do not create files, do not consume quotas, do not modify App status.


## App Registry and access ownership {#app-registry}
New Apps register with AuthCenter V2. Existing Apps retain legacy authorization and counters until an administrator completes a confirmed conversion. Use Auth SDK for exact Callback/PKCE authorization with server-side renewal. Billing is authoritative for V2 entitlement and resource decisions. Use the registered meter and service scope for writes.

AuthCenter sends private Service Binding commands to Billing. Billing records the operation and revision before acknowledging it. If a storage policy is missing or disabled, create or enable the policy in Billing administration, then retry the same registry command. During initial setup the pending record is inactive. A Lifetime model can initialize a draft awaiting administrator configuration. Checkout requires an independently published product and price. A legacy ACL provides no proof of purchase.

## Generic meters and Reset Cards {#meters-reset-cards}
An App whose AuthCenter registry declares a business meter (`agent`, `compute`, `items` or `custom`) receives the `meter:report` scope. Billing administrators define each meter (`app_id` + `meter_code`, consumable or capacity, included quantity per user, reservation lifetime) in AdminDash under Meters; every change creates a new version.

Call these with the user's access token for the App and the App service credential (`x-aryuki-service-authorization`):

| Method | Path | Body or query |
| --- | --- | --- |
| `GET` | `/v1/meters/balance` | `app_id`, `meter_code` |
| `POST` | `/v1/meters/reserve` | `app_id`, `meter_code`, `operation_id`, `quantity`, optional `business_object` |
| `POST` | `/v1/meters/commit` | `app_id`, `meter_code`, `operation_id`, `actual_quantity` (at most the reserved quantity) |
| `POST` | `/v1/meters/release` | `app_id`, `meter_code`, `operation_id`, optional `reason` |
| `POST` | `/v1/resets/redeem` | `app_id`, `card_id`, `operation_id` |

Every write sends `Idempotency-Key` equal to `operation_id`. Repeating the same command returns the original result with `duplicate: true`; reusing an ID with different data returns `409`. A reservation that is not committed expires after its lifetime and returns its quantity. `meter_exhausted` (`429`) includes the available quantity. Users list their cards with `GET /v1/me/reset-cards` (Billing session or Billing bearer token). Reset Cards change plan windows only, never Extra AI Credits; `reset_not_needed` (`409`) means there is no usage to reset and the card stays available.

The billing SDK (0.1.0-alpha.3) wraps these calls as `meterBalance`, `reserveMeter`, `commitMeter`, `releaseMeter`, `resetCards` and `redeemReset`.

## Registration Gifts {#registration-gifts}
Gift codes are created in Billing administration from a saved gift (Gifts › Send a gift › As codes, `grants:write`): a batch of one-time codes with an optional expiry. People redeem a code after signing in, with `POST /v1/me/gift-codes/redeem` (the Redeem gift code page); each code works once and gives that saved gift as an ordinary gift, which an administrator can revoke (unused amounts are reclaimed). Codes are stored as a SHA-256 hash for redemption and encrypted (`GIFT_CODE_KEY`) so administrators can view and export them. AuthCenter register codes only create accounts and never carry gifts.

## Subscriptions {#subscriptions}
Billing administrators define subscription offerings per App in AdminDash under Subscriptions. An App can have several plans; each plan has its own monthly and annual price (HKD, smallest currency unit), grace days and entitlement description. A plan moves through `draft`, `active`, `disabled` and `retired`. It can be activated only when it has at least one enabled price and its Stripe Product and Prices are synced; a price change creates a new price version and never changes existing subscriptions. Retiring a plan archives its Stripe objects and keeps subscription history.

Active plans appear in `GET /v1/catalog` with price codes `sub-<plan>-month` and `sub-<plan>-year`. Checkout uses the same `POST /v1/checkout/session` (quantity 1) from the Billing site; a user cannot start a second subscription to an App while one is live. Each paid invoice line grants App access until the period end plus the plan's grace days, exactly once; cancellation caps access at the end time. Users and Apps read the list with `GET /v1/me/subscriptions` (Billing session or Billing bearer token), or `BillingClient.subscriptions()` in billing-sdk 0.1.0-alpha.3. Use `entitlements` for the access decision.

**Plan groups.** Each plan has a `plan_group`: `app` (an App's own subscription, one live per App and person), `ai` (a platform AI plan such as Pro or Max: the 5-hour and weekly allowance in micro-dollars, one per person) or `storage` (a platform storage plan: `entitlement.storage_bytes`, one per person, alongside an AI plan). Platform plans belong to Billing's system App `billing` and appear in the catalog with `plan_group`. `GET /v1/me/subscriptions` returns `plan_group`, any scheduled `pending_plan_id` and `change_options` (other plans of the same group, each with `direction` `upgrade` or `downgrade`). `POST /v1/me/subscriptions/{subscription}/change` (`{plan_id, confirm: true}`, Billing session) upgrades now with a pro-rated Stripe invoice (applied once paid) or schedules a downgrade for the period end; choosing the current plan cancels a scheduled downgrade.

**AI usage unit.** Allowances, Extra AI Credits and AI request charges are micro-dollars of provider cost: 1 AI credit = US$1 = 1,000,000 units. A request is charged its token cost from the alias prices; `billed_units` in a generation response is that cost.

## Multiple accounts {#multiple-accounts}
AuthCenter keeps up to five signed-in accounts per browser. People switch from the avatar menu in AuthCenter or Billing, or on `/accounts/choose`; no password is needed. Each account keeps its own server session. The list of accounts and their session-scoped indices (`/user/0`, `/user/1`, ...) is stored server-side; the browser holds only a random, HttpOnly cookie that identifies that list. Account identifiers shown to the browser are opaque, and every switch or sign-out link is signed and expires after about ten minutes. Signing out of one account (including `POST /api/logout` from an App) keeps the browser's other accounts and does not activate another one; `POST /api/logout?all=1` or **Sign out of all accounts** ends them all.

SubApp support is optional:

- `authorize` accepts `prompt=select_account` (account chooser), `prompt=login` (add an account) or `prompt=none` (`login_required` instead of a page). Only one value is allowed.
- An App session never changes subject; refresh keeps the account that signed in.
- To detect a switch, call `GET /api/accounts/active?client_id=<app>` from a registered callback origin. It returns `{ signed_in, account_hint }`. Compare the hint with base64url(SHA-256(`<client_id>:<sub>`)) truncated to 22 characters. On a mismatch, delete the App session and start a new sign-in. Billing does this at `/auth/account-changed`.
- Apps never receive other accounts or their identifiers.

auth-sdk `0.1.0-alpha.4` (prepared in the repository, not yet published) adds `prompt` to `authorizeUrl`, plus `accountHint`, `checkActiveAccount`, `watchActiveAccount` and `accountChooserUrl`.

## Lifetime pricing {#lifetime-pricing}
When an App is registered as, or converted to, Lifetime, Billing provisions its product at the platform default lifetime price (initially HKD 200, Stripe amount `20000`, one-time). Administrators can change the default, set a per-App override, and hide or show a product for sale. Changes apply to the next provisioning or to an explicit "Apply price"; existing products, completed purchases and granted access are never changed retroactively.

Legacy Apps are converted in AuthCenter (**Applications → App → Convert to V2**). The wizard has three steps:

1. **Configure**: identity, callbacks, access model (Free, Lifetime purchase, Subscription, Restricted), resource meters, storage policy and service credential.
2. **Pricing**: reads the platform default, the App override and the subscription plans from Billing. It can save an override with a reason, or return to the default.
3. **Review**: shows the commercial impact (legacy permissions, permanent grants, products, orders and storage) before the irreversible conversion.

After conversion, **Publish to Stripe** creates the live Stripe Product and one-time Price at the effective amount. No customer is charged. Repeating the action is idempotent. AuthCenter reaches Billing over the private Service Binding (`POST /v1/internal/apps/pricing`, actions `read`, `set_override` and `provision`). Every change is audited with the AuthCenter administrator as `auth-admin:<id>`. Subscription plan prices are managed in Billing under **Subscriptions**.

**AuthCenter risk review.** AuthCenter can ask an AI model to review risky sign-in and security events over the private Service Binding (`POST /v1/internal/ai/risk-review`, Bearer `AUTH_REGISTRY_SYNC_TOKEN`). The request names a model alias and contains only event signals (no credentials). It uses the administrator allowance (no user quota), still passes the provider rate limiter, and is recorded in AI usage as App `auth-center`, user `admin`. Map the alias (default `risk-review`) to a model under **AI models**; until then AuthCenter keeps its internal scoring only.

## AI model aliases {#ai-aliases}
Apps call model aliases (for example `gemini-a`) that administrators map to upstream Gemini Developer API models in AdminDash under Models, without a redeploy. Each alias has a usage weight (billed units = provider tokens × weight ÷ 100, rounded up), maximum input and output, an optional App and subscription-plan allow-list, and optional per-token costs. Provider limits (requests and tokens per minute, requests per day, concurrency, optional daily token and cost caps) are set per upstream model and shared by every alias that points to it. `GET /v1/models` lists only the aliases available to the caller; an unavailable alias returns `model_not_available_for_plan` (`403`). `generate` returns `usage.total_tokens` and `usage.billed_units`.
