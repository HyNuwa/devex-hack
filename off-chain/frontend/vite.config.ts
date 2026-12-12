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
const project = process.env.BLOCKFROST_PROJECT_ID?.trim();
const deployment = process.env.GRANT_SETTINGS_FILE || here("../settings.json");

const proxy: Record<string, string | ProxyOptions> = {};
function add(path: string, target: string, headers?: Record<string, string>) {
  proxy[path] = {
    target, changeOrigin: true, headers,
    rewrite: (url) => url.slice(path.length),
  };
}
if (indexer) add("/grant-indexer", indexer.replace(/\/$/, ""));
if (indexer && admin) add("/grant-admin", admin);
if (indexer && ogmios) add("/grant-ogmios", ogmios.replace(/^ws/, "http"));
if (!indexer && project?.startsWith("preprod")) {
  add("/grant-preprod", "https://cardano-preprod.blockfrost.io/api/v0", { project_id: project });
}

export default defineConfig({
  plugins: [nodePolyfills({ protocolImports: true })],
  server: { host: "127.0.0.1", proxy },
  define: {
    __GRANT_CONFIG__: JSON.stringify({
      devnet: Boolean(indexer),
      faucet: Boolean(indexer && admin),
      pools: Boolean(indexer && ogmios),
      preprod: Boolean(!indexer && project?.startsWith("preprod")),
      feeAddress: process.env.GRANT_FEE_ADDRESS ?? "",
      deployment: !indexer && existsSync(deployment) ? JSON.parse(readFileSync(deployment, "utf8")) : null,
    }),
  },
});
