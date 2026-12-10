---
title: Administrator guide
summary: Everyday Billing administration — find a customer, gifts and codes, refunds, products and prices, AI and storage plans, the AI credit top-up, storage over the limit, AI setup and system health.
updated: 2026-12-10
---

Billing administration opens at `https://billing.aryuki.com/dash` for accounts that hold a Billing administrator permission. What you see in the navigation depends on your permissions; pages you cannot use are hidden, and the server checks every action again.

## Permissions {#permissions}

| Permission | Lets you |
| --- | --- |
| `operations:read` | View users, orders, Apps, AI models, reconciliation, the audit log and system health |
| `grants:write` | Send gifts and manage meters |
| `payments:refund` | Refund orders and respond to disputes |
| `catalog:write` | Edit products, prices and subscription plans |
| `storage:admin` | Change storage policies |
| Platform owner | Everything above, plus **Administrator access** to grant or remove permissions |

> [!NOTE]
> Billing permissions are separate from Aryuki Account administration. Being an Aryuki Account administrator does not by itself give Billing access.

## Find a customer {#find-customer}

1. Open **Users**.
2. Search by name, username or email. Recent customers are listed before you search.
3. Select a person to open their details: Apps and why they have them, orders, subscriptions, usage and recent activity.

From the details, **Send a gift** opens the gift form with this person already chosen, so you never copy an ID.

## Send a gift {#gift}

1. Open **Gifts** and select **Send a gift**.
2. **What to give:** choose Lifetime Apps, extra AI credits, extra storage, reset cards, a usage reset or meter units, and fill in the amount. An expiry can be **On a date** or **Days after it’s given**.
3. **How to give:** **Send now**, then choose the **Recipients**: one person or several (up to 100).
4. **Review and send:** Billing shows exactly what each person will receive. Tick **Also save as a reusable gift** to keep the contents, add an audit reason, then send.

**Expected result:** Each person gets the gift once, in their workspace, with a notification. The **Sent** list shows every gift, which saved gift it came from and how many people the send went to. Gifts and your reasons are recorded in the **Audit log**.

**Saved gifts.** Under **Saved gifts**, create gifts you give often (for example a launch bonus) and use **Send** to give them in a few clicks. **Edit** saves a new version; gifts already given keep the version they were given with. **Archive** stops a saved gift from being sent until you restore it. Use **Days after it’s given** for expiries so every recipient gets the same validity.

**Automatic gifts.** In **Send a gift**, choose **Automatically** under **How to give**, then **When**: **An App purchase** (a chosen lifetime App), **A new account** (within a few minutes of the account becoming active; accounts that existed before the feature went live are not included), **A subscription payment** (a chosen plan; the first payment only or every paid period) or **A custom product purchase**. For **A new account**, **Who qualifies** can limit it by how the account was created (email sign-up, invitation code, Google, GitHub, created by an administrator) and by email (domains, subdomains included, or full addresses); any choice within a group is enough, and with both groups in use choose **Both must match** or **Either is enough**. Leave everything empty to include every new account. Set **Maximum gifts** and optional start and end dates; automatic gifts always use a saved gift and give its current version. On the **Automatic** tab you can see how many were given and to whom, **Pause**, **Resume**, **Edit** (name, maximum, end date) or **End** it. Reaching the maximum ends it; raising the maximum later leaves it paused until you resume it. Each trigger gives the gift at most once.

**Gift codes.** In **Send a gift**, choose **As codes** under **How to give**: set the **Number of codes** (up to 1000), an optional expiry and a **Label**. Codes always use a saved gift (contents you type are saved under a name). The **Codes** tab lists every batch; **View codes** shows each full code with copy, its status and who redeemed it, and **Export** downloads a CSV (code, status, created, redeemed). People redeem a code once on their **Redeem gift code** page; “days after it’s given” counts from that day. Codes are stored encrypted and administrators can view them at any time.

