import { readFileSync } from "node:fs";
import { toFunctionSelector } from "viem";
import { describe, expect, it } from "vitest";
import cloudflare from "../cloudflare.config";

const policy = JSON.parse(
  readFileSync(new URL("../turnkey/policy.json", import.meta.url), "utf8"),
) as {
  organizationId: string;
  policies: {
    id: string;
    chainId: number;
    wallet: string;
    signer: string;
    user: string;
    policyId: string | null;
    parameters: Record<string, string>;
  }[];
};
const base = policy.policies.find((p) => p.id === "base");
const condition = base?.parameters.condition ?? "";
const selectors = [
  ...condition.matchAll(/data\[0\.\.10\] == '(0x[0-9a-f]{8})'/g),
].map((m) => m[1]);

describe("turnkey/policy.json", () => {
  it("matches the Worker's vars", () => {
    const env = JSON.stringify(cloudflare.worker?.env);
    expect(env).toContain(policy.organizationId);
    expect(env).toContain(base?.signer);
  });

  it("pins the live policy, its wallet, user and Base", () => {
    expect(base?.policyId).toBe("bf52690b-9ab2-4e44-8944-4c1e74ceb6b8");
    expect(base?.parameters.consensus).toBe(
      `approvers.any(user, user.id == '${base?.user}')`,
    );
    expect(condition).toContain(
      "activity.type == 'ACTIVITY_TYPE_SIGN_TRANSACTION_V2'",
    );
    expect(condition).toContain(`wallet.id == '${base?.wallet}'`);
    expect(condition).toContain(`eth.tx.chain_id == ${base?.chainId}`);
    expect(condition).toContain("eth.tx.value == 0");
  });

  it("allows only safeTransferFrom of role shares (#66): no mintHat, no THX mintFrom", () => {
    expect(selectors).toEqual([
      toFunctionSelector(
        "safeTransferFrom(address,address,uint256,uint256,bytes)",
      ),
    ]);
    expect(selectors).not.toContain(
      toFunctionSelector("mintHat(uint256,address,uint256)"),
    );
    // ThanksToken.mintFrom(from, to, value, RelatedRole[], data): refused by
    // Turnkey until #66 replaces the THX with share transfers.
    expect(selectors).not.toContain(
      toFunctionSelector(
        "mintFrom(address,address,uint256,(uint256,address)[],bytes)",
      ),
    );
  });
});
