# Chromeウェブストアへの提出

[デベロッパー ダッシュボード](https://chrome.google.com/webstore/devconsole)に入力する内容です。項目の名前は、実際の画面と少し違うことがあります。

## はじめて提出する前に

- [デベロッパー登録](https://developer.chrome.com/docs/webstore/register)を済ませます。登録料（最初の1回だけ）と、Googleアカウントの2段階認証が必要です。登録したアカウントのメールアドレスは、あとから変えられません。
- ダッシュボードの「アカウント」（Account）で、公開者の名前（Publisher name）と、連絡先のメールアドレス（Contact email）を設定します。どちらもストアのページで誰でも見られるので、普段のアドレスを見せたくないときは、確認のメールを受け取れる別のアドレスにします。取引業者（Trader）かどうかも申告します。取引業者とすると、住所と電話番号も公開されます。
- プライバシーポリシーのページ <https://king-p3nguin.github.io/chrome-history-cleaner/> が開けることを確かめます。このリポジトリの `docs` フォルダを、GitHub Pagesで公開したものです。開けないと、審査に通りません。

## 手順

1. `node store/pack.mjs` を実行します。`store` フォルダに、提出用のZIPができます。
2. ダッシュボードで「新しいアイテム」（Add new item）を押し、ZIPをアップロードします。
3. 下の内容を、それぞれのタブに入力します。
4. 「審査のため送信」（Submit for Review）を押します。審査は、数日から数週間かかります。

## 更新するとき

1. `extension/manifest.json` の `version` を大きくします。使うデータや目的が変わるときは、[プライバシーポリシー](../docs/index.html)と下の内容も直し、変えたところをダッシュボードにも入力します。GitHub Actionsが送るのは、ZIPだけです。
2. コミットし、バージョンと同じ番号のタグを付けて、GitHubに送ります。

   ```powershell
   git tag v1.0.1
   git push origin main v1.0.1
   ```

3. テストに通ると、GitHub Actionsが[Releases](https://github.com/king-p3nguin/chrome-history-cleaner/releases)に提出用のZIPを載せます。ダッシュボードで、同じアイテムにそのZIPをアップロードし、審査に出します。

### ストアへの提出も自動にする

一度だけ次の準備をすると、3のアップロードと提出もGitHub Actionsが行います。最初の提出だけは、手で済ませておく必要があります。パスワードや鍵は、GitHubに預けません。

1. GitHub Actionsが使うアカウント（サービス アカウント）を、[Google Cloud CLI](https://cloud.google.com/sdk/docs/install) で作ります。1行目の `history-cleaner-1234` は、ほかの人と重ならない名前に変えます。

   ```powershell
   $project = "history-cleaner-1234"
   gcloud projects create $project
   gcloud config set project $project
   gcloud services enable chromewebstore.googleapis.com iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com
   gcloud iam service-accounts create chrome-web-store
   gcloud iam workload-identity-pools create github --location=global
   gcloud iam workload-identity-pools providers create-oidc github --location=global --workload-identity-pool=github --issuer-uri="https://token.actions.githubusercontent.com" --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref" --attribute-condition="assertion.repository_id == '1512584655' && assertion.ref.startsWith('refs/tags/v')"
   $number = gcloud projects describe $project --format="value(projectNumber)"
   gcloud iam service-accounts add-iam-policy-binding "chrome-web-store@$project.iam.gserviceaccount.com" --role="roles/iam.workloadIdentityUser" --member="principalSet://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/github/attribute.repository_id/1512584655"
   "projects/$number/locations/global/workloadIdentityPools/github/providers/github"
   "chrome-web-store@$project.iam.gserviceaccount.com"
   ```

   `1512584655` は、このリポジトリの番号です。このアカウントを使えるのは、このリポジトリに `v` で始まるタグを送ったときだけです。

2. ダッシュボードの「アカウント」（Account）で、1の最後に表示されたメールアドレスを、サービス アカウントとして追加します。
3. GitHubのリポジトリの「Settings」→「Secrets and variables」→「Actions」→「Variables」に、次の4つを登録します。

   | 名前 | 値 |
   |---|---|
   | `CWS_PUBLISHER_ID` | ダッシュボードの「アカウント」にある、公開者のID（Publisher ID） |
   | `CWS_ITEM_ID` | ストアのアイテムのID（アルファベット32文字） |
   | `GOOGLE_PROVIDER` | 1の最後に表示された、`projects/` で始まる行 |
   | `GOOGLE_SERVICE_ACCOUNT` | 2で追加したメールアドレス |

提出に失敗したときは、GitHubの「Actions」の記録に、ストアからの返事が残ります。前の版がまだ審査中だったときは、審査が終わってから「Re-run failed jobs」を押すと、提出だけをやり直せます。

## ストアの掲載情報（Store listing）

**説明（Description）**

```text
登録したサイトの閲覧履歴だけを、ワンクリックで削除します。ほかのサイトの記録には触れません。

【できること】
・消したいサイトを登録しておき、まとめて削除する
・履歴画面に出ない転送用のURLも、一緒に削除する（登録したあとに開いた分）
・登録せずに、今見ているサイトの分だけをその場で削除する
・消す範囲を選ぶ（サイト全体、サブドメインも含む、このURLから始まるページ、このページだけ）
・消えるページの件数と一覧を、先に確かめる
・アイコンをクリックするだけで、登録したサイトの分をすぐに削除する（設定でオンにしたとき）

【ほかのサイトに影響しない理由】
使っているのは、「このURLの記録を消す」というChromeの命令だけです。期間を指定して消す命令は、同じ時間帯に見たほかのサイトの分まで消えるので、使っていません。

【ご注意】
・ボタンを押すと、確認なしですぐに消えます。元には戻せません。
・1,000ページを消すのに、5〜10秒ほどかかります（パソコンの速さで変わります）。
・Chromeの同期をオンにしていると、ほかの端末の履歴からも同じページが消えます。
・Googleアカウントの「マイ アクティビティ」など、サイトの側にある記録は消えません。Cookie、キャッシュ、ブックマーク、ダウンロードの一覧も残ります。

【データの扱い】
消すページを探すために、閲覧履歴と、今見ているページのURLを読み取ります。登録したサイトと、そのサイトで開いたURLの控えは、お使いのパソコンのChromeの中だけに保存します。控えは、転送用のURLも消すために使います。外部には送信しません。最初に開いたときに、使うデータを表示して同意をお願いします。

Google Chrome is a trademark of Google LLC. Use of this trademark is subject to Google Permissions.
```

最後の英語の文は、名前に「Google Chrome™」を使うときに必要な[商標の説明](https://developer.chrome.com/docs/webstore/branding)なので、消さずに残します。

| 項目 | 内容 |
|---|---|
| カテゴリ（Category） | プライバシーとセキュリティ（Privacy & Security） |
| 言語（Language） | 日本語 |
| ストア アイコン（Store icon） | `extension/icons/128.png` |
| スクリーンショット（Screenshots） | `store/images/screenshot-1.png` から順に |
| プロモーション タイル（小）（Small promo tile） | `store/images/promo.png` |
| ホームページのURL（Homepage URL） | `https://github.com/king-p3nguin/chrome-history-cleaner` |
| サポートのURL（Support URL） | `https://github.com/king-p3nguin/chrome-history-cleaner/issues` |
| 成人向けのコンテンツ（Mature content） | なし |

## プライバシー（Privacy）

審査する人が読む欄なので、英語で入力します。

**単一用途（Single purpose）**: 選んだサイトの閲覧履歴だけを削除する。

```text
Delete the browsing history of only the websites the user has chosen, leaving the history of all other websites untouched.
```

**権限が必要な理由（Permission justification）**

`history`: 消すページを探して、件数と一覧を表示し、1つずつ削除するため。ページを開いたという通知と、履歴から消えたという通知も、登録したサイトがある間は控えを取るために、画面を開いている間は件数を数え直すために受け取る。

```text
Deleting browsing history is the single purpose of this extension. It reads the history to find the pages that belong to the websites the user has chosen, shows the user how many there are and lists them, and deletes them one URL at a time with chrome.history.deleteUrl. It never uses deleteRange or deleteAll, so the history of other websites is not affected. While at least one website is registered, it also listens to chrome.history.onVisited and chrome.history.onVisitRemoved to keep the list of opened URLs described under "storage" up to date, because redirect URLs can only be learned at the moment they are opened. URLs that do not belong to a registered website are discarded at once and never stored. While the popup is open, it uses the same events to refresh the numbers it shows. All of this happens on the user's device.
```

`storage`: 登録したサイト、設定、登録したサイトで開いたURLの控えを保存するため。

```text
Stores the list of websites the user has registered, the user's settings, and the URLs opened on the registered websites, in chrome.storage.local. The URLs are needed because chrome.history.search does not return redirect URLs, although they stay in the history and appear as suggestions in the address bar. Without this list they could not be deleted. Each URL is removed from the list once it is gone from the history. Nothing leaves the user's device.
```

`unlimitedStorage`: 控えが10MBを超えても、登録や保存ができるようにするため。

```text
The list of URLs opened on the registered websites keeps each URL for as long as it stays in the history. For users who visit those websites heavily, the list can exceed the default 10 MB limit of chrome.storage.local. New URLs could then no longer be stored, and the user could no longer register websites.
```

`tabs`: 画面を開いたときに、今見ているページのURLを入力欄に入れるため。`activeTab` では、読み込み中のページなどでURLを受け取れなかった。

```text
When the user clicks the icon, the extension reads the URL of the current tab and puts it in the input field of its popup, so that the user can delete the history of the website they are viewing, or register that website, with one more click. We tested activeTab instead, but it did not provide the URL when the page had not been painted yet, or when the URL contained a user name and password, so the field stayed empty. This permission is not used to read any other tab, and the extension never reads page content.
```

**リモートコード（Remote code）**: 使用していません（No）。

**データの使用（Data usage）**: 集めるデータの種類は「ウェブ履歴」（Web history）だけを選びます。外部には送信しませんが、パソコンの中だけで使うデータも示す決まりです。続く3つの宣言は、どれも当てはまるのでチェックします。

- 承認された用途以外で、第三者にユーザーデータを売ったり渡したりしない
- アイテムの単一の目的と関係のないことに、ユーザーデータを使ったり渡したりしない
- 信用力の判断や融資のために、ユーザーデータを使ったり渡したりしない

**プライバシーポリシーのURL（Privacy policy）**

```text
https://king-p3nguin.github.io/chrome-history-cleaner/
```

## 配布（Distribution）

| 項目 | 内容 |
|---|---|
| 料金 | 無料 |
| 公開設定（Visibility） | 公開（Public） |
| 地域（Regions） | すべての地域（All regions） |

## テスト手順（Test instructions）

必須ではありません。画面が日本語だけなので、審査する人が迷わないように入れておきます。

```text
No account is needed. The user interface is in Japanese.
1. Open any website, click the extension's icon, and press the button to agree and start (同意して始める).
2. The website is already filled in. Press 登録する to register it.
3. Press the red button at the top to delete its history. The result shows how many pages were deleted and how many pages of other websites remain.
```
