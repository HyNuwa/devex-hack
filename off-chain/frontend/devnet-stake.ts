type RewardAccount = {
  stakePool?: { id: string };
  rewards: { ada: { lovelace: number } };
};

async function ledgerQuery<T>(query: string, params: object): Promise<T> {
  const response = await fetch("/grant-ogmios/", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: `queryLedgerState/${query}`, params, id: 1 }),
  });
  if (!response.ok) throw new Error(`Devnet ledger query failed (HTTP ${response.status}).`);
  const { result, error } = await response.json();
  if (error || result === undefined) throw new Error(error?.message ?? "Devnet ledger returned no result.");
  return result;
}

export async function devnetRewardAccount(stakeKey: string) {
  const [account] = await ledgerQuery<RewardAccount[]>("rewardAccountSummaries", { keys: [stakeKey] });
  return account && { poolId: account.stakePool?.id, rewards: account.rewards.ada.lovelace };
}

export async function devnetPool() {
  const [pool] = Object.keys(await ledgerQuery<Record<string, unknown>>("stakePools", {}));
  if (!pool) throw new Error("No devnet stake pool found.");
  return pool;
}
