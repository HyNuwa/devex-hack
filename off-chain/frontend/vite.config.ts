import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { defineConfig, type ProxyOptions } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
config({ path: here("../.env.local") });
config({ path: here("../../.env") });

const indexer = process.env.INDEXER_URL?.trim();
const admin = process.env.YACI_ADMIN_URL?.trim();
const ogmios = process.env.OGMIOS_URL?.trim();
const koiosToken = process.env.KOIOS_API_TOKEN?.trim();
const deployment = process.env.GRANT_SETTINGS_FILE || here("../settings.json");
const preprodProxyPath = "/grant-preprod";
const koiosBaseUrl = "https://preprod.koios.rest/api/v1";

const proxy: Record<string, ProxyOptions> = {};
function add(path: string, target: string) {
  proxy[path] = {
    target, changeOrigin: true,
    rewrite: (url) => url.slice(path.length),
  };
}
if (indexer) add("/grant-indexer", indexer.replace(/\/$/, ""));
if (indexer && admin) add("/grant-admin", admin);
if (indexer && ogmios) add("/grant-ogmios", ogmios.replace(/^ws/, "http"));
if (!indexer) {
  add(preprodProxyPath, koiosBaseUrl);
  proxy[preprodProxyPath].configure = (server) => {
    server.on("proxyReq", (request) => {
      // Mesh's base URL constructor sends a placeholder Authorization header.
      if (koiosToken) request.setHeader("Authorization", `Bearer ${koiosToken}`);
      else request.removeHeader("Authorization");
    });
  };
}

export default defineConfig(({ command }) => ({
  base: process.env.GRANT_BASE_PATH?.trim() || "/",
  plugins: [nodePolyfills({ protocolImports: true })],
  build: { commonjsOptions: { strictRequires: true } },
  server: { host: "127.0.0.1", proxy },
  define: {
    __GRANT_CONFIG__: JSON.stringify({
      devnet: Boolean(indexer),
      faucet: Boolean(indexer && admin),
      pools: Boolean(indexer && ogmios),
      preprodUrl: command === "build"
        ? process.env.GRANT_KOIOS_URL?.trim() || koiosBaseUrl
        : preprodProxyPath,
      feeAddress: process.env.GRANT_FEE_ADDRESS ?? "",
      deployment: !indexer && existsSync(deployment) ? JSON.parse(readFileSync(deployment, "utf8")) : null,
    }),
  },
}));
