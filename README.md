# Tab Stratum

Firefox のネイティブタブグループを、リンク元のタブ（opener）との関係で自動的に作る拡張です。
グループ・Window・すべての Window の単位で、タブのスナップショットをブックマークに保存・復元できます。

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

### スナップショット

ポップアップ、タブの右クリックメニュー、キーボードショートカット（`about:addons` で設定）から保存します。
保存先は「その他のブックマーク / Tab Stratum」です。

```
Tab Stratum/
  Groups/<グループ名>/<日時 @端末名>/      グループ単位（keepPerGroup 世代まで保持）
  Windows/<日時 Window @端末名>/[グループ名]/  Window 単位
  Sessions/<日時 全Window @端末名>/Window 1/  すべての Window
```

ブックマークのフォルダを右クリックして「Tab Stratum で復元」を選ぶと、グループの色と名前を付けて開き直します。
タブは読み込まない状態（discarded）で開くので、多くても重くなりません。
ブックマークなので Firefox Sync で他の端末にも同期されます。

## ルールの書き方

設定ページ（ポップアップの「ルールと設定」）で JSON を編集します。

```json
{
  "version": 1,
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
  "snapshot": {
    "rootFolder": "Tab Stratum",
    "deviceName": "laptop",
    "keepPerGroup": 10,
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

`snapshot.exclude` は保存しないタブです。`url`、`host`、`pinned` を書けます（1 つのルール内は AND）。

## 開発

```sh
npm install
npm test          # ルールエンジン・判定・スナップショット計画の単体テスト
npm run build     # dist/ に出力
npm start         # web-ext run で Firefox を起動して読み込む
npm run lint:ext  # web-ext lint
```

`about:debugging` の「一時的なアドオンを読み込む」で `dist/manifest.json` を選んでも動かせます。
