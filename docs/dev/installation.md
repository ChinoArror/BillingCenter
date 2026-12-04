## 构建并打包

在 BillingCenter 根目录执行以下命令。四个包目前为本地预发行版本，请从项目所有者取得实际 tarball。

~~~powershell
npm ci
npm run build
npm test
npm run pack
npm run verify:install
~~~

安装到另一个项目时，一次提供四个 tarball，例子假设调用方与 BillingCenter 同级，各包使用同一版本。shared-types 是三个客户端共同依赖。独立试点可用 npm run verify:install 进行离线安装和示例回归。

~~~powershell
npm install --offline ../BillingCenter/artifacts/aryuki-shared-types-0.1.0-alpha.1.tgz ../BillingCenter/artifacts/aryuki-auth-sdk-0.1.0-alpha.1.tgz ../BillingCenter/artifacts/aryuki-billing-sdk-0.1.0-alpha.1.tgz ../BillingCenter/artifacts/aryuki-ai-sdk-0.1.0-alpha.1.tgz
~~~

## 运行示例与升级

npm run test:e2e 运行 HTTP 与 Service Binding 的合成接入示例，涵盖授权码、用量、文件预留和流式生成。只使用夹具响应。在本项目安装开发依赖并构建后，npm run test:binding 会启动本地 workerd，验证 Consumer Worker 到分立 Auth/Billing 测试 Worker 的实际 HTTP Service Binding，并从 Node 通过环回 HTTP 调用。它使用同一套合成接口。

升级时同批更新四个包、提交应用锁文件并复跑契约。回滚时安装上一批 tarball 并恢复对应锁文件。服务端契约须支持回滚目标版本。

## 发布交接

所有者确认 scope、版本、registry、审计和发布权限后，复核四个 tarball 中仅有 dist、类型、manifest 和文档。本轮所有包仍为 private，以本地分发验收。正式发布由所有者单独执行。
