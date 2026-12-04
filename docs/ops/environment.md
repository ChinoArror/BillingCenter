# Billing Center 环境与 Secrets Inventory

Billing Worker 提供用户界面、文档、商品目录读取和正式 Stripe Webhook 收件。D1 与 R2 按环境独立，Kenfil 提供实现参考。外部配置由所有者在工作区 `design/secret.txt` 提供，凭证经 Workers Secrets 注入。

| 名称 | 用途 | 供应和验收 |
|---|---|---|
| `STRIPE_WEBHOOK_SECRET`、`STRIPE_ACCOUNT_ID`、`STRIPE_WEBHOOK_MODE` | 网关验签与按账户、模式分区。 | 正式环境使用 live 模式，签名由已注册的正式端点生成。 |
| `STRIPE_SECRET_KEY` | 将来创建 Checkout、Portal、对账的服务端密钥。 | 正式 API key 已用于创建 Webhook。后续适配器调用时按用途注入 Worker。 |
| `EMAIL` / `EMAIL_FROM` | Cloudflare Email Sending 原生绑定。 | 正式允许发件人 `noreply@billing.aryuki.com`，Billing 通知消费者待实现。 |
| `GEMINI_API_KEY` | AI Studio 适配器计划名，当前 Worker 未调用。 | 所有者提供隔离测试 key、目标 Project、允许模型和配额，按适配器锁定。 |
| `BILLING_SIGNING_KEY` | 内部签名预留。 | 本地可生成，明确 issuer/audience/轮换门禁后接入。每环境独立。 |
| `DB`、`BILLING_ASSETS`、`ASSETS`、未来 `AUTH` | API/D1、私有 R2、站点静态资源与内网 Service Binding。 | 新 D1/R2/DO 和关联资源各环境独立，生产建资源需批准。 |
| `STRIPE_API_VERSION`、V2 服务公开地址 | 版本与环境定位配置。 | 此类是普通变量。禁止通过 SDK 客户端覆盖 provider API version、向客户端发送密钥。 |

`scripts/init-local-secrets.ps1` 只创建独立本地随机内部值。正式目标只用 Cloudflare Workers Secrets 注入真实敏感值，操作前获部署许可。CI 对目标仓库历史、暂存区、站点产物和 SDK 做脱敏扫描。禁止在测试环境挪用生产凭证或自动触发对外支付。

[Cloudflare Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

## Cloudflare 部署环境

`cloud` 对应 `aryuki-billing-worker`，D1 使用 `aryuki-billing-v2-db`，R2 使用 `aryuki-billing-v2-assets`。国际站为 `billing.aryuki.com`，ESA 专用回源为 `billing-origin.aryuki.com`。访问 Auth 使用 `AUTH_SERVICE`。当前引导版提供 Vue 用户界面、健康检查、只读商品目录和双文档入口。注册赠送数据层已本地验证，等待 Auth 持久事实接入。
## Stripe 回调接收

正式端点是 `https://billing.aryuki.com/v1/webhooks/stripe`。已订阅 Checkout 完成、异步成功、异步失败和会话过期四类事件。收到的原始请求只用于验签。Checkout 创建方必须写入 `metadata.aryuki_service=billing` 与 `metadata.aryuki_order_id`，收件器只为带此标记的 Checkout 保存最小元数据。未来消费者须另外核对本地订单、Stripe 对象与订单快照。D1 按账号、模式和事件 ID 保存入箱记录，状态保持 `pending`。生产验证未产生真实扣款。 [Stripe 创建 Webhook](https://docs.stripe.com/api/webhook_endpoints/create)
