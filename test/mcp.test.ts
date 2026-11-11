import { existsSync, readFileSync, statSync } from "node:fs";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  InvocationPlanError,
  createInvocationPlan,
} from "../src/invocation/index.js";
import { prepareInvocation } from "../src/support/index.js";
import type {
  InvocationRequest,
  McpServer,
  ResolvedAgent,
} from "../src/catalog/index.js";

const agent = (id: ResolvedAgent["id"]): ResolvedAgent => ({ id, binary: `/bin/${id}` });

const request = (overrides: Partial<InvocationRequest> = {}): InvocationRequest => ({
  prompt: "use the wiki",
  cwd: "/workspace/eval",
  session: "ephemeral",
  userConfig: "auth-only",
  permissionMode: "unattended",
  tools: "full",
  ...overrides,
});

const stdioWiki: McpServer = {
  name: "ens-wiki",
  transport: "stdio",
  command: "node",
  args: ["/opt/wiki/server.mjs", "--stdio"],
  env: { WIKI_MODE: "eval" },
  passEnv: ["WIKI_TOKEN"],
  tools: ["grep_wiki"],
};

const httpWiki: McpServer = {
  name: "ens-wiki",
  transport: "http",
  url: "http://127.0.0.1:8787/mcp",
  headers: { "X-Client": "agent-bind" },
  bearerTokenEnv: "WIKI_TOKEN",
};

const argAfter = (args: readonly string[], flag: string): string => {
  const index = args.indexOf(flag);
  expect(index, `${flag} missing`).toBeGreaterThan(-1);
  return args[index + 1] ?? "";
};

const codexOverrides = (args: readonly string[]): string[] =>
  args.flatMap((arg, i) => (args[i - 1] === "-c" && arg.startsWith("mcp_servers.") ? [arg] : []));

