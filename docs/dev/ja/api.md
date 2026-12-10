---
title: API と連携リファレンス
summary: エンドポイント、トランスポート、ID の紐付け、メーター、ストレージ、サブスクリプション、AI エイリアスを、Billing の実装に合わせて説明します。
updated: 2026-12-10
---

## 公開製品カタログ {#catalog}
`GET /v1/catalog` はリストされた製品とその利用可能な価格を返します。各アイテムには `price_code`、`currency`、および最小通貨単位での価格として `unit_amount` が含まれます。リストされた価格が存在しない場合は `{"items":[]}` を返します。公開され、アクティベーション条件を満たした場合、一時的なアイテムは HKD Checkout を使用します。

## ブラウザからの入口、プロフィール、通知 {#browser-entry}
`https://billing.aryuki.com/user` を使用して請求管理ダッシュボードにアクセスします。ワーカーはセッションを検証した後、HTML を送信します。通常ユーザーは `/user/{uuid}` を使用し、管理者は `/dash` を使用します。公開ホームページは `/`、マーケットプレイスは `/store`、ドキュメントは固定で `/dev/docs` および `/user/docs` です。サブアプリは登録されたターゲット（例：`/user?view=usage`、`/user?view=subscriptions`、`/user?view=transactions`、`/user?view=apps`、`/user?view=storage` など）を介して対応するページにリンクできます。サーバー側ルーティングは識別者に基づいて特定のターゲットを決定します。

`GET /v1/me/profile` および `GET /v1/me/avatar` は、現在のブラウザセッション保持者のプロファイルを AuthCenter から読み取ります。`GET /v1/me/notifications?summary=1` は `unread_count` および最大 8 の未読メッセージを返します。`POST /v1/me/notifications/read` は JSON フォーマットの `{ "id": "<NOTICE_ID>" }` または `{ "all": true }` を受け取り、書き込みリクエストは同じオリジンを必要とします。運用通知は独立した請求権限によってフィルタリングされます。公開アプリケーションは、通知、プロファイル、および請求の管理のためにユーザーにダッシュボードへ案内する必要があります。

アプリケーション登録は複数の正確な HTTPS カリブレーション URL をサポートします。アプリIDは保持し、表示名は変更可能です。AIおよびストレージ運用統計は、AuthCenter管理者ページから内部サービスバインディングを介して読み取ります。ストレージ統計は論理アロケーションレコードを使用し、収集時間はインターフェースに基づきます。

## バックエンドでの ID 紐付け {#identity-binding}
認証SDKは、操作IDを用いて認証リクエストの開始、サーバー側での認証コードの交換、更新およびキャンセルをサポートします。BFFは状態、PKCE検証者、およびローカルリダイレクト状態を生成・保存し、状態を検証します。ゲストブラウザはApp Cookieのみを保持します。サービス認証情報とユーザー認証情報は独立しており、サービス認証情報はバックエンドに残存します。

既存CLIによるテストアクセス呼び出しが、Auth SDKのexchangeTestAccessおよびverifyLegacyを経由し、呼び出し側が承認済みアプリを選択します。プレビューはAuthCenterの独自ページとCookieを使用し続けます。V2の専用テスト対象者および請求メトリクスは契約に基づいて調整中です。

## HTTP とサービスバインディング {#transports}
`HttpTransport` または `ServiceBindingTransport` を使用します。AuthCenter と Billing の本番オリジンは、それぞれ `https://accounts.aryuki.com` と `https://billing.aryuki.com` です。認証情報に対応する HTTPS オリジンを指定してください。同じアカウント内の Worker では、以下のサービスバインディングを使用できます。

~~~toml
[[services]]
binding = "BILLING_SERVICE"
service = "aryuki-billing-v24-local"
~~~

使用量はBillingClient.usageにより読み取り、権限はentitlementsを経由して照会します。固定モデルは制御された設定により提供されます。ユーザーが選択するモデルは、まずlistModelsを使用します。AiClient.streamはキャンセルシグナルおよびコンシューマー側のイテレーション終了をサポートします。ストリーム開始後、リトライは新しいメトリクスを生成する可能性があります。状態は元のリクエストIDで確認してください。

