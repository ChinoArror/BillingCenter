# 内部实施与交接

仅供本地源码与审核。生成公开文档的脚本只读取 docs/dev 和 docs/user 的显式页面清单。此目录不复制到 Worker assets。

两个本地 Wrangler 文件的 UUID 属于占位符，不能用于生产。生产部署、Stripe 真实对象、DNS、迁移与 SDK registry 由所有者批准后依清单实施。

上架前补齐 V2 身份、服务授权、支付收件、数据库交易和计量调度。保留相应阶段的日志摘要、幂等证据及回滚记录。当前 fixtures 不连接生产服务。


## V2 App Registry handoff

Review the AuthCenter command ID and revision, the billing_app_version_commands receipt and the Auth activation audit. Repair a missing storage policy before retrying the same command. Verify the paid-entitlement mapping individually. Catalog draft creation and publication are separate operations.

Billing grants management scopes independently from AuthCenter. Test a centrally authenticated administrator with the intended scopes and a separate ordinary user. Verify a compatible rollback can read V2 identity and retains Billing ownership.
