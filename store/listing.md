# Chromeウェブストアへの提出

[デベロッパー ダッシュボード](https://chrome.google.com/webstore/devconsole)に入力する内容です。項目の名前は、実際の画面と少し違うことがあります。

## 手順

1. `node store/pack.mjs` を実行します。`store` フォルダに、提出用のZIPができます。
2. ダッシュボードで「新しいアイテム」（Add new item）を押し、ZIPをアップロードします。
3. 下の内容を、それぞれのタブに入力します。
4. 「審査のため送信」（Submit for Review）を押します。

更新するときは、`extension/manifest.json` の `version` を大きくしてからZIPを作り直し、同じアイテムにアップロードします。使うデータや目的が変わるときは、[プライバシーポリシー](../docs/index.html)と下の内容も直します。

## ストアの掲載情報（Store listing）

**説明（Description）**

```text
登録したサイトの閲覧履歴だけを、ワンクリックで削除します。ほかのサイトの記録には触れません。

【できること】
・消したいサイトを登録しておき、まとめて削除する
・登録せずに、今見ているサイトの分だけをその場で削除する
・消す範囲を選ぶ（サイト全体、サブドメインも含む、このURLから始まるページ、このページだけ）
・消えるページの件数と一覧を、先に確かめる
・アイコンをクリックするだけで、登録したサイトの分をすぐに削除する（設定でオンにしたとき）

【ほかのサイトに影響しない理由】
使っているのは、「このURLの記録を消す」というChromeの命令だけです。期間を指定して消す命令は、同じ時間帯に見たほかのサイトの分まで消えるので、使っていません。

【ご注意】
・ボタンを押すと、確認なしですぐに消えます。元には戻せません。
・1,000ページを消すのに、5〜10秒ほどかかります（パソコンの速さで変わります）。
・Chromeの同期をオンにしていると、ほかの端末からも同じページが消えます。
・Googleアカウントの「マイ アクティビティ」など、サイトの側にある記録は消えません。Cookie、キャッシュ、ブックマーク、ダウンロードの一覧も残ります。

【データの扱い】
消すページを探すために、閲覧履歴と、今見ているページのURLを読み取ります。登録したサイトと、そのサイトで開いたURLの控えは、お使いのパソコンのChromeの中だけに保存します。外部には送信しません。最初に開いたときに、使うデータを表示して同意をお願いします。
```

| 項目 | 内容 |
|---|---|
| カテゴリ（Category） | プライバシーとセキュリティ（Privacy & Security） |
| 言語（Language） | 日本語 |
| ストア アイコン（Store icon） | `extension/icons/128.png` |
| スクリーンショット（Screenshots） | `store/images/screenshot-1.png` から順に |
| プロモーション タイル（小）（Small promo tile） | `store/images/promo.png` |
| ホームページのURL（Homepage URL） | `https://github.com/king-p3nguin/history-pinpoint-delete` |
| サポートのURL（Support URL） | `https://github.com/king-p3nguin/history-pinpoint-delete/issues` |
| 成人向けのコンテンツ（Mature content） | なし |

## プライバシー（Privacy）

審査する人が読む欄なので、英語で入力します。

**単一用途（Single purpose）**: 選んだサイトの閲覧履歴だけを削除する。

```text
Delete the browsing history of only the websites the user has chosen, leaving the history of all other websites untouched.
```

**権限が必要な理由（Permission justification）**

`history`: 消すページを探して、件数と一覧を表示し、1つずつ削除するため。

```text
Deleting browsing history is the single purpose of this extension. It reads the history to find the pages that belong to the websites the user has chosen, shows the user how many there are and lists them, and deletes them one URL at a time with chrome.history.deleteUrl. It never uses deleteRange or deleteAll, so the history of other websites is not affected. All of this happens on the user's device.
```

`storage`: 登録したサイト、設定、登録したサイトで開いたURLの控えを保存するため。

```text
Stores the list of websites the user has registered, the user's settings, and the URLs opened on the registered websites, in chrome.storage.local. The URLs are needed because chrome.history.search does not return redirect URLs, although they stay in the history and appear as suggestions in the address bar. Without this list they could not be deleted. Each URL is removed from the list once it is gone from the history. Nothing leaves the user's device.
```

`unlimitedStorage`: 控えが10MBを超えても、登録や保存ができるようにするため。

```text
The list of URLs opened on the registered websites grows until the user deletes the history. For users who visit those websites heavily, it can exceed the default 10 MB limit of chrome.storage.local. New URLs could then no longer be stored, and the user could no longer register websites.
```

`tabs`: 画面を開いたときに、今見ているページのURLを入力欄に入れるため。`activeTab` では、読み込み中のページなどでURLを受け取れなかった。

```text
When the user clicks the icon, the extension reads the URL of the current tab and fills it in the address box, so that the user can delete or register the website they are viewing with one more click. We tested activeTab instead, but it did not provide the URL when the page had not been painted yet, or when the URL contained a user name and password, so the box stayed empty. This permission is not used to read any other tab, and the extension never reads page content.
```

**リモートコード（Remote code）**: 使用していません（No）。

**データの使用（Data usage）**: 集めるデータの種類は「ウェブ履歴」（Web history）だけを選びます。外部には送信しませんが、パソコンの中だけで使うデータも示す決まりです。続く3つの宣言は、どれも当てはまるのでチェックします。

- 承認された用途以外で、第三者にユーザーデータを売ったり渡したりしない
- アイテムの単一の目的と関係のないことに、ユーザーデータを使ったり渡したりしない
- 信用力の判断や融資のために、ユーザーデータを使ったり渡したりしない

**プライバシーポリシーのURL（Privacy policy）**

```text
https://king-p3nguin.github.io/history-pinpoint-delete/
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
3. Press the red button at the top to delete its history. The result shows how many pages were deleted and how many of other websites remain.
```
