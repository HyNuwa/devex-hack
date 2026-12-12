import { TxBuilder } from "@meshsdk/core";
import { afterEach, expect, it, vi } from "vitest";

import { sequentialWallet } from "./browser-wallet.js";

const address = "addr_test1qzz2s2xx7ds6mapwa9fzywwvwjmez3pfth8wfnsdpvwu54ntfua0ld9yer45zp6karxlth2tf4g2zlcqyl6jjmuqa8jqzxunn0";

function mockWallet() {
  return {
    getNetworkId: vi.fn().mockResolvedValue(0),
    getChangeAddress: vi.fn().mockResolvedValue(address),
    getUtxos: vi.fn().mockResolvedValue([]),
    signTx: vi.fn(),
    submitTx: vi.fn(),
  };
}

afterEach(() => vi.useRealTimers());

it("serializes Mesh's parallel payer reads and uses a fresh read for the next request", async () => {
  vi.useFakeTimers();
  const extension = mockWallet();
  const network = Promise.withResolvers<number>();
  const change = Promise.withResolvers<string>();
  extension.getNetworkId.mockReturnValueOnce(network.promise);
  extension.getChangeAddress.mockReturnValueOnce(change.promise);

  const wallet = sequentialWallet(extension);
  const builder = new TxBuilder({ network: "preprod" });
  const payer = builder.readPayer(wallet);

  expect(extension.getNetworkId).toHaveBeenCalledOnce();
  expect(extension.getChangeAddress).not.toHaveBeenCalled();
  expect(extension.getUtxos).not.toHaveBeenCalled();
  network.resolve(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(extension.getChangeAddress).toHaveBeenCalledOnce();
  expect(extension.getUtxos).not.toHaveBeenCalled();
  change.resolve(address);
  await expect(payer).resolves.toEqual({ changeAddress: address, utxos: [] });
  expect(extension.getUtxos).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);

  await builder.readPayer(wallet);
  expect(extension.getNetworkId).toHaveBeenCalledTimes(2);
  expect(extension.getChangeAddress).toHaveBeenCalledTimes(2);
  expect(extension.getUtxos).toHaveBeenCalledTimes(2);
});

it.each(["getNetworkId", "getChangeAddress", "getUtxos"] as const)("names %s after 15 seconds and stops the read", async (method) => {
  vi.useFakeTimers();
  const extension = mockWallet();
  extension[method].mockReturnValueOnce(new Promise(() => {}));
  const wallet = sequentialWallet(extension);
  const builder = new TxBuilder({ network: "preprod" });
  const observed = vi.fn();
  const payer = builder.readPayer(wallet).catch(observed);

  await vi.advanceTimersByTimeAsync(14_999);
  expect(extension[method]).toHaveBeenCalledOnce();
  expect(observed).not.toHaveBeenCalled();
  if (method === "getNetworkId") expect(extension.getChangeAddress).not.toHaveBeenCalled();
  if (method !== "getUtxos") expect(extension.getUtxos).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await payer;
  expect(observed).toHaveBeenCalledOnce();
  expect(observed).toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining(`Wallet ${method} did not respond within 15 seconds`),
  }));
  expect(vi.getTimerCount()).toBe(0);
});
