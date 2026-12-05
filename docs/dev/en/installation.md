## Install the official SDK

0.1.0-alpha.2 supports App scope revocation, PP attachment methods, and launching Checkout or Portal via BillingBrowserClient from the same-origin Billing page.

Auth, Billing, Storage are `0.1.0-alpha.2`; the other four packages are `0.1.0-alpha.1`. They are read via GitHub Packages from the `aryuki-dev` organization. In project `.npmrc`, add:

~~~ini
@aryuki-dev:registry=https://npm.pkg.github.com
~~~

Use the following command in PowerShell. Git Bash can execute the same parameters using `npm`. When logging into GitHub Packages, use a `read:packages` PAT with package access permissions.

~~~powershell
npm.cmd login --scope=@aryuki-dev --auth-type=legacy --registry=https://npm.pkg.github.com
npm.cmd install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.2 @aryuki-dev/billing-sdk@0.1.0-alpha.2
~~~

The project may install `@aryuki-dev/ai-sdk`, `@aryuki-dev/storage-sdk`, `@aryuki-dev/transfer-client`, and `@aryuki-dev/storage-vue` as needed. Package links, Cloudflare Workers Builds configurations, and runnable examples are available at [AuthCenter SDK Integration Guide](https://accounts.aryuki.com/dev/docs/en/sdk-packages-and-subapp-integration).

## Build, Package, and Validate

Run the following command in the BillingCenter root directory. The first four are local checks; the last creates a separate project for registry installation and example execution.

~~~powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
npm.cmd run pack
npm.cmd run verify:install
npm.cmd run verify:install -- --published
~~~

`npm.cmd run test:e2e` validates shared contracts between HTTP and Service Binding. `npm.cmd run test:binding` invokes separate fixture Workers via local workerd. During upgrades, submit new lock files and re-run integration; during rollbacks, restore the previous lock file and server-compatible contract.

Publishing requires separate authorization. Review the tarball’s dist, declarations, necessary migrations or manifest, and documentation; confirm dependencies and permissions per version, then publish in dependency order. The actual installed version via Registry can be checked using `npm view <package>@<version> version --registry=https://npm.pkg.github.com`.
