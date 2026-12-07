# ryuiki-data-catalog（RyuikiDataCatalog）

流域オープンデータカタログ（KUKAN）にあるデータを、エージェントから流域で探して読めるようにするプラグインです。

- MCP `ryuiki-watershed`（流域解決）：流域 ID を ID・名前・位置・図形から引く
- MCP `kukan`（カタログ）：KUKAN の読み取りの MCP。データセットの検索・メタデータ、資料の本文、表への問い合わせ
- スキル `watershed-data-search`：流域でデータを探して読む進め方

どちらの MCP も読み取りだけで、**トークンは要りません**。データを KUKAN に登録するときは、別のプラグイン [ryuiki-data-factory](../ryuiki-data-factory/README.md) を使います。

> [!WARNING]
> 流域 ID は v0（デモ）です。v1 の ID が出るまで、後に残る場所に v0 の ID を書かないでください。今の KUKAN は検証用です。

形式は [Agent Plugins](https://agent-plugins.org/) 1.0.0（`plugin.json`・`mcp.json`・`skills/`）と、Claude Code のプラグイン（`.claude-plugin/plugin.json`）の両方です。

## 入れ方

### Claude Code

```
/plugin marketplace add yu23ki14/ryuiki-opendata
/plugin install ryuiki-data-catalog@ryuiki-opendata
```

設定することはありません。

### Claude のアプリ（デスクトップ・Web）

トークンもヘッダーも要りません。マーケットプレイスを追加して、プラグインを入れるだけです。

**1. マーケットプレイスを追加する**

左のメニューの **プラグイン** を開き、右上の **追加** → **マーケットプレイスを追加** を選びます。

![左のメニューのプラグインから、追加 → マーケットプレイスを追加](./images/claude-add-marketplace.png)

**2. リポジトリから追加する**

**リポジトリから追加** を選びます。

![マーケットプレイスを追加のダイアログで、リポジトリから追加](./images/claude-add-from-repository.png)

**3. リポジトリの URL を入れて同期する**

`https://github.com/yu23ki14/ryuiki-opendata`（または `yu23ki14/ryuiki-opendata`）を入れ、**同期** を押します。**自動的に同期** はオンのままにしておくと、プラグインが更新されたときに新しい版に追いつきます。

![リポジトリの URL を入れて同期](./images/claude-repository-url.png)

**4. ryuiki-data-catalog を開く**

プラグインの画面の **追加したマーケットプレイスから** に、**ryuiki-data-catalog** と ryuiki-data-factory が並びます。ryuiki-data-catalog を開きます。

![追加したマーケットプレイスから、ryuiki-data-catalog](./images/claude-catalog-in-list.png)

**5. 追加する**

右上の **追加** を押します。コネクタ `ryuiki-watershed`（流域解決）と `kukan`（カタログ）が **接続済み** になれば完了です。どちらも読み取りだけなので、接続の設定はありません。

![Ryuiki data catalog の画面で、追加と、接続済みの 2 つのコネクタ](./images/claude-catalog-add.png)

**6. 使ってみる**

新しいチャットで、たとえば次のように頼みます。

> 相模川流域にどんなデータがあるか、KUKAN で探して

Claude はスキル `watershed-data-search` に沿って、流域 ID を引き、KUKAN でデータセットを探して読みます。流域 ID でデータセットを引くときは Web 取得を使うので、**設定** → **機能** で **ファイル作成時にインターネットを使用** をオンにし、許可ウェブサイトに `catalog.ryuiki.org` を含めてください（手順は [ryuiki-data-factory の GETTING-STARTED](../ryuiki-data-factory/GETTING-STARTED.md) の 4）。

### Agent Plugins に対応したクライアント

このディレクトリ（`agent-plugins/ryuiki-data-catalog/`）をクライアントの手順に従って読み込みます。

## 自分の MCP 設定に書く

プラグインを使わないクライアントや、別の KUKAN（ローカルの `http://localhost:3000/api/mcp` など）につなぐときは、クライアントの MCP 設定に直接書きます。KUKAN の MCP の経路は `/api/mcp` です（`/mcp` ではありません）。

**Claude Code**

```
claude mcp add --transport http kukan https://catalog.ryuiki.org/api/mcp
claude mcp add --transport http ryuiki-watershed https://resolver.ryuiki.org/mcp
```

**Codex**（`~/.codex/config.toml`）

```toml
[mcp_servers.kukan]
url = "https://catalog.ryuiki.org/api/mcp"

[mcp_servers.ryuiki-watershed]
url = "https://resolver.ryuiki.org/mcp"
```

**Cursor**（`mcp.json`）

```json
{
  "mcpServers": {
    "kukan": { "url": "https://catalog.ryuiki.org/api/mcp" },
    "ryuiki-watershed": { "url": "https://resolver.ryuiki.org/mcp" }
  }
}
```

**Claude Chat（Web）・Cowork**：設定 → コネクタ → カスタムコネクタを追加で、上の URL を 1 つずつ登録します。認証は「なし」です。

## 流域でデータセットを引く

KUKAN の MCP は、流域 ID での絞り込みを持っていません。流域に付いたデータセットは、KUKAN の REST API の extras の完全一致で引きます。流域タグには自分と祖先の流域 ID が入っているので、上の流域の ID で引くと、その中の小流域のデータも当たります。

```
GET https://catalog.ryuiki.org/api/v1/packages?extras_watershed_ids=<流域ID>
```

## URL について

| 用途                               | URL                                  |
| ---------------------------------- | ------------------------------------ |
| MCP `ryuiki-watershed`（流域解決） | `https://resolver.ryuiki.org/mcp`    |
| MCP `kukan`（カタログ、検証用）    | `https://catalog.ryuiki.org/api/mcp` |
| REST API（KUKAN、検証用）          | `https://catalog.ryuiki.org/api/v1/` |
| KUKAN の画面（検証用）             | <https://catalog.ryuiki.org/>        |
| 流域マップ（ブラウザで流域を見る） | <https://map.ryuiki.org/>            |

## ライセンス

MPL-2.0。データセットのライセンスと出典は、KUKAN のデータセットごとに書かれています。流域データのクレジットとライセンスは、流域解決の結果に含まれます。
