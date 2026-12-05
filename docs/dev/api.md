## 公开商品目录

`GET /v1/catalog` 返回已上架商品及其可用价格。每项包含 `price_code`、`currency` 和以最小货币单位表示的 `unit_amount`。无上架价格时返回 `{"items":[]}`。已发布并符合启用条件的一次性商品使用 HKD Checkout。

## 浏览器入口、资料与通知

使用 `https://billing.aryuki.com/user` 进入 Billing 工作台。Worker 在发送 HTML 前验证 Session。普通用户进入 `/user/{uuid}`，管理员进入 `/dash`。公开首页为 `/`，商城为 `/store`，文档固定在 `/dev/docs` 和 `/user/docs`。SubApp 可通过 `/user?view=usage`、`/user?view=subscriptions`、`/user?view=transactions`、`/user?view=apps`、`/user?view=storage` 等已登记的目标链接到相应页面。服务端按身份决定具体目标。

`GET /v1/me/profile` 和 `GET /v1/me/avatar` 从 AuthCenter 读取当前浏览器会话持有者的资料。`GET /v1/me/notifications?summary=1` 返回 `unread_count` 和最多 8 条未读消息。`POST /v1/me/notifications/read` 接受 JSON `{ "id": "<NOTICE_ID>" }` 或 `{ "all": true }`，写请求需要同源。运营通知依据独立 Billing 权限过滤。公开应用请将用户导向工作台管理通知、资料和账单。

App Registry 支持多个精确 HTTPS Callback URL。保留 App ID，Display Name 可以修改。AI 和存储运营统计经 AuthCenter 管理员页面使用内部 Service Binding 读取，受 App 能力限制。存储统计使用逻辑分配记录，收集时间以界面为准。

## 在后端绑定身份

Auth SDK 支持建立授权请求、服务端兑换授权码、按操作 ID 续签和撤销。BFF 生成与保存 state、PKCE verifier 及本地回跳状态，并验证 state。访客浏览器只持 App Cookie。服务凭证与用户凭证独立，服务凭证留在后端。

Test Access 的旧 CLI 调用由 Auth SDK 的 exchangeTestAccess 和 verifyLegacy 对接，调用者选择已授权的 App。Preview 保持走 AuthCenter 自己的页面和 Cookie。V2 专用 test audience 与 Billing 计量正在按合约适配。

## HTTP 与 Service Binding

同一个客户端可选择 HttpTransport 或 ServiceBindingTransport。使用独立的 Auth/Billing upstream。正式地址为 accounts.aryuki.com、accounts.aryuki.cn 和 billing.aryuki.com、billing.aryuki.cn。按部署配置选用与凭据匹配的 HTTPS origin。同账户 Worker 用具名服务的 Fetch 入口。以下是本地绑定示例，业务路由接通后再用于对应的 staging Worker。

~~~toml
[[services]]
binding = "BILLING_SERVICE"
service = "aryuki-billing-v24-local"
~~~

读取用量使用 BillingClient.usage，查询权益使用 entitlements。固定模型由受控配置提供，自选模型先使用 listModels。AiClient.stream 支持取消信号与消费方结束迭代。流开始后自行重试可能产生新计量，请先按原请求 ID 检查状态。

## 计量、错误和幂等

上传先 reserve，再上传到 App 私有桶并核验对象，最后提交 commit 或 release。特殊 Meter 操作也使用稳定 operation_id。相同操作使用相同 ID 与参数，变更参数视为新操作。客户端不得自报真实对象大小。

标准错误带 code、request_id，可带 retryable 和 Retry-After。认证失败先恢复登录，限流遵守等待时间，幂等冲突检查请求内容。SDK 不会自动重放写入。旧接入先保留既有回调和周期计量，试点通过后按 App 切换。
## PP 私有存储控制面

SubApp 向 Billing 传递 App 服务凭据和同一 audience 的用户令牌。使用 `GET /v1/storage/policies/{appId}` 获取策略版本，`POST /v1/storage/reserve` 预留整个对象的预计字节，`POST /v1/storage/commit` 提交 App 已核验的实际大小、对象版本和 ETag。`renew` 基于会话上限续期，`release` 区分预留取消和已删除对象。写请求的 `Idempotency-Key` 与 `operation_id` 一致。通过 `reservations/{id}`、`allocations/{id}`、`breakdown` 和 `history` 查询所属 App 和当前用户的记录。

文件内容由 SubApp Worker 或其私有桶处理。Billing 承担容量、策略、审计和事务恢复。Service Binding 使用 `https://billing-storage-control.internal`。

## V2.4 本地私有附件试点

已配置的试点 App 通过 Billing Service Binding 访问 `https://billing-storage.internal/v1/storage/`。每次请求携带该 App 对应的 AuthCenter 访问令牌。先用 `POST reserve` 提交 `operation_id`、`object_id`、`generation` 和预计 `bytes`，再对 `PUT upload/{operation_id}` 上传单个二进制对象。初次写入的 generation 为 0，预留 15 分钟有效，每个对象最多 8 MiB。

调用 `POST commit` 时传预留的 `operation_id`。Worker 从 R2 核对实际大小和版本，成功后返回可读对象 ID 和新 generation。可以用同一操作 ID 重试确认。未提交时调用 `POST release` 取消预留。提交后的对象使用 `GET objects/{object_id}` 下载。删除使用 `POST remove`，传 `object_id` 和当前 generation。试点为内部绑定，范围以具体启用环境为准。

## 存储接入检查

有 `storage:admin` 权限的管理员可在 `/admin/storage` 输入 App ID，检查 Billing 已应用的 Registry 版本、存储协议和策略版本。该页面调用 `GET /v1/admin/storage/integration-check?app_id=<APP_ID>`。AuthCenter App 配置页面可执行跨服务检查并保存报告。检查不创建文件、不扣配额、不修改 App 状态。


## App Registry and access ownership

New Apps register with AuthCenter V2. Existing Apps retain legacy authorization and counters until an administrator completes a confirmed conversion. Use Auth SDK for exact Callback/PKCE authorization with server-side renewal. Billing is authoritative for V2 entitlement and resource decisions. Use the registered meter and service scope for writes.

AuthCenter sends private Service Binding commands to Billing. Billing records the operation and revision before acknowledging it. If a storage policy is missing or disabled, create or enable the policy in Billing administration, then retry the same registry command. During initial setup the pending record is inactive. A Lifetime model can initialize a draft awaiting administrator configuration. Checkout requires an independently published product and price. A legacy ACL provides no proof of purchase.
