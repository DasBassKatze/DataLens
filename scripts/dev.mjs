import { existsSync } from "node:fs";
import { resolve } from "node:path";
for (const file of [".env", ".sites-runtime/preview.env"])
  if (existsSync(file)) process.loadEnvFile(file);
process.env.APP_ORIGIN ||= "http://localhost:8080";
process.env.ADMIN_PASSWORD_FILE ||= resolve("secrets/admin_password.txt");
process.env.AGENT_TOKEN_FILE ||= resolve("secrets/agent_token.txt");
process.env.BRAVE_SEARCH_API_KEY_FILE ||= resolve("secrets/search_key.txt");
await import("./build-docker.mjs");
const { createServer } = await import("../server/node.mjs");
const { server } = await createServer();
const index = process.argv.indexOf("--port");
const port =
  index < 0
    ? Number(process.env.PORT || 8080)
    : Number(process.argv[index + 1]);
server.listen(port, "0.0.0.0", () =>
  console.log(`DataLens dev server listening on port ${port}`),
);
