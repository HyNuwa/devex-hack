import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { GrantContract, hasBundledBlueprint, readTranche, trancheAmount } from "./contract.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import type { BuiltTx } from "@meshsdk/core";

import { launchSettings, ProtocolSettings } from "./settings.js";

// End-to-end integration test against a real local devnet (Yaci DevKit):
// launch Settings, fund a grant, approve and withdraw a milestone. It runs only when a
// devnet is available and the on-chain blueprint has been built:
//
//   • INDEXER_URL — written to ../.env by `just -f devnet/Justfile dev`, or
//     exported by the devnet component's ephemeral `just test`.
//   • a bundled blueprint — produced by the on-chain `just build`.
//
// Otherwise it skips, so `just test` stays green with no devnet. This file ends
// in `.test.ts`, so it is excluded from the library build (tsconfig) and never
// reaches the importable package.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

// When set (by the end-to-end CI smoke test), a skip is a failure — but only
// once a devnet is actually live (INDEXER_URL set). See the plain MeshJS
// template's integration test for the reasoning.
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Grants + Settings on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sign a built transaction with its payer and submit it. Returns the tx hash. */
async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

/** Poll `fn` until `ok(result)` or we run out of tries. */
async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

(canRun ? describe : describe.skip)("Grants + Settings on a Yaci devnet", () => {
  it("funds milestones up front and lets the freelancer withdraw only an approved tranche", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // A fresh throwaway wallet — no seed phrase needed, the devnet faucet funds
    // it. (brew() returns the mnemonic words; tolerate string or string[].)
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words },
    });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    const recipient = new MeshWallet({
      networkId: 0, fetcher: provider, submitter: provider,
      key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
    });
    await recipient.init();
    const recipientAddress = await recipient.getChangeAddress();

    // Fund from the faucet: a small UTxO usable as collateral + large ones to
    // spend. NOTE: Yaci's topup amount is in ADA, not lovelace.
    await provider.addressTopup(address, "10"); // collateral
    await provider.addressTopup(address, "10000");
    await provider.addressTopup(recipientAddress, "10");
    await provider.addressTopup(recipientAddress, "100");
    await poll(() => provider.fetchAddressUTxOs(recipientAddress), (utxos) => utxos.length >= 2);
    await provider.addressTopup(address, "10000");
    await poll(
      () => provider.fetchAddressUTxOs(address),
      (utxos) => utxos.length >= 3,
    );

    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: words,
      },
      provider,
    );
    const settingsInput = { provider, wallet, network };

    // Launch the Settings instance, unpaused.
    const launch = await launchSettings({ ...settingsInput, applyDelay: 0 });
    await waitForTx(provider, await signAndSubmit(launch.built));
    const settings = new ProtocolSettings({ ...settingsInput, deployment: launch.deployment });
    expect(await settings.read()).toEqual({ paused: false, pending: null });

    const contract = new GrantContract({ provider, network, wallet, settings: settings.ref });
    const freelancer = new GrantContract({ provider, network, wallet: recipient, settings: settings.ref });

    const setPaused = async (paused: boolean) => {
      const proposal = await settings.proposePaused(paused);
      await waitForTx(provider, await signAndSubmit(proposal.built));
      await waitUntil(provider, proposal.applyAfter);
      await waitForTx(provider, await signAndSubmit(await settings.apply()));
      expect(await settings.read()).toEqual({ paused, pending: null });
    };

    const create = await contract.create(recipientAddress, [5_000_000n, 7_000_000n], address);
    await waitForTx(provider, await signAndSubmit(create));
    const stakeKey = deserializeAddress(recipientAddress).stakeCredentialHash;
    const locked = (await provider.fetchUTxOs(create.txHash)).filter((utxo) => utxo.output.address === contract.address(stakeKey));
    expect(locked.map(trancheAmount).sort()).toEqual([5_000_000n, 7_000_000n]);
    const [first, other] = locked;
    expect(readTranche(first).stakeKey).toBe(stakeKey);
    await expect(freelancer.act(first, "withdraw")).rejects.toThrow("Client approval is required.");
    await expect(freelancer.act(first, "approve")).rejects.toThrow("Connect the client wallet.");

    await setPaused(true);
    await expect(contract.act(first, "approve")).rejects.toThrow();
    await setPaused(false);
    const approve = await contract.act(first, "approve");
    await waitForTx(provider, await signAndSubmit(approve));
    const approved = (await provider.fetchUTxOs(approve.txHash)).find((utxo) => utxo.output.address === first.output.address)!;
    expect(readTranche(approved).schedule.state).toBe("approved");
    expect(trancheAmount(approved)).toBe(trancheAmount(first));
    const withdraw = await freelancer.act(approved, "withdraw");
    await waitForTx(provider, await signAndSubmit(withdraw), recipientAddress);
    expect((await provider.fetchUTxOs(withdraw.txHash)).some((utxo) =>
      utxo.output.address === recipientAddress && trancheAmount(utxo) === trancheAmount(first),
    )).toBe(true);
    expect(await freelancer.load(other.input)).toEqual(other);
  }, 600_000);
});
