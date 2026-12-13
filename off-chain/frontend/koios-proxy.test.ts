import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

async function preprodProxy(token: string) {
  vi.resetModules();
  vi.stubEnv("INDEXER_URL", "");
  vi.stubEnv("KOIOS_API_TOKEN", token);
  const { default: config } = await import("./vite.config.js");
  const proxy = config.server?.proxy?.["/grant-preprod"];
  if (!proxy || typeof proxy === "string") throw new Error("No preprod proxy");
  return { config, proxy };
}

it.each(["", "example-token"])("keeps Koios authorization in the proxy (%j)", async (token) => {
  const { config, proxy } = await preprodProxy(token);
  const request = { setHeader: vi.fn(), removeHeader: vi.fn() };
  const server = { on: (_event: string, handler: (req: typeof request) => void) => handler(request) };
  expect(proxy.target).toBe("https://preprod.koios.rest/api/v1");
  expect(proxy.rewrite?.("/grant-preprod/tip")).toBe("/tip");
  proxy.configure?.(server as never, proxy);
  if (token) {
    expect(request.setHeader).toHaveBeenCalledWith("Authorization", `Bearer ${token}`);
    expect(JSON.stringify(config.define)).not.toContain(token);
  } else {
    expect(request.removeHeader).toHaveBeenCalledWith("Authorization");
  }
});

it("uses the same Koios path in Vite and Vercel without exposing the token", async () => {
  vi.resetModules();
  vi.stubEnv("INDEXER_URL", "");
  vi.stubEnv("KOIOS_API_TOKEN", "server-only");
  vi.stubEnv("GRANT_BASE_PATH", "/devex-hack/");
  const { default: config } = await import("./vite.config.js");
  const { preprodUrl } = JSON.parse(config.define!.__GRANT_CONFIG__);
  const vercel = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"));
  expect(config.base).toBe("/devex-hack/");
  expect(preprodUrl).toBe("/grant-preprod");
  expect(config.server?.proxy?.[preprodUrl]).toBeDefined();
  expect(vercel.rewrites).toContainEqual({
    source: `${preprodUrl}/:path*`,
    destination: "https://preprod.koios.rest/api/v1/:path*",
  });
  expect(JSON.stringify(config.define)).not.toContain("server-only");
});
