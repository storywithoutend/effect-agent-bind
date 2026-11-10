#!/usr/bin/env node
// Scripted Anthropic Messages endpoint: first turn calls the first offered tool whose name ends
// with argv[3] (e.g. grep_wiki), next turn ends. Usage: fake-anthropic.mjs <port> <toolSuffix>. Logs tool names it was offered to $FAKE_MODEL_LOG.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const [port, toolName] = [Number(process.argv[2] ?? 0), process.argv[3] ?? "none"];
const log = (entry) => process.env.FAKE_MODEL_LOG && appendFileSync(process.env.FAKE_MODEL_LOG, `${JSON.stringify(entry)}\n`);

const sse = (res, events) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  res.end();
};

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    if (!req.url?.startsWith("/v1/messages")) { res.writeHead(404).end("{}"); return; }
    const request = JSON.parse(body || "{}");
    if (req.url.includes("count_tokens")) { res.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}'); return; }
    const offered = (request.tools ?? []).map((t) => t.name);
    const toolResults = (request.messages ?? []).flatMap((m) => Array.isArray(m.content) ? m.content : []).filter((c) => c.type === "tool_result");
    log({ offered, toolResults: toolResults.map((r) => ({ is_error: r.is_error ?? false, content: JSON.stringify(r.content).slice(0, 200) })) });
    const message = { id: "msg_fake", type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } };
    const target = offered.find((name) => name.endsWith(toolName));
    const callTool = toolResults.length === 0 && target !== undefined;
    const block = callTool
      ? { type: "tool_use", id: "toolu_fake", name: target, input: {} }
      : { type: "text", text: "" };
    const delta = callTool
      ? { type: "input_json_delta", partial_json: JSON.stringify({ pattern: "resolver" }) }
      : { type: "text_delta", text: "done" };
    sse(res, [
      ["message_start", { message }],
      ["content_block_start", { index: 0, content_block: block }],
      ["content_block_delta", { index: 0, delta }],
      ["content_block_stop", { index: 0 }],
      ["message_delta", { delta: { stop_reason: callTool ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } }],
      ["message_stop", {}],
    ]);
  });
});
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  process.stdout.write(`listening ${typeof address === "object" && address ? address.port : port}\n`);
});
