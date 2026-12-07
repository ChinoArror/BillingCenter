---
title: Administrator guide
summary: Everyday Billing administration — find a customer, send a gift, refund an order, set prices and plans, and check system health.
updated: 2026-12-07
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
2. **Recipient:** search for the person by name or email.
3. **What to give:** choose an App, extra AI credits or a reset card, and fill in the amount or expiry if asked.
4. **Review and send:** Billing shows exactly what the person will receive. Add an audit reason, then send.

**Expected result:** The gift appears in the person's workspace and they get a notification. The gift and your reason are recorded in the **Audit log**.

**Registration gifts** are given automatically when someone creates an account with an eligible registration code. Configure them under **Registration gifts**; the feature only runs when it is turned on for the deployment.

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

## Set prices and plans {#prices-plans}

- **Prices:** set the default lifetime price for Apps and override it for a single App. Changes apply to new purchases only.
- **Subscription plans:** create a plan for an App in four steps — App, plan details, monthly and yearly prices, review. New plans are created as drafts; select **Put on sale** once every required item is complete.
- **Products:** edit what the Store shows for an App — name, description and highlights — with a live preview.

> [!IMPORTANT]
> Billing never invents prices, taxes or currencies. Enter only amounts that have been approved. Prices are stored in the smallest currency unit.

## Meters, AI models and storage {#resources}

- **Meters** count work an App does, such as exports or projects. Each meter has a code, a unit and a per-person limit.
- **AI models** shows the provider check, the models verified for use, aliases Apps call, and shared limits. A failed check means the model list could not be read; it does not mean there are no models.
- **Storage** sets how much each App may store per person and what happens after a plan ends.

## Check the system {#health}

- **System health** lists each dependency and feature switch, and whether it is reachable.
- **Reconciliation** shows payments, orders and refunds whose state needs checking against Stripe, and lets you re-check them.
- **Audit log** records every administrative action with who did it, when and why.

## Get help {#help}

Developer details — APIs, meters and storage contracts — are in the [developer docs](/dev/docs/api.html).
