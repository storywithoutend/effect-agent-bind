// Real-CLI MCP wiring check. Runs the installed claude, codex and pi binaries against a scripted
// local model endpoint and a fake MCP server, so no model provider is ever called.
// Run with: AGENT_BIND_REAL_CLI=1 npx vitest run test/mcp-real.test.ts
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prepareInvocation } from "../src/support/index.js";
import type { InvocationPlan, McpServer, ResolvedAgent } from "../src/catalog/index.js";

const REAL = process.env.AGENT_BIND_REAL_CLI === "1";
const FIXTURES = resolve(import.meta.dirname, "fixtures");
const SECRET = "wiki-secret-123";

const started: ChildProcess[] = [];
const startServer = (script: string, args: string[], env: Record<string, string> = {}): Promise<number> =>
  new Promise((resolvePort, reject) => {
    const child = spawn(process.execPath, [join(FIXTURES, script), ...args], { env: { ...process.env, ...env } });
    started.push(child);
    child.stdout.on("data", (chunk: Buffer) => {
      const match = /listening (\d+)/.exec(chunk.toString());
      if (match) resolvePort(Number(match[1]));
    });
    child.on("error", reject);
  });

const run = (plan: InvocationPlan, args: readonly string[], env: Record<string, string>) =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn(plan.command, args, { cwd: plan.cwd, env: { ...process.env, ...plan.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (c: Buffer) => { stdout += c; });
    child.stderr.on("data", (c: Buffer) => { stderr += c; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("close", (code) => { clearTimeout(timer); done({ code, stdout, stderr }); });
  });

const logLines = (path: string): Array<Record<string, unknown>> =>
  existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

describe.skipIf(!REAL)("real CLIs reach an MCP server through the shared interface", () => {
  let work = "";
  let anthropicUrl = "";
  let responsesUrl = "";
  let httpMcpUrl = "";
  let httpLog = "";

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "agent-bind-real-"));
    httpLog = join(work, "http-mcp.log");
    anthropicUrl = `http://127.0.0.1:${await startServer("fake-anthropic.mjs", ["0", "grep_wiki"])}`;
    responsesUrl = `http://127.0.0.1:${await startServer("fake-responses.mjs", ["0", "grep_wiki"])}/v1`;
    httpMcpUrl = `http://127.0.0.1:${await startServer("fake-mcp-server.mjs", ["http", "0", SECRET], { FAKE_MCP_LOG: httpLog })}/mcp`;
  });
  afterAll(() => {
    for (const child of started) child.kill();
    rmSync(work, { recursive: true, force: true });
  });

  const servers = (stdioLog: string): Record<"stdio" | "http", McpServer> => ({
    stdio: {
      name: "ens-wiki",
      transport: "stdio",
      command: process.execPath,
      args: [join(FIXTURES, "fake-mcp-server.mjs"), "stdio", SECRET],
      env: { FAKE_MCP_LOG: stdioLog },
      passEnv: ["FAKE_MCP_TOKEN"],
      tools: ["grep_wiki"],
    },
    http: { name: "ens-wiki", transport: "http", url: httpMcpUrl, bearerTokenEnv: "WIKI_TOKEN" },
  });

  // Point each CLI at the scripted model instead of a real provider.
  const redirect = (id: ResolvedAgent["id"], args: readonly string[]): string[] => {
    if (id === "codex") {
      const prompt = args.length - 1;
      return [...args.slice(0, prompt),
        "-c", 'model_provider="fake"', "-c", 'model_providers.fake.name="fake"',
        "-c", `model_providers.fake.base_url="${responsesUrl}"`, "-c", 'model_providers.fake.wire_api="responses"',
        "-c", 'model_providers.fake.env_key="FAKE_KEY"', ...args.slice(prompt)];
    }
    if (id === "pi") {
      const separator = args.indexOf("--");
      return [...args.slice(0, separator), "-e", join(FIXTURES, "pi-fake-provider.mjs"), ...args.slice(separator)];
    }
    return [...args];
  };

  const cases = [
    ["claude", "stdio"], ["claude", "http"],
    ["codex", "stdio"], ["codex", "http"],
    ["pi", "stdio"], ["pi", "http"],
  ] as const;

  it.each(cases)("%s calls a %s MCP tool with a brokered secret", async (id, transport) => {
    const stdioLog = join(work, `${id}-stdio.log`);
    const server = servers(stdioLog)[transport];
    const before = logLines(httpLog).filter((e) => e.method === "tools/call").length;
    let supportDir = "";
    const result = await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const plan = yield* prepareInvocation({ id, binary: id }, {
        prompt: "search the wiki for resolver",
        cwd: work,
        model: id === "pi" ? "fake/fake-model" : id === "codex" ? "fake-model" : undefined,
        session: "ephemeral",
        userConfig: "auth-only",
        permissionMode: "unattended",
        tools: id === "codex" ? "full" : "files",
        mcpServers: [server],
      });
      supportDir = plan.supportDir ?? "";
      return yield* Effect.promise(() => run(plan, redirect(id, plan.args), {
        ANTHROPIC_BASE_URL: anthropicUrl,
        ANTHROPIC_API_KEY: "dummy",
        FAKE_KEY: "dummy",
        FAKE_MODEL_URL: anthropicUrl,
        FAKE_MCP_TOKEN: SECRET,
        WIKI_TOKEN: SECRET,
      }));
    })));
    if (supportDir) expect(existsSync(supportDir)).toBe(false);
    const log = transport === "stdio" ? logLines(stdioLog) : logLines(httpLog);
    const calls = log.filter((e) => e.method === "tools/call");
    expect(calls.length - (transport === "http" ? before : 0), `${result.stdout.slice(-2000)}\n${result.stderr.slice(-2000)}`).toBe(1);
    if (transport === "stdio") expect(log.find((e) => e.event === "start")?.env).toBe("expected-token");
    else expect(calls.at(-1)?.authorization).toBe("expected-bearer");
  }, 90_000);
});
