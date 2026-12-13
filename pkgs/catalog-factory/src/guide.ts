/**
 * The registration guide (登録の手引き): what a draft must satisfy, never how
 * to produce it (docs/catalog-factory-plan.md). Served as the MCP resource
 * `guide://registration` and by the `read_guide` tool. `validate_draft`
 * (issue #33) checks the same rules, so change both together.
 */

export const GUIDE_URI = "guide://registration";

/** Hard limits of KUKAN v0.51.1 that the rules depend on. */
export const LIMITS = {
  fileMb: 100,
  geojsonMapMb: 32,
  nameMaxLength: 100,
} as const;

export const NAME_PATTERN = /^ws-[a-z0-9._-]+$/;

/**
 * KUKAN's licence IDs (`/api/3/action/license_list` of the test KUKAN,
 * v0.51.1, checked 2026-12-13) with what each is for in the guide.
 * `validate_draft` only checks that `licenseId` is one of these (a typo
 * check); which one fits the source is the agent's call.
 */
export const KUKAN_LICENSES = {
  "CC-BY-4.0": "CC BY 4.0（既定）",
  "CC-BY-SA-4.0": "CC BY-SA 4.0",
  "ODbL-1.0": "ODbL 1.0",
  "ODC-BY-1.0": "ODC-By 1.0",
  "CC0-1.0": "CC0 1.0",
  "PDDL-1.0": "ODC PDDL 1.0",
  "GJSTU-2.0":
    "政府標準利用規約（第2.0版）。CC BY 4.0 と互換なので、加工したデータは CC-BY-4.0 でよい",
  "OGL-UK-2.0": "Open Government Licence 2.0（英国）",
  "GFDL-1.3-no-cover-texts-no-invariant-sections": "GFDL 1.3",
  "other-open": "その他（オープン）",
  "other-at": "その他（表示）",
  "other-pd": "その他（パブリックドメイン）",
  "CC-BY-NC-4.0": "CC BY-NC 4.0（商用利用不可）",
  "other-nc": "その他（商用利用不可）",
  "other-closed":
    "その他（オープンでない：再配布・改変の禁止、利用条件が不明など）",
  notspecified: "指定なし。使わない（validate_draft が誤りにする）",
} as const;

/** clip: how far (m) the data may reach outside the clip units before tag_watersheds warns (the grid is ~30 m). */
export const CLIP_TOLERANCE_M = 30;

/** point / admin-overlap: a unit sharing less than `minRatio` of the data's area, or less than `minM2`, only touches it. */
export type OverlapThresholds = { minRatio: number; minM2: number };
export const OVERLAP_DEFAULTS: OverlapThresholds = {
  minRatio: 0.01,
  minM2: 100,
};

