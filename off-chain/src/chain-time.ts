import type { IFetcher } from "@meshsdk/core";

/**
 * The chain's "now": the latest block's time (POSIX ms). Validity ranges built
 * from it never start ahead of the slot the node checks them against, as the
 * local clock can while the next block is pending.
 */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  const block = fetcher.fetchLatestBlock
    ? await fetcher.fetchLatestBlock()
    : await fetcher.get("blocks/latest");
  return Number(block.time) * 1000;
}