## 計測、エラー処理、冪等性 {#metering-errors}
アップロードプロセス：まず予約し、次にアプリのプライベートバケットにアップロードし、オブジェクトを検証し、最後にコミットまたは解放します。特殊メトリクス操作もstable operation_idを使用します。同一操作は同じIDとパラメータを使用し、パラメータの変更は新しい操作とみなされます。クライアントは実際のオブジェクトサイズを自発的に報告してはいけません。

標準エラーにはコードとrequest_idが含まれ、再試行可能およびRetry-Afterが含まれる場合がある。認証失敗時はログインを再取得する。リミット超過は待機時間後に処理される。一意性衝突チェックはリクエスト内容を基に実施される。SDKは書き込みを自動再送しない。legacy統合は既存のカallbackと定期測定を維持し、パイロットフェーズは承認後Appスイッチで移行する。
## PPプライベートストレージコントロールプレーン {#private-storage}
SubAppはアプリサービス認証情報とユーザートークンを同じaudienceでBillingに送信する。`GET /v1/storage/policies/{appId}`でポリシー版を取得し、`POST /v1/storage/reserve`で対象オブジェクトのバイト推定量を予約し、`POST /v1/storage/commit`で検証済み実際サイズ、オブジェクト版、およびETagを送信し、`renew`でアプリのセッションクォータを更新し、`release`で予約オブジェクトのキャンセルと削除を区別する。書き込みリクエストは`Idempotency-Key`および`operation_id`が一致する必要がある。`reservations/{id}`、`allocations/{id}`、`breakdown`、`history`を使用して関連アプリおよび現在のユーザー記録を照会する。

ファイルコンテンツはSubApp Workerまたはそのプライベートバケットによって処理される。Billingは容量、ポリシー、監査、およびトランザクション回復を担当する。サービスバインディングは`https://billing-storage-control.internal`を使用する。

## V2.4ローカルプライベートアタッチパイロット {#attachment-pilot}
配置されたパイロットアプリはBillingサービスバインディングを介して`https://billing-storage.internal/v1/storage/`にアクセスする。各リクエストはアプリに対応するAuthCenterアクセストークンを含む。まず、`POST reserve`を介して`operation_id`、`object_id`、`generation`、および推定`bytes`を送信し、次に`PUT upload/{operation_id}`を介して単一バイナリオブジェクトをアップロードする。初期生成は0であり、予約15分の有効期間であり、各オブジェクトは8 MiBまで制限される。

`POST commit`を呼び出す際は、保留用の`operation_id`を渡してください。作業者はR2から実際のサイズとバージョンを確認し、成功した場合に読み取り可能なオブジェクトIDと新しい世代を返します。同じ操作IDを用いて再確認を試行できます。提出前に保留をキャンセルするには`POST release`を使用してください。提出されたオブジェクトは`GET objects/{object_id}`を介してダウンロードしてください。削除は`POST remove`を用いて、`object_id`と現在の世代を渡して行います。パイロットは内部で結合されており、スコープは特定の有効環境に限定されています。

## ストレージ上限超過 {#storage-removals}
保存データがストレージ上限を超えたままの場合（ストレージプランの終了など）、Billing は新しい予約を停止し、本人に通知し、期限（既定 30 日）の後、
オーナーが設定した順序で上限を超える分のファイルを選びます。App は `GET /v1/storage/removals?app_id={appId}`（他のストレージ制御呼び出しと同じ認証情報。
SDK: `storageRemovals(appId, options)`）で一覧を取得します。各項目についてファイルを削除し、通常どおり `POST /v1/storage/release`
（`resource_type: allocation`、`reason: object_deleted`）で割り当てを解放してください。本人が App を開いたとき、または App 独自のスケジュールで呼び出します。
本人が上限内に戻った場合や管理者が期限を延長した場合、依頼は自動的に取り消されます。

