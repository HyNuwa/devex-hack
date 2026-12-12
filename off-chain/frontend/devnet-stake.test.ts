import { afterEach, expect, it, vi } from "vitest";
import { devnetRewardAccount } from "./devnet-stake.js";

afterEach(() => vi.unstubAllGlobals());

it("distinguishes unregistered, registered and delegated accounts from the ledger", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ result: [] }))
    .mockResolvedValueOnce(Response.json({ result: [{ rewards: { ada: { lovelace: 0 } } }] }))
    .mockResolvedValueOnce(Response.json({
      result: [{ stakePool: { id: "pool-id" }, rewards: { ada: { lovelace: 500 } } }],
    }));
  vi.stubGlobal("fetch", fetch);
  const stakeKey = "11".repeat(28);
  await expect(devnetRewardAccount(stakeKey)).resolves.toBeUndefined();
  await expect(devnetRewardAccount(stakeKey)).resolves.toEqual({ poolId: undefined, rewards: 0 });
  await expect(devnetRewardAccount(stakeKey)).resolves.toEqual({ poolId: "pool-id", rewards: 500 });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
    method: "queryLedgerState/rewardAccountSummaries", params: { keys: [stakeKey] },
  });
});