**Revoke a gift.** Select **Revoke** on a gift in **Sent**. Billing first shows what happens now: App access from that gift ends (access from a purchase or another gift stays), unused AI credits and meter units are withdrawn, unused reset cards are cancelled and the storage grant ends; what the person already used stays used, and a usage reset can’t be undone. Add an audit reason and confirm (a recent sign-in is required). For a send to several people you can revoke it for everyone. On the **Codes** tab, **Revoke** disables a batch’s unused codes and withdraws the gifts of redeemed ones; you can also revoke a single code. The person sees a notice in Billing. If revoking storage leaves them over their limit, new uploads are blocked until they are under it; nothing is deleted.

## Refund an order {#refund}

1. Open **Refunds** and select **Issue a refund**.
2. Search for the paid order by customer, App or order number.
3. Choose a full or partial refund. For a partial refund, enter the amount; Billing shows what remains refundable.
4. Read the impact: a full refund ends the access this order granted; a partial refund keeps it.
5. Enter an audit reason (for example "Charged twice, ticket 4821") and confirm.

**Expected result:** The refund is sent to Stripe and the order shows **Refund pending** until Stripe confirms it, then **Partly refunded** or **Refunded**.

> [!WARNING]
> If the connection drops, the result is shown as unknown. Retry with the same order, amount and reason: it uses the same operation and cannot refund twice. Do not issue a second refund from Stripe directly.

Some refunds ask you to confirm your identity again with Aryuki Account before they are sent.

**AI credit top-ups** are generally not refundable. The refund form says so for a top-up order; to refund one on purpose, tick **Override the non-refundable rule** (recorded with your reason). A full refund withdraws the credits still unused; a partial refund leaves the credits in place.

## Set prices and plans {#prices-plans}