## ストレージアクセスチェック {#storage-access}
`storage:admin`権限を持つ管理者は、`/admin/storage`を介してアプリIDを入力し、レジストリバージョン、ストレージプロトコル、および請求による適用されたポリシー版を確認できます。ページは`GET /v1/admin/storage/integration-check?app_id=<APP_ID>`を呼び出します。AuthCenterアプリ設定ページは、跨サービスチェックを行い、報告書を保存できます。チェックはファイルを作成せず、クォータを消費せず、アプリのステータスを変更しません。


## アプリレジストリおよびアクセス所有権 {#app-registry}
新規アプリはAuthCenterのV2に登録されます。既存アプリは、管理者が確認した変換を完了するまで、旧式の認証およびカウンターを保持します。Auth SDKを使用して、サーバー側での更新を伴う正確なCallback/PKCE認証を実行してください。請求はV2権限およびリソース決定の最終決定者です。書き込みには登録されたメーターとサービススコープを使用してください。

AuthCenterは、請求にプライベートなサービス結合コマンドを送信します。請求は操作およびリビジョンを記録し、承認する前に確認します。ストレージポリシーが欠落または無効である場合は、請求管理画面でポリシーを作成または有効化し、同じレジストリコマンドを再試行してください。初期設定では、保留中の記録は無効です。ライフタイムモデルは、管理者の設定を待つドラフトを初期化できます。チェックアウトには独立して公開された製品と価格が必要です。旧式ACLは購入証明を提供しません。

## 汎用メーターとリセットカード {#meters-reset-cards}
AuthCenter のレジストリでビジネスメーター（`agent`、`compute`、`items`、`custom`）を宣言した App には `meter:report` スコープが付与されます。Billing の管理者は AdminDash の Meters で各メーター（`app_id` + `meter_code`、消費型または占有型、ユーザーごとの付与量、予約の有効期間）を定義します。変更のたびに新しいバージョンが作成されます。

以下は、App 向けのユーザーアクセストークンと App のサービス認証情報（`x-aryuki-service-authorization`）を付けて呼び出します。

| メソッド | パス | 本文またはクエリ |
| --- | --- | --- |
| `GET` | `/v1/meters/balance` | `app_id`、`meter_code` |
| `POST` | `/v1/meters/reserve` | `app_id`、`meter_code`、`operation_id`、`quantity`、任意で `business_object` |
| `POST` | `/v1/meters/commit` | `app_id`、`meter_code`、`operation_id`、`actual_quantity`（予約量以下） |
| `POST` | `/v1/meters/release` | `app_id`、`meter_code`、`operation_id`、任意で `reason` |
| `POST` | `/v1/resets/redeem` | `app_id`、`card_id`、`operation_id` |

書き込みでは必ず `operation_id` と同じ値を `Idempotency-Key` に指定します。同じコマンドを再送すると元の結果が `duplicate: true` 付きで返り、同じ ID を異なる内容で使うと `409` になります。確定されなかった予約は有効期間の経過後に失効し、数量が戻ります。`meter_exhausted`（`429`）には利用可能な数量が含まれます。ユーザーは `GET /v1/me/reset-cards`（Billing セッションまたは Billing のベアラートークン）でカードを一覧できます。リセットカードはプランの利用枠だけを変更し、追加 AI クレジットは変更しません。`reset_not_needed`（`409`）はリセットする利用分がないことを示し、カードは残ります。

billing SDK（0.1.0-alpha.3）では `meterBalance`、`reserveMeter`、`commitMeter`、`releaseMeter`、`resetCards`、`redeemReset` として提供されます。

## 登録ギフト {#registration-gifts}
ギフトコードは、Billing の管理画面で保存済みギフトから作成します（Gifts › Send a gift › As codes、`grants:write`）。任意の有効期限付きの 1 回限りのコードをまとめて発行します。利用者はサインイン後に `POST /v1/me/gift-codes/redeem`（Redeem gift code ページ）でコードを利用します。各コードは 1 回だけ使え、保存済みギフトを通常のギフトとして付与します。管理者はこれを取り消せます（未使用分は回収されます）。コードは利用のために SHA-256 ハッシュで、管理者が確認・エクスポートできるよう暗号化（`GIFT_CODE_KEY`）して保存されます。AuthCenter の登録コードはアカウントを作成するだけで、ギフトは付きません。

