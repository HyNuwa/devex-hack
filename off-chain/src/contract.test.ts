import { describe, expect, it } from "vitest";

import { deserializeAddress } from "@meshsdk/core";
import {
  GrantContract,
  hasBundledBlueprint,
  monthlyUnlocks,
  protocolFee,
  type SettingsRef,
} from "./contract.js";
import { settingsRefFor } from "./settings.js";

// The blueprint is bundled before tests run (the npm "pretest" hook calls
// scripts/bundle-blueprint.mjs), so these run only once the on-chain component
// has been built. They need no wallet or network — script parameterisation and
// address derivation are pure.
const bundled = hasBundledBlueprint();

// A throwaway seed UTxO — script derivation is pure, so any well-formed
// reference works for an offline test.
const SEED_UTXO = {
  txHash: "0000000000000000000000000000000000000000000000000000000000000000",
  outputIndex: 0,
};

function settingsRef(outputIndex: number): SettingsRef {
  return settingsRefFor(
    {
      seedUtxo: { ...SEED_UTXO, outputIndex },
      authKeyHash: "00000000000000000000000000000000000000000000000000000000",
      applyDelay: 0,
    },
    0,
  );
}

function offlineContract(settings: SettingsRef): GrantContract {
  return new GrantContract({
    // Pure derivation does not touch these; cast for the offline test.
    provider: undefined as never,
    wallet: undefined as never,
    network: "preview",
    settings,
  });
}

describe("Grant off-chain", () => {
  it.runIf(bundled)("binds payment to Settings and stake to the freelancer", () => {
    const stakeKey = "11".repeat(28);
    const a = offlineContract(settingsRef(0));
    const b = offlineContract(settingsRef(1));
    const address = a.address(stakeKey);
    expect(address.startsWith("addr_test")).toBe(true);
    expect(deserializeAddress(address)).toMatchObject({ scriptHash: a.paymentScriptHash, stakeCredentialHash: stakeKey });
    expect(b.address(stakeKey)).not.toBe(address);
  });

  it("clamps the date in short months without drifting", () => {
    expect(monthlyUnlocks("2028-01-31", 3).map((date) => new Date(date).toISOString().slice(0, 10)))
      .toEqual(["2028-01-31", "2028-02-29", "2028-03-31"]);
    expect(() => monthlyUnlocks("2028-02-30", 2)).toThrow();
  });

  it("charges the greater of one percent rounded up or 1 ADA", () => {
    expect(protocolFee(1_000_000n)).toBe(1_000_000n);
    expect(protocolFee(250_000_001n)).toBe(2_500_001n);
  });
});