describe("one MCP interface across agents", () => {
  it("emits an inline Claude --mcp-config with env references, not secrets", () => {
    const plan = createInvocationPlan(agent("claude"), request({ mcpServers: [stdioWiki] }));
    expect(JSON.parse(argAfter(plan.args, "--mcp-config"))).toEqual({
      mcpServers: {
        "ens-wiki": {
          type: "stdio",
          command: "node",
          args: ["/opt/wiki/server.mjs", "--stdio"],
          env: { WIKI_MODE: "eval", WIKI_TOKEN: "${WIKI_TOKEN}" },
        },
      },
    });
    expect(plan.args).toContain("--strict-mcp-config");
    expect(plan.requiredEnv).toEqual(["WIKI_TOKEN"]);
    expect(plan.supportFiles ?? []).toEqual([]);
  });

  it("allows Claude MCP tools by their real (unmangled) names", () => {
    const plan = createInvocationPlan(agent("claude"), request({ mcpServers: [stdioWiki] }));
    const allowed = argAfter(plan.args, "--allowedTools").split(",");
    expect(allowed).toContain("mcp__ens-wiki__grep_wiki");
    expect(allowed).not.toContain("mcp__ens_wiki__grep_wiki");
  });

  it("allows a whole Claude server when no tool list is given", () => {
    const plan = createInvocationPlan(agent("claude"), request({ mcpServers: [httpWiki] }));
    expect(argAfter(plan.args, "--allowedTools").split(",")).toContain("mcp__ens-wiki");
    expect(JSON.parse(argAfter(plan.args, "--mcp-config")).mcpServers["ens-wiki"]).toEqual({
      type: "http",
      url: "http://127.0.0.1:8787/mcp",
      headers: { "X-Client": "agent-bind", Authorization: "Bearer ${WIKI_TOKEN}" },
    });
  });

  it("emits Codex -c overrides for stdio servers, forwarding secrets by name", () => {
    const plan = createInvocationPlan(agent("codex"), request({ mcpServers: [stdioWiki] }));
    expect(codexOverrides(plan.args)).toEqual([
      'mcp_servers.ens-wiki.command="node"',
      'mcp_servers.ens-wiki.args=["/opt/wiki/server.mjs","--stdio"]',
      'mcp_servers.ens-wiki.env={"WIKI_MODE"="eval"}',
      'mcp_servers.ens-wiki.env_vars=["WIKI_TOKEN"]',
      'mcp_servers.ens-wiki.enabled_tools=["grep_wiki"]',
    ]);
    expect(plan.args.join(" ")).not.toContain("${");
    expect(plan.requiredEnv).toEqual(["WIKI_TOKEN"]);
  });

  it("emits Codex -c overrides for HTTP servers with bearer_token_env_var", () => {
    const plan = createInvocationPlan(agent("codex"), request({ mcpServers: [httpWiki] }));
    expect(codexOverrides(plan.args)).toEqual([
      'mcp_servers.ens-wiki.url="http://127.0.0.1:8787/mcp"',
      'mcp_servers.ens-wiki.http_headers={"X-Client"="agent-bind"}',
      'mcp_servers.ens-wiki.bearer_token_env_var="WIKI_TOKEN"',
    ]);
  });

  it("keeps Codex from loading ChatGPT app connectors as extra MCP tools", () => {
    const plan = createInvocationPlan(agent("codex"), request({ mcpServers: [httpWiki] }));
    expect(argAfter(plan.args, "--disable")).toBe("apps");
  });

  // Decision (David, 2026-11-11): only MCP runs get --disable apps; plain runs are unchanged.
  it.each([
    ["no mcpServers", {}],
    ["an empty mcpServers list", { mcpServers: [] }],
  ])("leaves Codex runs with %s exactly as before (no --disable apps)", (_label, overrides) => {
    const plan = createInvocationPlan(agent("codex"), request(overrides as Partial<InvocationRequest>));
    expect(plan.args).not.toContain("--disable");
    expect(plan.args).not.toContain("apps");
  });

  // Decision (David, 2026-11-11): no tools list means the agent's default for that server, i.e. all its tools.
  it("treats a server without a tools list as all of its tools on every agent", () => {
    const open = { name: "ens-wiki", transport: "http", url: "http://127.0.0.1:8787/mcp" } as const;
    const claude = createInvocationPlan(agent("claude"), request({ mcpServers: [open] }));
    const claudeAllowed = argAfter(claude.args, "--allowedTools").split(",");
    expect(claudeAllowed).toContain("mcp__ens-wiki");
    expect(claudeAllowed.some((tool) => tool.startsWith("mcp__ens-wiki__"))).toBe(false);

    const codex = createInvocationPlan(agent("codex"), request({ mcpServers: [open] }));
    expect(codexOverrides(codex.args).some((arg) => arg.includes("enabled_tools"))).toBe(false);

    const pi = createInvocationPlan(agent("pi"), request({ mcpServers: [open], supportDir: "/tmp/s" }));
    expect(argAfter(pi.args, "--tools").split(",")).toContain("mcp__ens_wiki__*");
  });

  it("loads Pi MCP servers through a static bridge extension, not a replacement agent dir", () => {
    const plan = createInvocationPlan(agent("pi"), request({
      mcpServers: [stdioWiki],
      supportDir: "/tmp/agent-bind-x",
    }));
    expect(plan.env).not.toHaveProperty("PI_CODING_AGENT_DIR");
    expect(plan.args).toContain("--no-extensions");
    expect(plan.args).not.toContain("--no-mcp");
    expect(plan.args.join(" ")).toContain("-e builtin:mcp -e /tmp/agent-bind-x/pi-mcp-servers.mjs");
    expect(plan.supportDir).toBe("/tmp/agent-bind-x");
    expect(plan.supportFiles).toHaveLength(1);
    const file = plan.supportFiles?.[0];
    expect(file?.relativePath).toBe("pi-mcp-servers.mjs");
    expect(file?.content).toContain("registerMcpServer");
    expect(file?.content).toContain("AGENT_BIND_PI_MCP_SERVERS");
    expect(JSON.parse(plan.env.AGENT_BIND_PI_MCP_SERVERS ?? "{}")).toEqual({
      "ens-wiki": {
        command: "node",
        args: ["/opt/wiki/server.mjs", "--stdio"],
        env: { WIKI_MODE: "eval", WIKI_TOKEN: "${WIKI_TOKEN}" },
        exposure: "direct",
      },
    });
  });

  it("ships the same Pi bridge bytes for every server set", () => {
    const one = createInvocationPlan(agent("pi"), request({ mcpServers: [stdioWiki], supportDir: "/a" }));
    const two = createInvocationPlan(agent("pi"), request({ mcpServers: [httpWiki], supportDir: "/b" }));
    expect(one.supportFiles).toEqual(two.supportFiles);
  });

  it("restricts Pi MCP tools to the requested servers and tools", () => {
    const plan = createInvocationPlan(agent("pi"), request({
      tools: "files",
      mcpServers: [stdioWiki, { ...httpWiki, name: "docs" }],
      supportDir: "/tmp/s",
    }));
    expect(argAfter(plan.args, "--tools").split(",")).toEqual([
      "read", "edit", "write", "grep", "find", "ls",
      "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource",
      "mcp__ens_wiki__grep_wiki", "mcp__docs__*",
    ]);
  });

  it("requires a support directory for Pi MCP plans", () => {
    expect(() => createInvocationPlan(agent("pi"), request({ mcpServers: [stdioWiki] })))
      .toThrow(/supportDir/);
  });

  it("still accepts the earlier HTTP-only shape { name, url, tools }", () => {
    const plan = createInvocationPlan(agent("codex"), request({
      mcpServers: [{ name: "wiki", url: "http://127.0.0.1:8787/mcp" }],
    }));
    expect(plan.args).toContain('mcp_servers.wiki.url="http://127.0.0.1:8787/mcp"');
  });

  it.each([
    ["a literal Authorization header", { ...httpWiki, headers: { Authorization: "Bearer abc" } }],
    ["a secret-looking literal env value name", { ...stdioWiki, env: { WIKI_TOKEN: "abc" } }],
    ["a literal that would expand", { ...stdioWiki, env: { MODE: "${HOME}" } }],
    ["a literal that Pi would execute", { ...httpWiki, headers: { "X-A": "!cat ~/.ssh/id_rsa" } }],
    ["a bad env var name", { ...stdioWiki, passEnv: ["BAD-NAME"] }],
    ["an empty stdio command", { ...stdioWiki, command: "" }],
    ["a non-HTTP url", { ...httpWiki, url: "file:///etc/passwd" }],
  ])("rejects %s", (_label, server) => {
    expect(() => createInvocationPlan(agent("claude"), request({ mcpServers: [server as McpServer] })))
      .toThrow(InvocationPlanError);
  });

  it("rejects server names that only differ by '-' and '_' (Pi treats them as one)", () => {
    expect(() => createInvocationPlan(agent("claude"), request({
      mcpServers: [httpWiki, { ...httpWiki, name: "ens_wiki" }],
    }))).toThrow(InvocationPlanError);
  });

  it.each(["gemini", "grok"] as const)("fails closed for %s, which has no MCP plan", (id) => {
    expect(() => createInvocationPlan(agent(id), request({ mcpServers: [httpWiki] })))
      .toThrow(InvocationPlanError);
  });
});