## サブスクリプション {#subscriptions}
Billing 管理者は AdminDash の「Subscriptions」で App ごとにサブスクリプションを定義します。1 つの App に複数のプランを設定でき、各プランに月額・年額の価格（HKD、最小通貨単位）、猶予日数、権利の説明を持たせます。プランの状態は `draft`、`active`、`disabled`、`retired` です。有効な価格が 1 つ以上あり、Stripe の Product と Price が同期済みの場合にのみ有効化できます。価格を変更すると新しい価格バージョンが作成され、既存のサブスクリプションは変わりません。プランを終了すると Stripe のオブジェクトはアーカイブされ、履歴は保持されます。

有効なプランは `GET /v1/catalog` に `sub-<plan>-month` と `sub-<plan>-year` の価格コードで表示されます。購入は Billing サイトから同じ `POST /v1/checkout/session`（数量 1）を使います。同じ App で有効なサブスクリプションがある間は、2 つ目を開始できません。支払い済みの請求明細ごとに、期間終了日と猶予日数までの App アクセスが 1 回だけ付与されます。解約すると、アクセスは終了時刻までに制限されます。一覧は `GET /v1/me/subscriptions`（Billing セッションまたは Billing ベアラートークン）、または billing-sdk 0.1.0-alpha.3 の `BillingClient.subscriptions()` で取得します。アクセス判定には `entitlements` を使ってください。

**プラングループ。** 各プランには `plan_group` があります: `app`（App 独自のサブスクリプション。App と本人ごとに有効なものは 1 つ）、`ai`（Pro や Max などのプラットフォーム AI プラン。5 時間と週の利用枠をマイクロドルで持ち、1 人 1 つ）、`storage`（プラットフォームのストレージプラン。`entitlement.storage_bytes`、1 人 1 つ、AI プランと併用可）。プラットフォームプランは Billing のシステム App `billing` に属し、カタログに `plan_group` 付きで表示されます。`GET /v1/me/subscriptions` は `plan_group`、予約中の `pending_plan_id`、`change_options`（同じグループの他のプラン。`direction` は `upgrade` または `downgrade`）を返します。`POST /v1/me/subscriptions/{subscription}/change`（`{plan_id, confirm: true}`、Billing セッション）は、日割りの Stripe 請求で今すぐアップグレード（支払い後に適用）するか、期間末へのダウングレードを予約します。現在のプランを選ぶと予約中のダウングレードが取り消されます。

**AI の利用単位。** 利用枠、追加 AI クレジット、AI リクエストの請求は、プロバイダー原価のマイクロドルです: 1 AI クレジット = 1 米ドル = 1,000,000 単位。リクエストにはエイリアスの単価でトークン原価が請求され、生成レスポンスの `billed_units` はその原価です。

## 複数アカウント {#multiple-accounts}
AuthCenter はブラウザーごとに最大 5 つのサインイン済みアカウントを保持します。AuthCenter または Billing のアバターメニュー、または `/accounts/choose` で、パスワードなしで切り替えられます。各アカウントはサーバー側に独自のセッションを持ちます。アカウントの一覧とセッション単位の番号（`/user/0`、`/user/1` など）はサーバー側に保存され、ブラウザーにはその一覧を識別するランダムな HttpOnly Cookie だけが保存されます。ブラウザーに表示されるアカウント識別子は不透明な値です。切り替えとサインアウトのリンクはすべて署名付きで、約 10 分で期限切れになります。1 つのアカウントからのサインアウト（アプリからの `POST /api/logout` を含む）では、ブラウザーのほかのアカウントは維持され、別のアカウントが自動で有効になることもありません。`POST /api/logout?all=1` または「すべてのアカウントからサインアウト」ですべて終了します。

SubApp での対応は任意です。

