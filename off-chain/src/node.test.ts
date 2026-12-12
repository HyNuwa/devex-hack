import { KoiosProvider, YaciProvider } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createProvider, loadEnv } from "./node.js";

afterEach(() => vi.unstubAllEnvs());

describe("chain provider selection", () => {
  it.each([
    ["preprod", "preprod"],
    ["preview", "preview"],
    ["mainnet", "api"],
  ])("uses anonymous Koios for %s without a local indexer", (network, host) => {
    vi.stubEnv("CARDANO_NETWORK", network);
    vi.stubEnv("MNEMONIC", "test words");
    vi.stubEnv("INDEXER_URL", "");
    vi.stubEnv("KOIOS_API_TOKEN", "");

    const result = loadEnv([]);
    if (!result.ok) throw new Error(result.missing.join(", "));
    expect(result.env.provider).toEqual({ kind: "koios", network: host });
    expect(createProvider(result.env.provider)).toBeInstanceOf(KoiosProvider);
  });

  it("keeps the devnet ahead of public provider configuration", () => {
    vi.stubEnv("CARDANO_NETWORK", "preprod");
    vi.stubEnv("MNEMONIC", "test words");
    vi.stubEnv("INDEXER_URL", "http://localhost:8080/api/v1/");
    vi.stubEnv("YACI_ADMIN_URL", "http://localhost:10000");
    vi.stubEnv("KOIOS_API_TOKEN", "example-token");

    const result = loadEnv([]);
    if (!result.ok) throw new Error(result.missing.join(", "));
    expect(result.env.provider).toEqual({
      kind: "yaci", url: "http://localhost:8080/api/v1/", adminUrl: "http://localhost:10000",
    });
    expect(createProvider(result.env.provider)).toBeInstanceOf(YaciProvider);
  });
});
