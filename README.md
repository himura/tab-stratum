# Tab Stratum

Firefox のネイティブタブグループを、リンク元のタブ（opener）との関係で自動的に作る拡張です。
タブグループを「プロジェクト」としてブックマークに記録して片付け、あとで同じグループとして開き直せます。

- 対応: Firefox 142 以降（デスクトップ）
- 設計メモ: [Tab Stratum 設計・実現可能性調査](https://claude.ai/artifact/BTZVqZj3W8XfYJh7DntWTr)

## できること

### 自動グループ化

1. あるタブのリンク（または `window.open`）から新しいタブが開かれると、元のタブのグループに入ります。
2. 元のタブがグループに入っていなければ、元のタブと新しいタブで新しいグループを作ります。
3. 次のタブは対象外です。
   - 新しいタブ（Ctrl+T）、ブックマークや外部アプリから開かれたタブ（元のタブがない）
   - ピン留めされたタブから開かれたタブ（グループ化するとピンが外れるため）
   - 別の Window に開かれたタブ
   - 自動グループから手で外したタブ・手で解散したグループのタブから開かれたタブ
   - ルールで `skip` になったタブ（グループの間に入ってしまった場合は外します）
4. `browser.tabs.insertAfterCurrent` が `true` だと、グループ内で Ctrl+T で開いたタブや外部アプリから開いたタブを、Firefox がそのグループに入れます。
   Tab Stratum はこれらのタブをグループから外します。セッション復元や「閉じたタブを開き直す」で戻ったタブは、元のグループのまま残します。残したいときは `grouping.keepNewTabsInGroup` を `true` にします。

ポップアップから一時停止と、直前の自動グループ化の取り消しができます。

### 片付ける

タブグループは、保存するとプロジェクトになります。開いている間はタブグループ、片付けた後はブックマークフォルダです。
ブックマークに書き込むのは、片付けるか保存を実行したときだけです。自動では保存しません。

ポップアップの「このグループ」「この Window」「すべての Window」から確認画面を開きます。
タブの右クリックメニューとキーボードショートカット（`about:addons` で設定）も、同じ確認画面を開きます。

- 確認画面で、グループ単位・タブ単位でチェックを外せます。外したタブは保存も閉じもしません。
- 「保存したタブを閉じる」を外すと、閉じずに保存だけします。
- 「完了にする」を付けると、フォルダを `Done/` に移します。
- グループに入っていないタブは `Unsorted/<日時 @端末名>/` に保存します。
- 除外ルール（`tidy.exclude`）に当てはまるタブは、保存も閉じもしません。既定ではピン留めタブと `about:` のページです。

タブを閉じるのは、ブックマークに書いたあとでフォルダを読み直し、全部入っていることを確かめてからです。
1 枚でも欠けていたら何も閉じません。閉じた直後は、ポップアップの「元に戻す」で開き直せます。

```
Tab Stratum/
  Projects/<プロジェクト名>/        進行中・片付け済み（入れ子にできます）
  Unsorted/<日時 @端末名>/          グループに入っていなかったタブ
  Done/<プロジェクト名>/            完了
```

保存済みのプロジェクトをもう一度片付けると、同じフォルダを差分で更新します。フォルダは名前ではなく ID で見分けるので、同じ名前の別のグループを片付けても上書きしません。
プロジェクトを全部開いていた場合は、閉じたタブのブックマークを消します。一部だけ開いていた場合は、足すだけです。
上書き前の状態は、この端末の中に `tidy.keepHistory` 世代まで残します（今は取り出す画面がありません）。

### 復元

ポップアップの「プロジェクト」の一覧から復元します。ブックマークのフォルダを右クリックして「Tab Stratum で復元」でも同じです。

- 名前と色を付けたグループとして開きます。タブは読み込まない状態（discarded）で開くので、多くても重くなりません。
- 一覧でタブのチェックを外すと、選んだタブだけ開きます。
- すでに開いているプロジェクトは、新しく開かずにそのグループを表示します。
- 復元してもフォルダは残ります。`Done/` のプロジェクトを復元すると `Projects/` に戻します。
- ブックマークなので Firefox Sync で他の端末にも届きます。色はこの端末だけに保存するので、他の端末では名前だけで復元します。

## ルールの書き方

設定ページ（ポップアップの「ルールと設定」）で JSON を編集します。

```json
{
  "version": 2,
  "grouping": {
    "enabled": true,
    "default": "group",
    "title": "{opener.host}",
    "keepNewTabsInGroup": false,
    "rules": [
      { "name": "動画はまとめない", "when": { "target": { "host": "*.youtube.com" } }, "action": "skip" },
      { "name": "検索結果は検索語で", "when": { "opener": { "host": ["www.google.*", "duckduckgo.com"] } }, "action": "group", "title": "{opener.query}" },
      { "name": "別サイトへのリンクはまとめない", "when": { "sameSite": false }, "action": "skip" }
    ]
  },
  "tidy": {
    "rootFolder": "Tab Stratum",
    "deviceName": "laptop",
    "keepHistory": 10,
    "exclude": [{ "url": "about:*" }, { "pinned": true }, { "host": "mail.google.com" }]
  }
}
```

ルールは上から順に評価し、最初にマッチしたものを使います。どれにもマッチしなければ `grouping.default` です。

| 条件 (`when`) | 意味 |
| --- | --- |
| `target.host` / `opener.host` | 新しいタブ・元のタブのホスト。`*.example.com` は `example.com` も含む |
| `target.url` / `opener.url` | URL の glob（`*` が任意の文字列）。`/.../` と書くと正規表現 |
| `sameSite` | 元のタブと同じサイト（登録ドメイン）か |
| `sameContainer` | 同じコンテナ（Multi-Account Containers）か |
| `openerGroup` | 元のタブのグループ: `grouped`（true/false）、`title`、`color` |

1 つの条件に複数の項目を書くと AND、配列で書いた値は OR です。

| `action` | 動作 |
| --- | --- |
| `group` | 元のタブのグループに入れる。元のタブがグループに入っていなければ新しく作る |
| `skip` | グループに入れない |

グループ名（`title`）には `{opener.title}`、`{opener.host}`、`{opener.query}`（検索語）、`{target.title}`、`{target.host}` が使えます。
空になったときは元のタブのホスト名を使います。

`tidy.exclude` は片付けの対象にしないタブです。`url`、`host`、`pinned` を書けます（1 つのルール内は AND）。

## 開発

```sh
npm install
npm test          # ルール・判定・片付けの計画の単体テストと、ブラウザを模したテスト
npm run build     # dist/ に出力
npm start         # web-ext run で Firefox を起動して読み込む
npm run lint:ext  # web-ext lint
```

`about:debugging` の「一時的なアドオンを読み込む」で `dist/manifest.json` を選んでも動かせます。