export function guideText(o: {
  clipVersion: string;
  clipCredit: string;
  overlap?: OverlapThresholds;
}) {
  const overlap = o.overlap ?? OVERLAP_DEFAULTS;
  return `# 流域オープンデータ 登録の手引き

このサーバーは、流域のデータを KUKAN に**非公開の下書き**として登録するための入口です。人が KUKAN の画面で下書きを確かめて公開します。公開と削除はできません。

この手引きは「登録するものが何を満たすか」だけを書きます。元データの探し方・取得・変換・切り出し・分割は、あなた（エージェント）が中身を見て、自分の環境と道具で決めてください。

## 役割

- **あなた**：元データを探して取得し、中身を見て手順を決め、加工する。題名・説明・列の説明を書く。処理の記録を残す
- **このサーバー**：この手引き、正本の流域ポリゴン（\`get_watershed_geometry\`）、流域タグの計算、決まりごとの検査、KUKAN の下書きへの書き込み
- **流域 ID を名前や位置から引く**：流域解決の MCP（watershed-api）を使う。ID の文字列から親子や水系を推測しない

## 決まりごと

### データセット

- \`name\` は \`ws-\` で始め、英小文字・数字・\`.\` \`_\` \`-\` だけで ${LIMITS.nameMaxLength} 文字まで（\`${NAME_PATTERN.source}\`）。同じものを取り直すときは同じ名前を使う
- **ライセンスはあなたが決め、利用者に確認せずに登録まで進める。** このサーバーのツールは元データのライセンスの良し悪しを確かめない。このカタログは誰でも見られる完全オープンな場を想定していない（権限で見られる人を限る）。だから CC BY 4.0 で出せない元データも、実態に合ったライセンス ID を付ければ登録できる。配布ページの利用条件を読み、次の順に \`license_id\` を決める
  1. CC BY 4.0 で出せるもの（CC BY 4.0、公共データ利用規約 PDL1.0、政府標準利用規約 2.0 など CC BY 4.0 と互換のもの）→ \`CC-BY-4.0\`（既定）
  2. ほかのオープンなライセンスのもの → そのライセンスの ID（ODbL は \`ODbL-1.0\`、CC BY-SA は \`CC-BY-SA-4.0\`、CC0 は \`CC0-1.0\` など）。継承（share-alike）の条件があるものは CC BY 4.0 にできない
  3. 商用利用不可のもの → \`CC-BY-NC-4.0\`（元が CC BY-NC 4.0 のとき）か \`other-nc\`（それ以外）
  4. 再配布や改変が禁じられているもの、利用条件が配布ページに書いていないもの → \`other-closed\`
  - 1・2 に当たらない独自の規約でも、出典の表示などの条件だけで商用利用も再配布もできるもの → \`other-at\`（4 にしない）
  - 商用利用不可で再配布も禁じられているものは 3 の ID にする
  - 記録ごとにライセンスが違うデータは、ライセンスごとに別のデータセットに分けるか、いちばん厳しい条件の ID を付ける。どちらにするかもあなたが決める
  - \`source_license\` には元データのライセンスを、配布ページの表示のとおりに書く（再配布の禁止などの条件も）。公開する人がこれと \`license_id\` を見て確かめる。利用条件は \`license_id\` と \`source_license\` で伝わるので、説明（\`notes\`）には書かない
  - 迷ったら、より厳しい側の ID を付けて登録し、終わったときの報告でそう伝える。登録を止めて確認を求めない
  - 条件を読むときの注意：
    - 同じ提供元でも、データごと・年度や版ごとに条件が違うことがある。サイト全体の規約ではなく、使うデータの配布ページの表示で決める
    - サイトの規約の外にあるもの（ロゴ、第三者が権利を持つ写真や図、他の機関の地図を使ったもの）は、規約がオープンでも 4 にする
    - サイトが転載を断っていても、同じ提供元がオープンデータのカタログで同じデータを出していれば、そちらを使って 1 や 2 にできる
    - 同じ提供元のページどうしで条件が食い違うときは、厳しい側に合わせる。古い一覧や紹介記事より、今の規約のページを信じる
- 組織は「流域オープンデータ」で、サーバーが入れる。出典は組織ではなく extras の \`credit\` に書く

KUKAN のライセンス ID（\`validate_draft\` はこれ以外の ID を誤りにする）：

| ID | 内容 |
| --- | --- |
${Object.entries(KUKAN_LICENSES)
  .map(([id, label]) => `| \`${id}\` | ${label} |`)
  .join("\n")}

### 説明（notes）

説明は、利用者やエージェントが「求めるデータセットがあるか」を探すときに読むもの。KUKAN は説明をベクトル化して検索に使う。探す人が、使えるかどうかを判断できることだけを短く書く（目安は 200〜400 字）。

書くこと：

- **何のデータか**：対象、件数、期間（調査の年や時点）、場所。場所は流域名や地名など、探す人が使う言葉で書く（流域 ID は書かない）
- **使う人がつまずく注意**：位置の精度、調査の時期や地点数の偏り、欠けている年や範囲、元データの定義の癖（種の合算など）
- **使いどころ**：何を見る・調べるのに使えるか。組み合わせると役に立つデータセットがあれば、その名前

書かないこと（ほかの場所にあり、説明に写すと長くなるだけで探しやすくならない）：

