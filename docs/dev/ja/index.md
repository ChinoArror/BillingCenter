---
title: 開発者向け Billing
summary: サブアプリを Aryuki Billing に接続し、利用権と利用量の確認、購入への案内、処理の計測を行います。
updated: 2026-12-10
---

Aryuki Billing は、V2 App を誰がどれだけ使えるかを決めます。サブアプリは Aryuki Account でサインインさせ、サインイン中の人が何を利用できるかを Billing に問い合わせます。価格、プラン、ギフト、返金は App 側ではなく Billing で管理します。

## Billing が App に提供するもの {#capabilities}

| 目的 | 使うもの | 実行場所 |
| --- | --- | --- |
| この人は App を使えるか | `BillingClient` の利用権と利用量 | バックエンド |
| 残りの利用枠はどれだけか | `BillingClient.usage()` | バックエンド |
| 購入・サブスクリプションへの案内 | ストアへのリンク、または Billing オリジン上の `BillingBrowserClient.checkout()` | ブラウザー |
| エクスポートなど処理回数の計測 | メーター：予約してから確定または解放 | バックエンド |
| ファイル保存 | ストレージポリシーと予約 | バックエンド |
| 共有上限付きの AI | エイリアス経由の `AiClient`（米ドル建ての利用量で請求。1 AI クレジット = 1 米ドル） | バックエンド |
| ストレージが上限を超えたままの人のファイルを削除する | `storageRemovals()` の後、各割り当てを解放 | バックエンド |

> [!IMPORTANT]
> サービス資格情報はバックエンドだけに置きます。ブラウザーが持つのは App 自身のセッション Cookie だけです。サービストークンをクライアント側のコードに含めないでください。

## クイックスタート {#quickstart}

Cloudflare Worker のバックエンドを Billing に接続し、サインイン中の人の利用量を読み取る手順です。App が Aryuki Account に V2 App として登録済みであることを前提とします。

**始める前に**

- App ID、サービス資格情報、完全一致の HTTPS コールバック URL（**Aryuki Account → 管理 → Applications** で確認）。
- Node.js 20 以降と、非公開パッケージ `@aryuki-dev` へのアクセス権（[SDK のインストール](/dev/docs/installation.html)を参照）。

1. **パッケージをインストールします。** プレリリース版はバージョンを固定します。

   ```powershell
   npm install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.3 @aryuki-dev/billing-sdk@0.1.0-alpha.3
   ```

2. **Aryuki のサービスをバインドします。** 同じ Cloudflare アカウントの Worker は、サービスバインディングで AuthCenter と Billing に接続します。それ以外のバックエンドは、公開 HTTPS オリジンと `HttpTransport` を使います。

   ```toml
   [[services]]
   binding = "AUTH"
   service = "<auth-center-worker-name>"

   [[services]]
   binding = "BILLING"
   service = "<billing-worker-name>"
   ```

3. **バックエンドでサインインコードを交換します。** Aryuki Account がコード付きでコールバックに戻したら、サインイン開始時に保存した PKCE verifier と一緒に交換します。

   ```js
   import { AuthClient } from '@aryuki-dev/auth-sdk';
   import { ServiceBindingTransport } from '@aryuki-dev/shared-types';

   const auth = new AuthClient(new ServiceBindingTransport(env.AUTH), env.APP_ID);
   const { access_token } = await auth.exchange(
     { code, verifier, redirectUri: 'https://app.example.com/callback' },
     { serviceToken: env.APP_SERVICE_TOKEN },
   );
   ```

4. **Billing に問い合わせます。**

   ```js
   import { BillingClient } from '@aryuki-dev/billing-sdk';

   const billing = new BillingClient(new ServiceBindingTransport(env.BILLING));
   const usage = await billing.usage({ accessToken: access_token, serviceToken: env.APP_SERVICE_TOKEN });
   // usage.session.remaining_percent, usage.weekly.resets_at, usage.extra_credits.available
   ```

**期待される結果：** `usage` には 5 時間枠と週間枠が含まれ、それぞれ `remaining_percent`（0〜100）と `resets_at`（ISO 形式の時刻、初回利用前は `null`）を持ちます。追加 AI クレジットの残高も含まれます。

> [!TIP]
> 実際のアカウントを使わずに試すには、Billing リポジトリのフィクスチャ例を実行します。`npm run test:e2e` は同じ呼び出しを `HttpTransport` と `ServiceBindingTransport` の両方で実行します。

## Billing へのリンク {#workspace-links}

アカウント画面を App 内に作り直さず、Billing にリンクしてください。サインイン中の人に合ったワークスペースを Billing が選びます。

| リンク | 開く画面 |
| --- | --- |
| `https://billing.aryuki.com/store` | 公開ストア |
| `https://billing.aryuki.com/user?view=usage` | 利用量 |
| `https://billing.aryuki.com/user?view=subscriptions` | サブスクリプション |
| `https://billing.aryuki.com/user?view=transactions` | 購入と返金 |
| `https://billing.aryuki.com/user?view=apps` | 利用できる App |
| `https://billing.aryuki.com/user?view=storage` | ファイルストレージ |

## 予定: 統合メーターのパイロット（保留中） {#planned-metering}

> [!NOTE]
> **状態: 保留中。** 必要なサービス（販売可能なリソースとしてのエージェント実行、計算、アイテム）はまだ提供されていません。現時点では利用できません。

**目的。** AI トークンとストレージ以外の作業も同じ方法で課金します。App が Billing のメーターに作業を報告し、本人のプランや購入でそれを賄い、Billing が利用量と上限を表示します。

**サービス提供後の計画。**

1. 既存の App メーター（予約し、確定または解放）で **一度に 1 つのパイロット** を行います: エージェント実行（完了したタスクごとに 1 回）、計算（実行秒数）、アイテム。
2. **2 つの App が同じ単位で同じサービスを提供する場合にだけ共有メーター** を使い、それ以外は App ごとのメーターのままにします。
3. **販売可能にする:** リソースを一回限りの購入（カスタム商品）またはサブスクリプションの特典（プラットフォームプランの一部）として提供し、本人の **利用状況** ページに表示します。
4. **テスト:** 同時呼び出しでも予約が上限を超えないこと、解放で予約が戻ること、利用量が App ごとに記録されること、返金では未使用の分だけが取り消されること。

それまでは、作業を数える必要がある App は、1 人あたりの上限を持つ[メーター](/dev/docs/api.html)を使ってください。

## 次のステップ {#next}

- [SDK のインストール](/dev/docs/installation.html)：パッケージのバージョン、レジストリへのアクセス、検証。
- [API と連携リファレンス](/dev/docs/api.html)：エンドポイント、トランスポート、メーター、ストレージ、サブスクリプション、AI エイリアス。
- [SubApp 連携の全手順](https://accounts.aryuki.com/dev/docs/ja/subapp-integration-v2)：V2 の完全な手順（登録フォーム、サインイン、プロフィール付きトークン、Billing、ストレージ、公開前チェック）と Legacy App との違い。
- [Aryuki Account 開発者ドキュメント](https://accounts.aryuki.com/dev/docs/ja)：サインイン、サイレント更新、複数アカウント。
