/**
 * `@toban/identity` (hackdays-io/toban `pkgs/extensions/identity`):
 * `GET /api/lookup?provider=kukan&account_id=<KUKAN user id>` with
 * `x-toban-lookup-secret` → `200 { wallet }` or `404`.
 */

import { type Address, getAddress, isAddress } from "viem";
import { type Fetch, globalFetch } from "./kukan";

export const KUKAN_PROVIDER = "kukan";

export class IdentityClient {
  constructor(
    private readonly url: string,
    private readonly lookupSecret: string,
    private readonly fetcher: Fetch = globalFetch,
  ) {}

  /** The wallet bound to a KUKAN user, or null when they have not connected. */
  async walletOf(kukanUserId: string): Promise<Address | null> {
    const q = new URLSearchParams({
      provider: KUKAN_PROVIDER,
      account_id: kukanUserId,
    });
    const res = await this.fetcher(`${this.url}/api/lookup?${q}`, {
      headers: { "x-toban-lookup-secret": this.lookupSecret },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`identity lookup failed: ${res.status}`);
    const { wallet } = (await res.json()) as { wallet?: unknown };
    if (typeof wallet !== "string" || !isAddress(wallet, { strict: false }))
      throw new Error("identity lookup returned no wallet");
    return getAddress(wallet);
  }
}
