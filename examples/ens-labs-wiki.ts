// Wiring the ENS Labs wiki MCP into any supported agent through one McpServer value.
//
// Local (no auth): in ~/projects/ensdomains/ens-labs-wiki on feat/stateless-wiki-mcp,
//   cd mcp && npm ci && npm run dev:claude      # http://127.0.0.1:8787/mcp, loopback only
// Production: https://<host>/mcp behind OAuth (15-minute bearer tokens). For unattended
// runs, mint a token outside the agent and expose it as ENS_WIKI_TOKEN.
//
// Run: npx tsx examples/ens-labs-wiki.ts [claude|codex|pi]
import { Effect } from "effect";
import type { McpServer } from "../src/catalog/index.js";
import { prepareInvocation } from "../src/support/index.js";

export const ensWikiLocal: McpServer = {
  name: "ens-wiki",
  transport: "http",
  url: "http://127.0.0.1:8787/mcp",
  // Resources (ens-wiki://index, ens-wiki://page/...) are reachable through each
  // harness's MCP resource tools; grep_wiki is the only tool.
  tools: ["grep_wiki"],
};

export const ensWikiRemote = (host: string): McpServer => ({
  ...ensWikiLocal,
  url: `https://${host}/mcp`,
  bearerTokenEnv: "ENS_WIKI_TOKEN",
});

const id = (process.argv[2] ?? "pi") as "claude" | "codex" | "pi";

await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const plan = yield* prepareInvocation({ id, binary: id }, {
    prompt: "Read ens-wiki://index, then use grep_wiki to find how name wrapper fuses are documented.",
    cwd: process.cwd(),
    session: "ephemeral",
    userConfig: "auth-only",
    permissionMode: "unattended",
    tools: id === "codex" ? "full" : "files", // Codex has no file-only profile
    mcpServers: [ensWikiLocal],
  });
  process.stdout.write(`${JSON.stringify({ command: plan.command, args: plan.args, env: plan.env, requiredEnv: plan.requiredEnv, supportDir: plan.supportDir }, null, 2)}\n`);
})));
