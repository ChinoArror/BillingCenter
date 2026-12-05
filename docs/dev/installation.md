## 安装正式 SDK

Auth、Billing、Storage 的 0.1.0-alpha.2 是未发布候选。候选采用 App 范围撤销、PP attachment 方法，以及仅限 Billing 同源页面使用的 BillingBrowserClient Checkout/Portal。下文 GitHub Packages 指令仍用于已发布版本。

七个预发行包的版本统一为 `0.1.0-alpha.1`，通过 GitHub Packages 上 `aryuki-dev` 组织的包读取授权安装。在项目 `.npmrc` 添加：

~~~ini
@aryuki-dev:registry=https://npm.pkg.github.com
~~~

在 PowerShell 使用以下命令。Git Bash 使用 `npm` 执行相同参数。GitHub Packages 登录时使用具备包访问权限的 `read:packages` PAT。

~~~powershell
npm.cmd login --scope=@aryuki-dev --auth-type=legacy --registry=https://npm.pkg.github.com
npm.cmd install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.1 @aryuki-dev/billing-sdk@0.1.0-alpha.1
~~~

项目可按需安装 `@aryuki-dev/ai-sdk`、`@aryuki-dev/storage-sdk`、`@aryuki-dev/transfer-client` 和 `@aryuki-dev/storage-vue`。各包链接、Cloudflare Workers Builds 配置和可运行示例见 [AuthCenter SDK 接入指南](https://accounts.aryuki.com/dev/docs/en/sdk-packages-and-subapp-integration)。

## 构建、打包与验证

在 BillingCenter 根目录使用以下命令。前四条为本地检查，最后一条创建独立项目从 Registry 安装及运行示例。

~~~powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
npm.cmd run pack
npm.cmd run verify:install
npm.cmd run verify:install -- --published
~~~

`npm.cmd run test:e2e` 验证 HTTP 与 Service Binding 的共享合约。`npm.cmd run test:binding` 通过本地 workerd 调用分立的 fixture Workers。升级时提交新的锁文件并重跑接入，回滚时恢复上一版锁文件及服务端兼容契约。

发布需另行授权。复核 tarball 中的 dist、声明、必要的迁移或 manifest 与文档，确认各版本的依赖与权限后按依赖顺序发布。Registry 安装的实际版本可用 `npm view <package>@<version> version --registry=https://npm.pkg.github.com` 检查。
