import { createServer } from "node:http";
import { expect, it } from "vitest";
import { preprodProvider } from "./preprod-provider.js";

it("makes custom Koios requests without a placeholder Authorization header", async () => {
  const requests: { url?: string; authorization?: string }[] = [];
  const server = createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization });
    response.setHeader("Content-Type", "application/json");
    response.end("[]");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test server address");
    const origin = `http://127.0.0.1:${address.port}`;
    await preprodProvider(origin + "/api/v1", origin).get("tip");
    await preprodProvider("/grant-preprod", origin).get("tip");
    expect(requests).toEqual([{ url: "/api/v1/tip" }, { url: "/grant-preprod/tip" }]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
