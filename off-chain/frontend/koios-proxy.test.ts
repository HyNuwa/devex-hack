import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

async function preprodProxy(token: string) {
  vi.resetModules();
  vi.stubEnv("INDEXER_URL", "");
  vi.stubEnv("KOIOS_API_TOKEN", token);
  const { default: configure } = await import("./vite.config.js");
  const config = configure({ command: "serve", mode: "development" });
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

it("uses direct Koios for static builds and retains the browser proxy path in dev", async () => {
  vi.resetModules();
  vi.stubEnv("INDEXER_URL", "");
  vi.stubEnv("KOIOS_API_TOKEN", "server-only");
  vi.stubEnv("GRANT_KOIOS_URL", "");
  vi.stubEnv("GRANT_BASE_PATH", "/devex-hack/");
  const { default: configure } = await import("./vite.config.js");
  const production = configure({ command: "build", mode: "production" });
  expect(production.base).toBe("/devex-hack/");
  expect(JSON.parse(production.define!.__GRANT_CONFIG__).preprodUrl).toBe("https://preprod.koios.rest/api/v1");
  expect(JSON.stringify(production.define)).not.toContain("server-only");
  vi.stubEnv("GRANT_KOIOS_URL", "https://koios.example/api/v1");
  expect(JSON.parse(configure({ command: "build", mode: "production" }).define!.__GRANT_CONFIG__).preprodUrl)
    .toBe("https://koios.example/api/v1");
  expect(JSON.parse(configure({ command: "serve", mode: "development" }).define!.__GRANT_CONFIG__).preprodUrl)
    .toBe("/grant-preprod");
});
