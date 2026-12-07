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

1. **カスタマイズ** → **プラグイン** → **追加** → **マーケットプレイスを追加** で `yu23ki14/ryuiki-opendata` を追加する
2. 一覧の **ryuiki-data-catalog** を追加する
3. **設定** → **プラグイン** → **ryuiki-data-catalog** で、2 つのコネクタ（`ryuiki-watershed`・`kukan`）をそのまま接続する。ヘッダーは要りません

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
