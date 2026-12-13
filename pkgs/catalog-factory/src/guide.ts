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
  "ODbL-1.0": "ODbL 1.0（OpenStreetMap など）",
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
  2. ほかのオープンなライセンスのもの → そのライセンスの ID（OpenStreetMap などの ODbL は \`ODbL-1.0\`、CC BY-SA は \`CC-BY-SA-4.0\`、CC0 は \`CC0-1.0\` など）
  3. 商用利用不可のもの → \`CC-BY-NC-4.0\`（元が CC BY-NC 4.0 のとき）か \`other-nc\`（国土数値情報の「非商用」など、それ以外）
  4. 再配布や改変が禁じられているもの、利用条件が配布ページに書いていないもの → \`other-closed\`
  - 商用利用不可で再配布も禁じられているもの（国土数値情報の「非商用」など）は 3 の ID にし、説明の冒頭に再配布不可も書く
  - 記録ごとにライセンスが違うデータ（GBIF など）は、ライセンスごとに別のデータセットに分けるか、いちばん厳しい条件の ID を付ける。どちらにするかもあなたが決める
  - CC BY 4.0 以外のときは、説明（\`notes\`）の冒頭に利用条件を 1 行で書く（例「商用利用不可・複製物の再配布不可（元データが国土数値情報の非商用データのため）」）
  - \`source_license\` には元データのライセンスを、配布ページの表示のとおりに書く。公開する人がこれと \`license_id\` を見て確かめる
  - 迷ったら、より厳しい側の ID を付けて登録し、終わったときの報告でそう伝える。登録を止めて確認を求めない
- 組織は「流域オープンデータ」で、サーバーが入れる。出典は組織ではなく extras と説明に書く
- 説明（\`notes\`）には、何のデータか、どの流域か、元データと加工の内容、\`credit\` と同じ出典の文を書く

KUKAN のライセンス ID（\`validate_draft\` はこれ以外の ID を誤りにする）：

| ID | 内容 |
| --- | --- |
${Object.entries(KUKAN_LICENSES)
  .map(([id, label]) => `| \`${id}\` | ${label} |`)
  .join("\n")}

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

判断の材料です。手順ではありません。ライセンス ID は上の順で決めて登録まで進めます。公開する人が、公開の前に下書きで確かめます。

| データ種 | 元データの例 | 注意 |
| --- | --- | --- |
| ダムなどの地物 | 国土数値情報 | 使用許諾条件はデータごとに配布ページに書いてある。「オープンデータ（CC_BY_4.0）」のものは登録できる（同じデータでも年度で条件が違う）。「商用可」「非商用」のものは旧国土情報利用約款が適用され、CC BY 4.0 では出せない。「非商用」は非商用の利用に限られ、複製物の再配布も除かれる。\`other-nc\` にし、説明の冒頭に「商用利用不可・複製物の再配布不可」と書く。「商用可」は複製物の再配布を含めて使え、条件は出典の表示と約款を伝えることなので \`other-at\`。**ダム（W01）は「非商用」**（有償刊行物から作成。2026-12 に配布ページで確認）なので \`other-nc\`。\`source_license\` には配布ページの表示（例「国土数値情報 オープンデータ（CC_BY_4.0）」）を書く。出典の書き方：「国土数値情報（○○データ）」（国土交通省）（配布ページの URL）（取得日）をもとに加工して作成 |
| 降水量 | 気象庁のアメダス（観測所と時系列） | 格子の解析雨量は有償の GRIB2 で、KUKAN も読めない |
| 植生 | 環境省の 1/25,000 植生図 | 切り出しても ${LIMITS.geojsonMapMb} MB を超えやすい。ライセンスは要確認 |
| 生物の出現記録 | GBIF（iNaturalist の研究用グレードの記録を含む） | iNaturalist の API は矩形でしか絞れず、ライセンスも記録ごとに違う。GBIF ならポリゴンとライセンスで絞れ、引用用の DOI も付く。CC BY-NC の記録を含めるなら、その記録を別のデータセットにして \`CC-BY-NC-4.0\` を付けるか、全体に \`CC-BY-NC-4.0\` を付ける。ライセンスはデータセットごと（CC0・CC BY 4.0・CC BY-NC 4.0）で、ダウンロードにはその中でいちばん厳しいものが付く（NC が 1 件でも入れば全体が CC BY-NC）。ダウンロードの DOI を \`credit\` に書く |
| 地質 | 産総研 20万分の1日本シームレス地質図V2 | 政府標準利用規約（第2.0版）準拠で、CC BY 4.0 と互換（2026-12 にサイトの「ご利用にあたって」で確認。2016 年ごろの一覧の CC BY-ND は古い）。\`CC-BY-4.0\` で登録し、加工したことを \`credit\` に書く |
| 土地利用 | 国土数値情報 土地利用細分メッシュ（L03-b） | 平成28・令和3年度は「オープンデータ」で \`CC-BY-4.0\`。ほかの年度（昭和51年度を含む）は旧国土情報利用約款の「商用可」で、出典と加工者を書けば商用利用も再配布もできるので \`other-at\`（2026-12 に配布ページで確認。「非商用」ではない） |
| 国の機関のサイトのデータ | 気象庁「過去の気象データ」、国交省「水文水質データベース」、関東地方整備局、関東森林管理局、環境省 | 公共データ利用規約（第1.0版）で、CC BY 4.0 と互換（2026-12 に各サイトの規約で確認）。\`CC-BY-4.0\`。ロゴ、第三者が権利を持つ写真（関東森林管理局は写真の利用を担当課に確かめるよう書いている）、国土地理院の地図を使ったもの（複製に国土地理院の承認が要ることがある）はこの規約の外なので、決まりの 4 で \`other-closed\`。水文水質データベースはデータが後から直るので、参照した日を \`credit\` に書く。ツールでの定期的な収集は控えるよう求めている |
| 転載を断っているサイトのデータ | 埼玉県のホームページ（転載は担当課の承認制）、国立環境研究所「環境数値データベース」（無断転載・改ざんの禁止）、水資源機構 荒川ダム総合管理所・東京都水道局のサイト（個人利用以外の転載・複製を断っている） | 決まりの 4 で \`other-closed\`。同じ機関がオープンデータとして出しているもの（埼玉県オープンデータポータルのデータは公共データ利用規約 1.0、東京都オープンデータカタログの水道局のデータは CC BY 4.0）は決まりの 1 で \`CC-BY-4.0\`。水資源機構は本社の規約（政府標準利用規約 2.0）と荒川ダム総合管理所のサイトの規約が食い違うので、荒川ダムのサイトのデータは \`other-closed\` にしておく（2026-12 に各サイトで確認） |
| OpenStreetMap の地物 | ― | ODbL には継承の条件があり、CC BY 4.0 では出せない。切り出したデータは \`ODbL-1.0\` で登録し、\`credit\` に「© OpenStreetMap contributors」を書く |
`;
}
