# 内部实施与交接

仅供本地源码与审核。生成公开文档的脚本只读取 docs/dev 和 docs/user 的显式页面清单。此目录不复制到 Worker assets。

两个本地 Wrangler 文件的 UUID 属于占位符，不能用于生产。生产部署、Stripe 真实对象、DNS、迁移与 SDK registry 由所有者批准后依清单实施。

上架前补齐 V2 身份、服务授权、支付收件、数据库交易和计量调度。保留相应阶段的日志摘要、幂等证据及回滚记录。当前 fixtures 不连接生产服务。


## V2 App Registry handoff

Review the AuthCenter command ID and revision, the billing_app_version_commands receipt and the Auth activation audit. Repair a missing storage policy before retrying the same command. Verify the paid-entitlement mapping individually. Catalog draft creation and publication are separate operations.

Billing grants management scopes independently from AuthCenter. Test a centrally authenticated administrator with the intended scopes and a separate ordinary user. Verify a compatible rollback can read V2 identity and retains Billing ownership.

## One-time payments and refunds

Checkout accepts HKD prices for the configured Stripe account. Quote amounts use cents. Adaptive Pricing is disabled and the Worker validates the currency and total on the Stripe session. Checkout can be enabled with an empty catalog.

Review duplicate, incorrect, unfulfilled and other authorized refund requests by order ID. With `STRIPE_ADMIN_REFUNDS_ENABLED`, the platform Owner can use **Issue an HKD refund** at `/dash/refunds` after signing in again to AuthCenter. An authorized Stripe Dashboard operator can also use the original Charge there. Billing verifies current Refund and Charge objects, records partial and full refunds, and revokes only the order's grant after a successful full refund. A later reversal requires a manual access review.

`/dash/refunds` and `/dash/disputes` require `payments:refund`. An unknown refund remains linked to its original operation. Check the existing request in Billing and in Stripe and reconcile the original result before considering any other action. Billing uses read-only Stripe lookups and eventually flags unresolved requests for review. Set `STRIPE_ADMIN_REFUNDS_ENABLED=false` to suspend new refund commands while retaining receipt processing.

The dispute ledger verifies the original Charge, PaymentIntent and paid order. It shows evidence deadlines and current status. Submit evidence through the Stripe Dashboard. Dispute evidence, access changes and subscription refunds follow their separate approval rules. [Stripe Disputes API](https://docs.stripe.com/api/disputes/object) · [Stripe Refunds API](https://docs.stripe.com/api/refunds/create)

The scheduled reconciliation first checks signed receipts and then inspects older unpaid Checkout orders. It looks up the existing Stripe Session by ID or by a verified customer and matching Aryuki operation metadata. A recovered open Session requires the original quote, line item and live product generation before reusing the URL. Retired or mismatched open sessions are held and expired when Stripe permits. No matching record or an ambiguous result leaves the original intent pending without a second create request. [Stripe Checkout Sessions API](https://docs.stripe.com/api/checkout/sessions/list)

Disable STRIPE_CHECKOUT_ENABLED to stop creating new Checkout sessions. Leave the webhook and reconciliation active for in-flight payments and refunds.
