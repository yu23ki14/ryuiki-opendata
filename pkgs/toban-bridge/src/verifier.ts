/**
 * The verifier token Toban's `kukan` identity provider accepts (#55): an ES256
 * JWT with `iss`, `provider: "kukan"`, `accountId` (the KUKAN user id) and a
 * short `exp`. Same shape as the Discord bot's, so `@toban/identity` verifies
 * both with `verifyJwtES256`.
 */

import { importPKCS8, SignJWT } from "jose";
import { KUKAN_PROVIDER } from "./identity";

export const VERIFIER_TTL_SECONDS = 600;

export async function signVerifierToken(opts: {
  accountId: string;
  privateKeyPem: string;
  issuer: string;
  now?: number;
}): Promise<string> {
  const key = await importPKCS8(opts.privateKeyPem, "ES256");
  const iat = opts.now ?? Math.floor(Date.now() / 1000);
  return new SignJWT({ provider: KUKAN_PROVIDER, accountId: opts.accountId })
    .setProtectedHeader({ alg: "ES256", typ: "JWT" })
    .setIssuer(opts.issuer)
    .setIssuedAt(iat)
    .setExpirationTime(iat + VERIFIER_TTL_SECONDS)
    .sign(key);
}
