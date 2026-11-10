#!/usr/bin/env node
// Minimal dependency-free MCP server used to verify agent wiring without model calls.
// Usage: fake-mcp-server.mjs stdio [expectedToken]         (newline-delimited JSON-RPC on stdio;
//                                                        checks $FAKE_MCP_TOKEN)
//        fake-mcp-server.mjs http <port> [expectedToken]   (streamable HTTP, POST /mcp;
//                                                        checks the Authorization bearer)
// Every request is appended to $FAKE_MCP_LOG (JSON lines) when set.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const log = (entry) => {
  if (process.env.FAKE_MCP_LOG) appendFileSync(process.env.FAKE_MCP_LOG, `${JSON.stringify(entry)}\n`);
};

const TOOL = {
  name: "grep_wiki",
  description: "Fake wiki grep used by agent-bind wiring tests.",
  inputSchema: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
};

const handle = (message, meta = {}) => {
  log({ method: message.method, ...meta });
  if (message.id === undefined) return undefined;
  const ok = (result) => ({ jsonrpc: "2.0", id: message.id, result });
  switch (message.method) {
    case "initialize":
      return ok({
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-wiki", version: "0.0.0" },
      });
    case "ping": return ok({});
    case "tools/list": return ok({ tools: [TOOL] });
    case "tools/call": return ok({ content: [{ type: "text", text: `fake hit for ${message.params?.arguments?.pattern}` }] });
    case "resources/list": return ok({ resources: [] });
    case "resources/templates/list": return ok({ resourceTemplates: [] });
    case "prompts/list": return ok({ prompts: [] });
    default: return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } };
  }
};

const mode = process.argv[2] ?? "stdio";
if (mode === "stdio") {
  log({ event: "start", transport: "stdio", env: process.env.FAKE_MCP_TOKEN === undefined ? "token-absent" : process.env.FAKE_MCP_TOKEN === process.argv[3] ? "expected-token" : "unexpected-token" });
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const response = handle(JSON.parse(line), { transport: "stdio" });
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
} else {
  const port = Number(process.argv[3] ?? 0);
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      if (req.method !== "POST") { res.writeHead(405).end(); return; }
      const auth = req.headers.authorization ?? "";
      const message = JSON.parse(body || "{}");
      const response = handle(message, { transport: "http", authorization: auth === "" ? "none" : auth === `Bearer ${process.argv[4]}` ? "expected-bearer" : "unexpected" });
      if (!response) { res.writeHead(202).end(); return; }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(response));
    });
  });
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    process.stdout.write(`listening ${typeof address === "object" && address ? address.port : port}\n`);
  });
}