| 書かないこと | ある場所 |
| --- | --- |
| 流域 ID の列挙、流域の範囲の定型文 | 流域タグ（\`watershed_ids\`） |
| ライセンスや「非公開」の断り書き | \`license_id\`、\`source_license\` |
| 列やファイルの一覧 | 各リソースの説明（\`get_upload_url\` の \`description\`） |
| 取得・加工の手順 | 処理の記録 |
| 出典の文 | \`credit\` |

例（ガンカモ類の生息調査）：

> 八郎湖に流れ込む馬場目川流域の、ガンカモ類の地点別・年別・種別の羽数。環境省「ガンカモ類の生息調査」（毎年 1 月中旬の全国一斉調査）の 1971〜2026 年の 55 回分、87 地点、34 種・項目（1987 年は地点別の表が公開されていない）。八郎潟調整池、大潟村干拓地、承水路、男潟・女潟など。
>
> 注意：1 月だけの調査で、ガン類が最も多い秋と春の渡り期は含まない。調べた地点数が年によって大きく違う（1995 年以前は 1〜5 地点、2020 年以降は 53〜61 地点）ので、年の合計を比べるときは地点数をそろえる。希少種を含むため、地点の位置は 3 次メッシュ（約 1 km）の中心にまとめてある。「ヒシクイ」は亜種オオヒシクイと亜種ヒシクイの合計。
>
> 使いどころ：マガン・ヒシクイ・ハクチョウ類の越冬数の長期の変化や、冬に鳥が集まる水辺・田んぼを見る。季節の変化は、月別の調査のデータセットと組み合わせる。

### extras

| キー | 値 | 誰が入れるか |
| --- | --- | --- |
| \`watershed_ids\` | 自分と祖先の流域 ID の配列 | サーバー（\`tag_watersheds\`）。直接書かない |
| \`clip_watershed_ids\` | 切り出しに使った流域 ID の配列（\`clip\` のとき） | サーバー（\`tag_watersheds\` に渡した \`watershed_ids\`） |
| \`watershed_id_version\` | 流域 ID の版 | サーバー |
| \`watershed_tagging\` | \`clip\`（流域で切り出した）、\`point\`（点が流域に入る）、\`admin-overlap\`（市町村が流域にかかる）のどれか | あなたが選び、サーバーが記録する |
| \`clip_geometry\` | 切り出しに使った流域ポリゴンの版（\`clip\` のとき）。今の版は \`${o.clipVersion}\` | あなた |
| \`source_url\` | 元データの URL | あなた |
| \`source_license\` | 元データのライセンス | あなた |
| \`credit\` | 出典の表記。元データの出典と、加工したことを書く | あなた |
| \`derived_from\` | 元データのデータセット名や DOI | あなた |
| \`retrieved_at\` | 元データを取得した日時（ISO 8601） | あなた |
| \`factory\` | ファクトリーが作った目印 | サーバー |

\`clip\` のときは、\`credit\` に流域ポリゴンの出典も書く：「${o.clipCredit}」

### リソース（ファイル）

- **処理の記録を 1 つ以上**登録する（必須）。使ったスクリプトか、手順を書いた Markdown。後から誰でも同じ結果を作れるように、元データの取得先・取得日時・道具とその版・切り出しや絞り込みの条件を書く
- 各リソースの説明（\`description\`）には、そのファイルの中身（件数、列とその意味・単位、座標の扱い）を書く。処理の記録の説明は「処理の記録」だけでよい
- 1 ファイル ${LIMITS.fileMb} MB まで。GeoJSON は地図で表示できる ${LIMITS.geojsonMapMb} MB までにし、超えるときは小流域ごとなどに分ける
- 座標は WGS84（経度・緯度）にする
- ファイルは署名付き URL に直接送る。中身をこのサーバーやモデルに通さない（\`get_upload_url\` → PUT → \`complete_upload\`）。処理の記録は \`role: processing_record\`、データは \`role: data\` にする

### 流域タグ

- \`tag_watersheds\` で付ける。\`watershed_ids\` を自分で書くことはできない
- 範囲は、アップロードした GeoJSON のリソースか、小さな GeoJSON で渡す。CSV など GeoJSON でないリソースは渡せない（表のデータなら、範囲を表す GeoJSON を別に作る）
- 呼ぶたびに、その呼び出しの結果で流域タグを**全部置き換える**（足し合わせない）。同じ引数で何度呼んでも結果は同じ。流域を足すときは、全部の流域を渡して呼び直す
- \`clip\`：切り出しに使った流域の ID を**すべて** \`watershed_ids\` に渡す。タグは「渡した流域とその祖先」で、データの範囲からは計算しない。サーバーは、ID があり版がそろっていること、データがそれらの流域にかかることを確かめる。データの頂点が流域の和集合から ${CLIP_TOLERANCE_M} m より外にはみ出していたり、データがかからない流域が混じっていたりすれば \`warnings\` で知らせる。渡した ID は \`clip_watershed_ids\` に記録される
- \`point\`・\`admin-overlap\`：データの範囲から計算する。面のデータでは、境界で接しているだけの流域は付けない（データの面積の ${overlap.minRatio * 100}% 未満、または ${overlap.minM2} m² 未満しか重ならない流域。いちばん多く重なる流域は残す。外したものは \`excluded\` で返る）。点と線は面積がないので、触れた流域はすべて付く（境界に沿った線は両側に付く）
- 階層：\`point\`・\`admin-overlap\` は、データが 1 つの流域に収まる間、階層を深くたどる。点のデータなら、点が入る一番深い小流域まで付くのが正しい。市町村の表など面の単位のデータは、市町村の範囲（面）を渡すか、\`max_level\`（1〜4。1 なら水系だけ）で階層を決める。代表点 1 つを渡して \`max_level\` を省くと、市町村の一部でしかない小流域まで付いてしまう
  - \`max_level\` は上限で、深くする指定ではない。データが 2 つ以上の流域にかかった階層で、たどるのは止まる。第1階層でまたがればその水系がすべて付き（水系 2 つにまたがる市町村なら、\`max_level\` を 2 にしてもその 2 つの水系だけ）、第2階層より下でまたがれば、またがった流域は付かずに 1 つ上の階層までになる。止まったときは \`warnings\` で知らせる。小流域まで付けたいときは、データを流域ごとに分けて別のデータセットにするか、流域で切り出して \`clip\` で付ける
- 大きなデータ：サーバーは格子にまとめてから計算する（返り値の \`simplified_m\` が格子の大きさ。0 なら元のまま）。境界の近くの判定がそのぶん粗くなるので、細かく判定したいときは範囲を表す小さな GeoJSON を \`geojson\` で渡す

例：ある川の流域を、4 つの流域の和集合で切り出したとき（第1階層の水系 1 つと、別の水系に含まれる小流域 3 つ）。ID は流域解決の MCP で引いたものを使う

\`\`\`json
{ "name": "ws-example", "tagging": "clip", "resource_id": "<切り出したデータのリソース>",
  "watershed_ids": ["<流域ID 1>", "<流域ID 2>", "<流域ID 3>", "<流域ID 4>"] }
\`\`\`

→ \`watershed_ids\` は 4 つの流域とそれぞれの祖先（流域解決の MCP の \`ancestors\` と同じ。小流域 3 つを含む水系も入る）、\`clip_watershed_ids\` は渡した 4 つ。1 つずつ呼ぶと、最後に呼んだ流域のタグだけが残る
- \`validate_draft\` が \`ok: true\` になるまで直す。\`warnings\` は公開する人が確かめる点。\`validate_draft\` は形（項目・出典の書き方・処理の記録・上限）を確かめるだけで、ライセンスの判断はしない

### 重複

- 公開済みのデータセットに同じ \`source_url\` のものがあれば、\`validate_draft\` が知らせる。公開済みのデータセットは、このサーバーからは変えられない

## 流域ポリゴン

- 切り出しには \`get_watershed_geometry\` が返す正本の流域ポリゴン（簡略化なし）を使う。流域解決の MCP が返すポリゴンは表示用に簡略化されている
- 流域は地形（J-FlwDir、約 30 m の格子）から計算したもの。都市部では下水道や水路で実際の水の流れが違うことがある
- いまの流域 ID は v0（デモ用）。検証用の KUKAN でだけ使う

## KUKAN の制約

- 下書きは検索の索引に入らず、extras で探せない。名前で引く
- 外部 URL のリソースも KUKAN が取得して取り込む。上限は ${LIMITS.fileMb} MB で、取得に失敗するとその取り込みは止まる
- ラスタ（GeoTIFF）は画像として表示されるだけ。NetCDF・GRIB は読めない
- 範囲での検索はない。流域で引くのは \`watershed_ids\` の完全一致だけ

## 出典ごとの注意

判断の材料です。手順ではありません。ライセンス ID は出典ごとに決め打ちせず、上の決まりで配布ページの条件から決めます。

| データ種 | 元データの例 | 注意 |
| --- | --- | --- |
| ダムなどの地物 | 国土数値情報 | 出典の書き方：「国土数値情報（○○データ）」（国土交通省）（配布ページの URL）（取得日）をもとに加工して作成 |
| 降水量 | 気象庁のアメダス（観測所と時系列） | 格子の解析雨量は有償の GRIB2 で、KUKAN も読めない |
| 植生 | 環境省の 1/25,000 植生図 | 切り出しても ${LIMITS.geojsonMapMb} MB を超えやすい |
| 生物の出現記録 | GBIF（iNaturalist の研究用グレードの記録を含む） | iNaturalist の API は矩形でしか絞れない。GBIF ならポリゴンとライセンスで絞れ、引用用の DOI も付く。ダウンロードの DOI を \`credit\` に書く |
| 河川の観測値 | 国交省「水文水質データベース」 | データが後から直るので、参照した日を \`credit\` に書く。ツールでの定期的な収集は控えるよう求めている |
| OpenStreetMap の地物 | ― | \`credit\` に「© OpenStreetMap contributors」を書く |
`;
}
