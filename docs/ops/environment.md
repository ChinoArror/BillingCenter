# Billing Center 环境与 Secrets Inventory

Billing Worker 提供用户界面、文档、商品目录读取和正式 Stripe Webhook 收件。D1 与 R2 按环境独立，Kenfil 提供实现参考。外部配置由所有者在工作区 `design/secret.txt` 提供，凭证经 Workers Secrets 注入。

| 名称 | 用途 | 供应和验收 |
|---|---|---|
| `STRIPE_WEBHOOK_SECRET`、`STRIPE_ACCOUNT_ID`、`STRIPE_WEBHOOK_MODE` | 网关验签与按账户、模式分区。 | 正式环境使用 live 模式，签名由已注册的正式端点生成。 |
| `STRIPE_SECRET_KEY` | 将来创建 Checkout、Portal、对账的服务端密钥。 | 正式 API key 已用于创建 Webhook。后续适配器调用时按用途注入 Worker。 |
| `EMAIL` / `EMAIL_FROM` | Cloudflare Email Sending 原生绑定。 | 正式允许发件人 `noreply@billing.aryuki.com`，Billing 通知消费者待实现。 |
| `BILLING_AUTH_SERVICE_TOKEN`、`BILLING_BFF_KEY` | AuthCenter 调用凭证、Billing BFF 会话及 PKCE 密文。 | 每环境生成，Auth 只存服务凭证摘要。二者经 Workers Secrets 注入。 |
| `AUTH_BROWSER_ORIGIN`、`AUTH_CHINA_ORIGIN`、`AUTH_SERVER_ORIGIN` | 认证导航和 Service Binding 的目标。 | 每个 Billing Origin 分别在 Auth 登记精确 `/auth/callback`。Service Binding 始终使用已配置的 Auth 服务。 |
| `USER_QUOTA`、`PROVIDER_RATE` | SQLite Durable Objects。 | 单用户用量、Credits、额度窗口和项目级模型速率限制。计量跨 Worker 接入待试点。 |
| `STRIPE_CHECKOUT_ENABLED`、`AI_GATEWAY_ENABLED` | 写路径放行。 | 正式配置默认关闭。Checkout 首期支持一次性 lifetime 商品，Stripe 版本固定为 `2026-11-18.endive`。AI 需要已核验的 `GEMINI_PROJECT_CODE`、模型及配额。 |
| `STRIPE_PORTAL_ENABLED`、`STRIPE_PORTAL_CONFIGURATION_ID` | Stripe 托管账单管理。 | 正式配置默认关闭。放行前登记当前 Stripe 账户和模式的明确配置 ID，并核验可见功能。没有已确认客户映射时不创建客户。 |
| `SIGNUP_GIFTS_ENABLED`、`SIGNUP_GIFT_SERVICE_TOKEN` | Auth 注册赠送的服务间预留、终态确认及补发。 | 两个 Worker 部署到同一环境，独立高熵 token 通过 Workers Secrets 注入。首批已验证邮箱注册与永久 App 赠送。运营规则管理、第三方首次注册和组合权益继续实施。 |
| `PRIVATE_STORAGE_ENABLED`、`PRIVATE_STORAGE`、`STORAGE_PILOT_APP_ID`、`STORAGE_PILOT_MAX_BYTES`、`STORAGE_PILOT_AUTH_TOKEN` | 试点 App 的私有附件、Owner 校验和用户容量。 | 专用私有 R2。开关只控制新增预留，已有对象保留授权读删。App 账期存储分配、多 App、multipart 与 R2 inventory 对账仍是后续实施。 |
| `AUTH_REGISTRY_SYNC_TOKEN` | AuthCenter 发往 Billing 的 App Storage Registry 版本与只读接入检查。 | 两个 Worker 每环境独立共享。通过受信 Service Binding 使用。 |
| `STORAGE_ALERT_THRESHOLDS` | 存储站内警告阈值。 | 默认百分比 80、90、100，按用户和阈值去重。管理员查看实际容量使用以审计投影和 UserQuotaDO 为准。 |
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

开发版实现租约处理器和受保护的 Checkout URL 发布。消费者回查 Stripe Session、客户、金额、币种、价格及数量，把付款事实和永久权益放在同一 D1 事务。发布开关、真实 Stripe API key、正式商品与币税仍需要上线验收。跨日未知结果保留订单并等待可信回执，商品已下架的迟到 Session 尝试过期。Portal 已接通账户校验与界面。账期、退款和完整退役任务仍待实施。

## 管理商品展示

具备 `catalog:write` 的管理员登录 Billing 后打开 `/admin/catalog`。列表可配置显示状态、排序、标题、简介、徽标和封面。详情可配置显示状态、标题、简介、正文、图片和卖点。界面保存时附带编辑版本，发生冲突时重新加载。每次成功写入均记录管理员 UUID 和变更版本。价格、支付模式和商品生命周期由独立商业数据控制。

## PP 存储部署与回滚

分别部署带 `0008` App Registry 能力的 AuthCenter，以及带 `0010` 与 `0011` 的 Billing。生产启用前先验证 D1 策略版本、同账号 Service Binding、真实 App 容量和专用私有桶。各 App 单独应用 Storage SDK 的 `0001_attachment_sessions.sql`。File API 和 bucket binding 位于 App，Billing 的 PP 接口只接收元数据。

停用新增上传时在 Billing 策略保存禁用版本，同步 App 配置，保留已授权对象下载删除。保存 D1、DO 及 R2 的标识和恢复水位。App 密钥确认失效后再回收遗留对象。现有储存投影可从已保存的使用量事件逐笔核对。管理员 `storage:admin` 可查看逻辑分项、用户预留和投影状态。物理用量缺数据时显示 unknown。预留释放和账本校正遵循实际对账凭据。

本地双 Worker 验收执行工作区 `node design/verify-v2-workers.mjs`。脚本随机生成合成凭证，测试 D1 迁移、Service Binding、Auth 登录与暂停、并发续签、权益、DO 用量和站内阈值通知。该脚本只访问本地 workerd。
