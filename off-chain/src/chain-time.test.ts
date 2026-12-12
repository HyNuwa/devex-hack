import type { IFetcher } from "@meshsdk/core";
import { expect, it, vi } from "vitest";

import { chainTime } from "./chain-time.js";

it("gets chain time through the provider's latest-block API when available", async () => {
  const get = vi.fn();
  const fetchLatestBlock = vi.fn().mockResolvedValue({ time: 123 });
  await expect(chainTime({ fetchLatestBlock, get } as unknown as IFetcher)).resolves.toBe(123_000);
  expect(fetchLatestBlock).toHaveBeenCalledOnce();
  expect(get).not.toHaveBeenCalled();
});

it("still supports fetchers that only implement the block endpoint", async () => {
  const get = vi.fn().mockResolvedValue({ time: 123 });
  await expect(chainTime({ get } as unknown as IFetcher)).resolves.toBe(123_000);
  expect(get).toHaveBeenCalledWith("blocks/latest");
});
