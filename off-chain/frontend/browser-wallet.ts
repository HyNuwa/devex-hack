import type { BrowserWallet } from "@meshsdk/core";

type Wallet = Pick<BrowserWallet, "getNetworkId" | "getChangeAddress" | "getUtxos" | "signTx" | "submitTx">;
type ReadMethod = "getNetworkId" | "getChangeAddress" | "getUtxos";

export async function walletRead<T>(method: ReadMethod, read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Wallet ${method} did not respond within 15 seconds. Reconnect your wallet and try again.`)), 15_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function sequentialWallet(wallet: Wallet): Wallet {
  async function read() {
    const networkId = await walletRead("getNetworkId", () => wallet.getNetworkId());
    const changeAddress = await walletRead("getChangeAddress", () => wallet.getChangeAddress());
    const utxos = await walletRead("getUtxos", () => wallet.getUtxos());
    return { networkId, changeAddress, utxos };
  }

  // Mesh requests all three values concurrently; share one ordered read.
  let pending: ReturnType<typeof read> | undefined;
  const snapshot = () => pending ??= read().finally(() => { pending = undefined; });

  return {
    getNetworkId: async () => (await snapshot()).networkId,
    getChangeAddress: async () => (await snapshot()).changeAddress,
    getUtxos: async () => (await snapshot()).utxos,
    signTx: wallet.signTx.bind(wallet),
    submitTx: wallet.submitTx.bind(wallet),
  };
}