- `authorize` は `prompt=select_account`（アカウント選択）、`prompt=login`（アカウントの追加）、`prompt=none`（ページを表示せず `login_required` を返す）を受け付けます。指定できる値は 1 つだけです。
- App セッションの主体（subject）は変わりません。リフレッシュしても、サインインしたアカウントのままです。
- 切り替えを検知するには、登録済みのコールバックのオリジンから `GET /api/accounts/active?client_id=<app>` を呼び出します。応答は `{ signed_in, account_hint }` です。このヒントを、base64url(SHA-256(`<client_id>:<sub>`)) の先頭 22 文字と比較してください。一致しない場合は App セッションを削除し、新しいサインインを開始します。Billing はこの処理を `/auth/account-changed` で行います。
- App が他のアカウントやその識別子を受け取ることはありません。

auth-sdk `0.1.0-alpha.4`（リポジトリで準備済み、未公開）では、`authorizeUrl` に `prompt` が追加され、`accountHint`、`checkActiveAccount`、`watchActiveAccount`、`accountChooserUrl` が加わります。

## 買い切り価格 {#lifetime-pricing}
App が Lifetime として登録または変換されると、Billing はプラットフォームの既定の買い切り価格（初期値 HKD 200、Stripe の金額 `20000`、1 回払い）で商品を準備します。管理者は既定価格の変更、App ごとの上書き価格の設定、販売の表示・非表示の切り替えができます。変更は次回の準備時、または明示的な「Apply price」で適用されます。既存の商品、完了済みの購入、付与済みのアクセスが遡って変わることはありません。

既存（Legacy）の App は AuthCenter で変換します（**Applications → App → Convert to V2**）。ウィザードは 3 つのステップで構成されます。

1. **Configure**：識別情報、コールバック、アクセスモデル（無料、買い切り、サブスクリプション、制限付き）、リソースメーター、ストレージポリシー、サービス認証情報を設定します。
2. **Pricing**：Billing からプラットフォームの既定価格、App の上書き価格、サブスクリプションプランを読み込みます。理由を付けて上書き価格を保存するか、既定価格に戻せます。
3. **Review**：取り消しできない変換の前に、商業的な影響（従来の許可、永続的な付与、商品、注文、ストレージ）を表示します。

変換後に **Publish to Stripe** を実行すると、有効な金額で Stripe のライブ環境に Product と 1 回払いの Price が作成されます。顧客への請求は発生しません。繰り返し実行しても重複は作成されません。AuthCenter は非公開の Service Binding（`POST /v1/internal/apps/pricing`、アクション `read`、`set_override`、`provision`）で Billing に接続します。すべての変更は AuthCenter 管理者を `auth-admin:<id>` として監査記録に残します。サブスクリプションプランの価格は Billing の **Subscriptions** で管理します。

**AuthCenter のリスクレビュー。** AuthCenter は非公開の Service Binding（`POST /v1/internal/ai/risk-review`、Bearer `AUTH_REGISTRY_SYNC_TOKEN`）で、リスクのあるログインやセキュリティイベントを AI モデルにレビューさせることができます。リクエストにはモデルのエイリアスとイベントのシグナルのみを含みます（認証情報は含みません）。管理者枠を使用し（ユーザーのクォータは消費しません）、プロバイダーのレート制限は適用され、AI 使用量にはアプリ `auth-center`、ユーザー `admin` として記録されます。エイリアス（既定は `risk-review`）を **AI models** でモデルに割り当ててください。割り当てるまで、AuthCenter は内部スコアのみを使用します。

## AI モデルエイリアス {#ai-aliases}
App はモデルエイリアス（例: `gemini-a`）を呼び出します。管理者は AdminDash の「Models」で、再デプロイなしにエイリアスを Gemini Developer API の上流モデルに割り当てます。各エイリアスには使用量の重み（課金単位 = プロバイダーのトークン数 × 重み ÷ 100、切り上げ）、最大入力・出力、任意の App およびサブスクリプションプランの許可リスト、任意のトークン単価があります。プロバイダーの制限（1 分あたりのリクエスト数とトークン数、1 日あたりのリクエスト数、同時実行数、任意の 1 日あたりのトークン上限とコスト上限）は上流モデルごとに設定され、同じモデルを指すすべてのエイリアスで共有されます。`GET /v1/models` は呼び出し元が利用できるエイリアスのみを返し、利用できないエイリアスは `model_not_available_for_plan`（`403`）を返します。`generate` は `usage.total_tokens` と `usage.billed_units` を返します。