describe("prepareInvocation owns the support directory", () => {
  it("writes support files privately and removes them when the scope closes", async () => {
    let seen: { dir: string; file: string; dirMode: number; fileMode: number } | undefined;
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const plan = yield* prepareInvocation(agent("pi"), request({ mcpServers: [stdioWiki] }));
      const dir = plan.supportDir ?? "";
      const file = `${dir}/pi-mcp-servers.mjs`;
      expect(readFileSync(file, "utf8")).toBe(plan.supportFiles?.[0]?.content);
      seen = { dir, file, dirMode: statSync(dir).mode & 0o777, fileMode: statSync(file).mode & 0o777 };
    })));
    expect(seen?.dirMode).toBe(0o700);
    expect(seen?.fileMode).toBe(0o600);
    expect(existsSync(seen?.dir ?? "/nonexistent-placeholder")).toBe(false);
  });

  it("does not create a directory when the plan needs no files", async () => {
    const plan = await Effect.runPromise(Effect.scoped(
      prepareInvocation(agent("claude"), request({ mcpServers: [httpWiki] })),
    ));
    expect(plan.supportDir).toBeUndefined();
  });

  it("removes the directory even when the scoped work fails", async () => {
    let dir = "";
    const exit = await Effect.runPromiseExit(Effect.scoped(Effect.gen(function* () {
      const plan = yield* prepareInvocation(agent("pi"), request({ mcpServers: [stdioWiki] }));
      dir = plan.supportDir ?? "";
      return yield* Effect.fail("boom");
    })));
    expect(exit._tag).toBe("Failure");
    expect(dir).not.toBe("");
    expect(existsSync(dir)).toBe(false);
  });
});
