## 官方SDKをインストールしてください。

0.1.0-alpha.2は、アプリスコープの削除、PPの付属方法、およびBillingBrowserClientから同一オリジンのBillingページからCheckoutまたはPortalを起動する機能をサポートしています。

Auth、Billing、Storageは`0.1.0-alpha.2`；他の4つのパッケージは`0.1.0-alpha.1`です。これらはGitHub Packagesから`aryuki-dev`組織を介して読み込まれます。プロジェクト`.npmrc`に以下の内容を追加してください：

~~~ini
@aryuki-dev:registry=https://npm.pkg.github.com
~~~

PowerShellで以下のコマンドを実行してください。Git Bashは`npm`を使用して同じパラメータを実行できます。GitHub Packagesにログインする際は、パッケージアクセス権限を持つ`read:packages`のPATを使用してください。

~~~powershell
npm.cmd login --scope=@aryuki-dev --auth-type=legacy --registry=https://npm.pkg.github.com
npm.cmd install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.2 @aryuki-dev/billing-sdk@0.1.0-alpha.2
~~~

プロジェクトは必要に応じて`@aryuki-dev/ai-sdk`、`@aryuki-dev/storage-sdk`、`@aryuki-dev/transfer-client`、および`@aryuki-dev/storage-vue`をインストールできます。パッケージリンク、Cloudflare Workersのビルド設定、および実行可能な例は、[AuthCenter SDK統合ガイド](https://accounts.aryuki.com/dev/docs/en/sdk-packages-and-subapp-integration)で提供されています。

## ビルド、パッケージ化、検証

BillingCenterのルートディレクトリで以下のコマンドを実行してください。最初の4つはローカルチェックであり、最後の1つはレジストリインストールおよび例実行用の別プロジェクトを作成します。

~~~powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
npm.cmd run pack
npm.cmd run verify:install
npm.cmd run verify:install -- --published
~~~

`npm.cmd run test:e2e`はHTTPとService Binding間の共有契約を検証します。`npm.cmd run test:binding`はローカルworkerdを介して別々のfixture Workersを呼び出します。アップグレードの際は新しいlockファイルを提出し、統合を再実行し、ロールバックの際は以前のlockファイルを復元し、サーバーとの互換性を持つ契約を復元します。

パブリッシュには別途認証が必要です。tarballのdist、宣言、必要なマイグレーションまたはマニフェスト、およびドキュメントを確認し、各バージョンごとに依存関係と権限を確認した後、依存関係順に公開してください。レジストリ経由で実際にインストールされたバージョンは`npm view <package>@<version> version --registry=https://npm.pkg.github.com`を使用して確認できます。
