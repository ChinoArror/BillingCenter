# 内部实施与交接

仅供本地源码与审核。生成公开文档的脚本只读取 docs/dev 和 docs/user 的显式页面清单。此目录不复制到 Worker assets。

两个本地 Wrangler 文件的 UUID 属于占位符，不能用于生产。生产部署、Stripe 真实对象、DNS、迁移与 SDK registry 由所有者批准后依清单实施。

上架前补齐 V2 身份、服务授权、支付收件、数据库交易和计量调度。保留相应阶段的日志摘要、幂等证据及回滚记录。当前 fixtures 不连接生产服务。


## V2 App Registry handoff

Review the AuthCenter command ID and revision, the billing_app_version_commands receipt and the Auth activation audit. Repair a missing storage policy before retrying the same command. Verify the paid-entitlement mapping individually. Catalog draft creation and publication are separate operations.

Billing grants management scopes independently from AuthCenter. Test a centrally authenticated administrator with the intended scopes and a separate ordinary user. Verify a compatible rollback can read V2 identity and retains Billing ownership.

## One-time payments and refunds

Checkout accepts HKD prices for the configured Stripe account. Quote amounts use cents. Adaptive Pricing is disabled and the Worker validates the currency and total on the Stripe session. Checkout can be enabled with an empty catalog.

Review duplicate, incorrect, unfulfilled and other authorized refund requests by order ID. A permitted operator issues the approved amount against the original Charge in Stripe Dashboard and records the case reason. Billing consumes refund.created, refund.updated and refund.failed and checks the current Refund and Charge objects. The Refunds page at /dash/refunds and its history API GET /v1/admin/refunds require the payments:refund scope. Partial refunds preserve the original grant. A completed full refund revokes the grant for that order. A later reversal requires a manual access review. Subscription refunds, dispute outcomes and compensation are managed separately.

Disable STRIPE_CHECKOUT_ENABLED to stop creating new Checkout sessions. Leave the webhook and reconciliation active for in-flight payments and refunds.
