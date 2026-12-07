---

name: watershed-data-search
description: 流域オープンデータカタログ（KUKAN）から、流域のデータを探して読む。流域 ID を名前や位置から引き、その流域に付いたデータセットを探し、資料の本文や表の中身を読む。「相模川流域のデータを探して」「この地点の流域にどんなデータがある？」「〇〇川の水質の表を見せて」で使う。
---

# 流域のデータを KUKAN から探して読む

このプラグインの MCP は2つです。どちらも読み取りだけで、トークンは要りません。

- `ryuiki-watershed`（流域解決）：流域 ID を ID・名前・位置・図形から引く
- `kukan`（カタログ）：KUKAN のデータセットを検索し、メタデータ・資料の本文・表の中身を読む

## 進め方

1. 流域が話に出たら、`search_watersheds`・`find_watershed_by_location`・`get_watershed` で流域 ID を引く。ID の文字列から親子や水系を推測しない
2. データセットを探す
   - 言葉で探す：`search_datasets` に、カタログの言葉（日本語）で名詞を少しだけ渡す。見つからなければ語を減らすか、言い換える
   - 流域で探す：KUKAN の MCP は流域 ID で絞り込めない。流域に付いたデータセットは、KUKAN の REST API の extras の完全一致で引く（`get_watershed` の結果の流域 ID をそのまま入れる。上の流域で引けば、その中の小流域のデータも当たる）

     ```
     GET https://catalog.ryuiki.org/api/v1/packages?extras_watershed_ids=<流域ID>
     ```

     これは MCP ではなく、自分の環境の Web 取得（fetch・curl など）で行う。Web 取得が使えないときは、この URL を利用者に示し、`search_datasets` で川の名前を引いた結果を「この流域のデータ」と言わない

3. 見つけたデータセットは `get_dataset` で中身を確かめる。組織や分類で絞るときは `list_organizations`・`list_groups`・`list_tags`
4. 読む
   - 資料（PDF・Word など）の本文：`search_passages` で箇所を見つけ、`get_document_outline`・`get_document_section` で前後を読む
   - 表（CSV など）の値：`get_resource`・`get_resource_schema` で列を確かめてから `query_resource`
5. 答えには、ツールが返すデータセット名・資料のページや行・URL を出典として添える。ライセンスはデータセットごとに `get_dataset` で確かめる

## 気をつけること

- 流域 ID は v0（デモ）です。v1 の ID が出るまで、後に残る場所（論文、他のデータの属性など）に v0 の ID を書かない
- 今の KUKAN は検証用です。載っているデータが少なかったり、入れ替わったりします
- 流域は地形から計算したものです。都市部では下水道や水路で実際の水の流れと違うことがあります
- データを登録したいときは、別のプラグイン ryuiki-data-factory を使う