- **Prices:** set the default lifetime price for Apps and override it for a single App. Changes apply to new purchases only.
- **Subscription plans:** create a plan in four steps — type (**AI plan**, **Storage plan** or **App subscription**), plan details, monthly and yearly prices, review. New plans are created as drafts; select **Put on sale** once every required item is complete. See [AI plans and storage plans](#ai-plan).
- **Products:** edit what the Store shows for an App — name, description and highlights — with a live preview.

> [!IMPORTANT]
> Billing never invents prices, taxes or currencies. Enter only amounts that have been approved. Prices are stored in the smallest currency unit.

## Extras with a purchase, AI plans and storage {#extras-and-plans}

### Give extras with a lifetime App {#purchase-extras}
Give the extras automatically with every purchase of the App:

1. Open **Gifts** › **Send a gift** and choose **What to give**: for example **Extra storage** (amount and **Until**, such as 365 days after it’s given) and **Extra AI credits**.
2. Under **How to give**, choose **Automatically**, set **When** to **An App purchase**, choose the **App**, and set **Maximum gifts** (and optional dates).
3. Review, name the saved gift, add an audit reason and select **Turn on**.

Each paid purchase of that App then gives the extras once, right after Stripe confirms the payment. A **full refund** of the order withdraws them (unused amounts are reclaimed; what was used stays used). Manage it on the **Automatic** tab: pause, resume, raise the maximum or end it. To sell extras on their own, use a custom product (below).

### Sell a custom product {#custom-products}
A custom product sells a saved gift on its own, for example “50 GB storage for a year” or a credit bundle, with no App.

1. Create the contents under **Gifts** › **Saved gifts** (for example **Extra storage**, 50 GB, 365 days after it’s given).
2. Open **Products** › **Custom products** › **New custom product**: **Name**, **Gives** (the saved gift), **Price (HKD)** and **Tax**, an audit reason, then **Create and put on sale**. The price is set up on Stripe right away (a recent sign-in is required). If Stripe hasn’t confirmed it, the product shows **Setting up**; open it and save again to retry.
3. Optionally write its store card and detail page with **Edit presentation** in the list below.

The store lists it under **Packs and extras** with what it includes. Each paid purchase gives the saved gift once (its version at the time of purchase); it can be bought again. A full refund withdraws what is still unused. **Edit** changes the gift or price for later purchases; **Take off sale** hides it. Automatic gifts can also trigger on a custom product purchase.

### AI credit top-up {#top-up}
Customers can buy AI credits for an amount they choose between HK$30 and HK$500 (owner decision); credits are valid for one year and generally not refundable. **1 AI credit = US$1 of AI usage.**

1. Open **Products** › **AI credit top-up**.
2. Enter **Credits per HK$1**, which works as the HK$ to US$ rate you choose (for example 0.128). The preview shows what customers get for the minimum, HK$100 and the maximum.
3. Tick **Offer the top-up in the store**, add an audit reason and **Save** (a recent sign-in is required). The first time, the product is set up on Stripe.

The store then shows an **AI credits** card. A changed rate applies to top-ups started afterwards; open checkouts keep the credits they quoted. Untick to hide it again.

### AI plans and storage plans {#ai-plan}
Platform plans work in every App. A person can have **one AI plan** (for example Pro or Max) and **one storage plan** at the same time; App subscriptions are separate (one per App). Before you sell an AI plan, make sure an AI alias is enabled and priced ([Set up and test AI](#ai-setup)).

1. Open **Subscription plans** › **New plan** and choose **AI plan** or **Storage plan**.
2. **Details:** **Plan name**, **Plan ID** and **Plan code**, **Description**, **Features**, **Grace period (days)** and **Display order**. For an AI plan enter the **5-hour allowance (US$)** and **Weekly allowance (US$)**: AI usage at provider cost; customers only ever see a percentage. For a storage plan enter **Storage (GB)**.
3. **Prices:** **Monthly** and/or **Annual**, the approved price and the **Tax** setting.
4. **Review:** add an audit reason and save. The plan starts as a draft; select **Put on sale** when it's complete.

The store lists them under **AI plans** and **Storage plans**. Subscribers get the allowance or storage for each paid period (plus the grace period). A changed allowance applies to current subscribers immediately; their windows keep their reset times. Customers change between plans of the same type themselves (**Subscriptions** › **Change plan**): an upgrade applies at once with a pro-rated charge, a downgrade at the next renewal. Receipts come from payment@billing.aryuki.com. App subscriptions (type **App subscription**) give access to one subscription-model App; AI allowances now come only from AI plans (an allowance left on an older App plan is used only if the person has no AI plan).

### Storage over the limit {#storage-over-limit}
When a person stores more than their limit (for example after a storage plan ends), Billing pauses their uploads, shows them a red notice, emails them at the start and 7 days and 1 day before the deadline, and lists them on **Storage** › **Storage over the limit** and in **Overview** › **Needs attention**.

- **When removing, delete:** the order in which files above the limit are removed after the deadline: newest, oldest or largest first (owner decision). Until an order is chosen, nothing is ever removed.
- **Days before removal:** 30 by default; applies to new cases.
- **Extend:** gives a person 14 more days; removal in progress stops and they are told the new date.

After the deadline Billing re-checks the balance and asks the Apps holding the files to delete only enough to bring the person back under the limit. Getting back under the limit at any time (deleting files, buying storage) ends it.

## Meters, AI models and storage {#resources}

- **Meters** count work an App does, such as exports or projects. Each meter has a code, a unit and a per-person limit.
- **AI models** shows the provider check, the models verified for use, aliases Apps call, and shared limits. A failed check means the model list could not be read; it does not mean there are no models. Step-by-step setup and testing: [Set up and test AI](#ai-setup).
- **Storage** sets how much each App may store per person, shows usage by App, and lists people over their storage limit ([Storage over the limit](#storage-over-limit)).

## Set up and test AI (Gemini) {#ai-setup}

Apps never call Gemini directly. They call an **alias** (for example `gemini-a`) through Billing, which checks the person's access and allowance, calls the upstream Gemini model with the platform key, and records usage. Work through these steps in order on **Resources › AI models**.

### 1. Confirm the provider status {#ai-status}
The status strip at the top has four steps:

| Step | Good state | If not |
| --- | --- | --- |
| Configured | Credentials set | The Gemini API key or project pool is missing from the deployment. Ask whoever deploys Billing to set them. |
| Enabled | Gateway on | AI is switched off in the deployment settings; Apps receive “AI unavailable”. |
| Reachable | Check passed | Select **Check provider now** (step 2). |
| Requests | Requests succeeding | Shown once Apps have made requests in the last 24 hours. |

### 2. Check the provider {#ai-check}
Select **Check provider now**. A passing check says how many text models Gemini listed and saves that list; only listed models can be chosen for an alias. If it fails, the message names the reason:

- **HTTP 400 or 401 from the provider**: Google rejected the API key. Check that the stored key is the whole key and nothing else (no trailing semicolon, quotes or label), then check again.
- **HTTP 403**: the key is valid but the Generative Language API is not enabled for its Google project, or the key is restricted to other APIs.
- **HTTP 429**: the project is over its Google quota; wait and check again.
- **Not configured**: the key is missing (see step 1).

A failed check does not mean there are no models; it means the list could not be read.

### 3. Set shared limits for the upstream model {#ai-limits}
Under **Shared limits**, select **Set limits** for the Gemini model you want to use (for example `gemini-2.5-flash`). Limits apply to the upstream model and are shared by every alias that points at it: requests per minute and per day, tokens per minute, a daily token cap and, once the cost currency is set, a daily cost cap. An alias can only be enabled for a model that has limits.

### 4. Cost currency: US dollars {#ai-currency}
AI usage, plan allowances and AI credits are measured in US dollars (1 AI credit = US$1). The provider cost currency is fixed to USD; token prices and daily cost caps are entered in US dollars.

### 5. Create an alias and enable it {#ai-alias}
Select **New alias**:

- **Alias code**: what Apps call, for example `gemini-a`. Permanent once created.
- **Upstream model**: chosen from the list verified in step 2.
- **Input price per 1M tokens** and **Output price per 1M tokens** (US$): what Google charges. Both are required to turn the alias on, because every request is charged its token cost at these prices.
- **Max output tokens**, **Max input size (bytes)** and **Held per request (US$)**: held before a request and settled at the actual cost; the form tells you the minimum that covers the largest request.
- **Restrict to specific Apps** and **Require a subscription plan**: leave both off to let every App with AI access use the alias.
- **Enabled**: turn on. Disabled aliases refuse new requests, so an alias that stays disabled is the most common reason Apps get “model unavailable”.

Changing the upstream model later takes effect for new requests without redeploying any App.

### 6. Give people an allowance {#ai-allowance}
A request is served only when the person has AI allowance left (5-hour and weekly windows, measured in US dollars of usage) or Extra AI Credits:

- **You (the Owner)**: set your own limits under **Owner limits** on the Users page. Administrators otherwise have no per-person quota, but the shared limits still apply.
- **Customers**: allowances come from their [AI plan](#ai-plan); Extra AI Credits from top-ups, packs and gifts; reset cards refresh a window. Check a person's balance on **Users › person › Usage**.

### 7. Test a real request {#ai-test}
Sign in to a V2 App that uses Billing AI (for example the sample SubApp from the developer guide, or your own App) with an account that has allowance, and send a short prompt. Then confirm on **AI models**:

- **Recent requests** lists the request with its alias, tokens and result.
- **Last 7 days by alias** adds the usage.
- The person's Usage page shows the remaining percentage of their 5-hour and weekly windows; the request was charged its token cost.

### When an App reports an AI error {#ai-errors}
| Error the App receives | Meaning | What to do |
| --- | --- | --- |
| `ai_unavailable` (503) | Gateway off, credentials missing or provider unreachable | Steps 1–2 |
| `model_unavailable` (404) | The alias doesn't exist or is disabled | Step 5: create it or turn on **Enabled** |
| `model_not_priced` (503) | The alias has no token prices, so requests can't be charged | Step 5: enter both prices |
| `model_not_available_for_plan` (403) | The alias is restricted to other Apps or plans | Step 5: adjust the restrictions, or put the person on a plan |
| `ai_access_denied` (403) | The person or App has no AI access | Step 6 |
| `model_input_limit` (400) | The prompt is larger than the alias input limit | Raise **Max input size** or send less text |
| Allowance exhausted | The 5-hour or weekly window is used up and there are no Extra AI Credits | Wait for the window to refresh, gift credits or a reset card |

## Check the system {#health}

- **System health** lists each dependency and feature switch, and whether it is reachable.
- **Reconciliation** shows payments, orders and refunds whose state needs checking against Stripe, and lets you re-check them.
- **Audit log** records every administrative action with who did it, when and why.

## Get help {#help}

Developer details — APIs, meters and storage contracts — are in the [developer docs](/dev/docs/api.html). Registering an App and its sign-in settings happens in Aryuki Account administration (**Applications**); see the Aryuki Account administrator guide.
