/**
 * `/connect` (#55): the user pastes their KUKAN API token, the bridge checks
 * who they are with `GET /api/v1/users/me`, signs a verifier token and sends
 * them to Toban's `/connect/kukan#token=<jwt>`, where they sign the
 * IdentityBinding. The KUKAN token is used for that one call only: never
 * stored, logged or put in a response.
 */

import type { ConnectConfig } from "./config";
import { type Fetch, globalFetch, KukanClient, KukanError } from "./kukan";
import { signVerifierToken } from "./verifier";

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

function page(status: number, message?: string): Response {
  const note = message ? `<p class="error">${message}</p>` : "";
  return new Response(
    `<!doctype html>
<html lang="ja">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>KUKAN と Toban をつなぐ</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.7}input{width:100%;padding:.5rem;font:inherit}button{margin-top:1rem;padding:.5rem 1.5rem;font:inherit}.error{color:#b00020}</style></head>
<body>
<h1>KUKAN のアカウントを Toban のウォレットとつなぐ</h1>
<p>流域オープンデータカタログ（KUKAN）で登録したデータが公開されたときや、公開済みのデータを直したときに、つないだウォレットに Toban の「データ管理者」ロールのシェアが届きます。</p>
<ol>
<li>KUKAN の「API トークン」の画面で、有効期限の短いトークンを作ります。</li>
<li>下に貼って「次へ」を押すと、Toban の画面に移ります。そこでウォレットで署名すると、つながります。</li>
</ol>
<p>トークンは、あなたが誰かを KUKAN に確かめるために 1 回だけ使い、保存しません。使い終わったら KUKAN で削除してかまいません。</p>
${note}
<form method="post" action="/connect">
<label for="token">KUKAN の API トークン</label>
<input id="token" name="token" type="password" autocomplete="off" required>
<button type="submit">次へ</button>
</form>
</body>
</html>
`,
    { status, headers: HEADERS },
  );
}

export function connectPage(): Response {
  return page(200);
}

export async function connect(
  request: Request,
  config: ConnectConfig,
  fetcher: Fetch = globalFetch,
): Promise<Response> {
  let token = "";
  try {
    token = String((await request.formData()).get("token") ?? "").trim();
  } catch {}
  if (!token) return page(400, "トークンを入力してください。");

  let userId: unknown;
  try {
    userId = (await new KukanClient(config.kukan.apiUrl, token, fetcher).me())
      .id;
  } catch (e) {
    if (e instanceof KukanError && (e.status === 401 || e.status === 403))
      return page(
        401,
        "KUKAN がこのトークンを受け付けませんでした。期限が切れていないか確かめてください。",
      );
    return page(
      502,
      "KUKAN に問い合わせられませんでした。時間をおいてやり直してください。",
    );
  }

  if (typeof userId !== "string" || !userId)
    return page(
      502,
      "KUKAN の答えにユーザーがありませんでした。時間をおいてやり直してください。",
    );

  const jwt = await signVerifierToken({
    accountId: userId,
    privateKeyPem: config.verifierPrivateKey,
    issuer: config.verifierIssuer,
  });
  return new Response(null, {
    status: 303,
    headers: {
      location: `${config.tobanAppUrl}/connect/kukan#token=${jwt}`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}
