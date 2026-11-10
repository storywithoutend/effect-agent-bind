#!/usr/bin/env node
// Scripted OpenAI Responses endpoint: first turn calls the first offered tool whose name ends
// with argv[3] (e.g. grep_wiki), next turn ends. Usage: fake-responses.mjs <port> <toolSuffix>. Logs offered tool names to $FAKE_MODEL_LOG.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const [port, toolName] = [Number(process.argv[2] ?? 0), process.argv[3] ?? "none"];
const log = (entry) => process.env.FAKE_MODEL_LOG && appendFileSync(process.env.FAKE_MODEL_LOG, `${JSON.stringify(entry)}\n`);
const toolNames = (tools) => (tools ?? []).flatMap((t) => t.type === "namespace" || Array.isArray(t.tools)
  ? (t.tools ?? []).map((inner) => `${t.name}/${inner.name ?? inner.function?.name}`)
  : [t.name ?? t.function?.name ?? t.type]);

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const request = JSON.parse(body || "{}");
    if (!req.url?.endsWith("/responses")) { log({ url: req.url }); res.writeHead(404).end("{}"); return; }
    const offered = toolNames(request.tools);
    const outputs = (request.input ?? []).filter((i) => i.type === "function_call_output");
    log({ offered, outputs: outputs.map((o) => String(o.output).slice(0, 200)) });
    const target = offered.find((n) => n.endsWith(toolName));
    const call = outputs.length === 0 && target !== undefined;
    const [namespace, name] = target?.includes("/") ? target.split("/") : [undefined, target];
    const item = call
      ? { type: "function_call", id: "fc_1", call_id: "call_1", name, ...(namespace ? { namespace } : {}), arguments: JSON.stringify({ pattern: "resolver" }), status: "completed" }
      : { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "done", annotations: [] }] };
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    res.writeHead(200, { "content-type": "text/event-stream" });
    send("response.created", { response: { id: "resp_1" } });
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", { response: { id: "resp_1", usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } } });
    res.end();
  });
});
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  process.stdout.write(`listening ${typeof address === "object" && address ? address.port : port}\n`);
});
