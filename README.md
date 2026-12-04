# Aryuki BillingCenter V2.4

独立的本地 SDK、文档 Worker 和契约验证工作区。服务端尚未接入真实身份、Stripe、Gemini 或新生产资源。

以 Node 22+ 和 npm 为基准。运行 npm ci、npm run build、npm test、npm run test:e2e、npm run pack 及 npm run verify:install。

从本地生成的 public 目录提供 /dev/docs 和 /user/docs。独立内部分区及发布交接见 docs/ops。使用 Wrangler 时仅以 --local 启动 wrangler.jsonc，资源 ID 为本地占位符。有必要设置正式环境时，由所有者建立实际绑定。
