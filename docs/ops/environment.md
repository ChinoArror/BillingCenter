# Billing Center 环境与 Secrets Inventory

当前公开文档 Worker 只读取 `ASSETS`，D1 与 R2 为独立本地绑定。商业、AI 与内部签名是 V2 预留。Kenfil 只作类型、变量名与实现参考。外部配置待所有者在 `design/secret.txt` 录入，不将值传入文档或前端。

| 名称 | 用途 | 供应和验收 |
|---|---|---|
| `STRIPE_SECRET_KEY`、`STRIPE_WEBHOOK_SECRET` | Kenfil `src/stripe-service.ts` 的同名条目，Billing 已实现回调验签与入箱，Checkout 和履约仍待接线。 | 所有者提供隔离的账户、test/live scope、对应 endpoint signing secret、版本。缺失仅阻塞 Stripe 环境验证。 |
| `GEMINI_API_KEY` | AI Studio 适配器计划名，当前 Worker 未调用。 | 所有者提供隔离测试 key、目标 Project、允许模型和配额，按适配器锁定。 |
| `BILLING_SIGNING_KEY` | 内部签名预留。 | 本地可生成，明确 issuer/audience/轮换门禁后接入。每环境独立。 |
| `DB`、`BILLING_ASSETS`、`ASSETS`、未来 `AUTH` | API/D1、私有 R2、站点静态资源与内网 Service Binding。 | 新 D1/R2/DO 和关联资源各环境独立，生产建资源需批准。 |
| `STRIPE_API_VERSION`、V2 服务公开地址 | 版本与环境定位配置。 | 此类是普通变量。禁止通过 SDK 客户端覆盖 provider API version、向客户端发送密钥。 |

`scripts/init-local-secrets.ps1` 只创建独立本地随机内部值。正式目标只用 Cloudflare Workers Secrets 注入真实敏感值，操作前获部署许可。CI 对目标仓库历史、暂存区、站点产物和 SDK 做脱敏扫描。禁止在测试环境挪用生产凭证或自动触发对外支付。

[Cloudflare Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

## Cloudflare 部署环境

cloud 对应 aryuki-billing-worker，D1 使用 aryuki-billing-v2-db，R2 使用 aryuki-billing-v2-assets。国际站 billing.aryuki.com，ESA 专用回源 billing-origin.aryuki.com。访问 Auth 使用 AUTH_SERVICE。当前上线的是引导版本，包含健康检查和公开双文档入口。注册赠送 D1 代码已本地验证，等待 Auth 持久事实接入。
## Stripe 回调接收

计划的正式地址为 https://billing.aryuki.com/v1/webhooks/stripe。Stripe 创建事件目标的 API 直接返回签名密钥，可由部署流程注入。收到的签名原文仅用于验证；D1 按 Stripe 账号、模式和事件 ID 持久保存用于后续查询和重放的元数据。入箱保留 pending 状态，履约消费者仍待接入。配置账号 STRIPE_ACCOUNT_ID、模式 STRIPE_WEBHOOK_MODE 和对应端点的 STRIPE_WEBHOOK_SECRET 后才接收事件；测试和 live 使用独立环境与端点。
