import { describe, expect, it } from "vitest";
import {
  InvocationPlanError,
  createInvocationPlan,
} from "../src/invocation/index.js";
import type {
  InvocationRequest,
  ResolvedAgent,
} from "../src/catalog/index.js";

const agent = (id: ResolvedAgent["id"]): ResolvedAgent => ({
  id,
  binary: `/bin/${id}`,
});

const request = (
  overrides: Partial<InvocationRequest> = {},
): InvocationRequest => ({
  prompt: "inspect the captures",
  cwd: "/workspace/eval",
  env: { EVAL_RUN: "1" },
  model: "test-model",
  provider: "anthropic",
  timeoutMs: 1_000,
  session: "ephemeral",
  userConfig: "auth-only",
  permissionMode: "unattended",
  tools: "full",
  ...overrides,
});

const commandLine = (plan: ReturnType<typeof createInvocationPlan>): string =>
  [plan.command, ...plan.args].join(" ");

const SUPPORTED_INVOCATION_IDS = [
  "claude",
  "codex",
  "pi",
  "gemini",
  "grok",
] satisfies readonly ResolvedAgent["id"][];

describe("createInvocationPlan", () => {
  it.each(SUPPORTED_INVOCATION_IDS)(
    "creates a plain structured invocation for %s",
    (id) => {
      const plan = createInvocationPlan(agent(id), request());

      expect(plan).toMatchObject({
        agentId: id,
        cwd: "/workspace/eval",
        env: { EVAL_RUN: "1" },
        model: "test-model",
        outputFormat: "jsonl",
        session: "ephemeral",
        userConfig: "auth-only",
      });
      expect(plan).not.toHaveProperty("files");
      expect(plan).not.toHaveProperty("isolation");
      expect(plan).not.toHaveProperty("permission.blanketBypass");
      expect(commandLine(plan)).not.toMatch(
        /dangerously-bypass|dangerously-skip|bypassPermissions|always-approve|--force|--yolo(?:\s|$)/,
      );
    },
  );

  it("uses Claude unattended permissions without a generated sandbox", () => {
    const plan = createInvocationPlan(agent("claude"), request());

    expect(plan.permissionMode).toBe("dontAsk-allowedTools");
    expect(plan.args).toContain("dontAsk");
    expect(plan.args.join(" ")).toContain("Read,Glob,Grep,Write,Edit,Bash");
    expect(plan.args).toContain("--restricted");
    expect(plan.args).not.toContain("--settings");
  });

  it("plans Claude so a proxy-held subscription token works and user config stays out", () => {
    const plan = createInvocationPlan(agent("claude"), request());
    const settingIndex = plan.args.indexOf("--setting-sources");

    expect(settingIndex).toBeGreaterThan(-1);
    expect(plan.args[settingIndex + 1]).toBe("");
    expect(plan.args).toEqual(expect.arrayContaining([
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--permission-prompts",
      "none",
    ]));
    // --bare ignores CLAUDE_CODE_OAUTH_TOKEN, so it would break subscription auth.
    expect(plan.args).not.toContain("--bare");
    expect(plan.env).toEqual({
      EVAL_RUN: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
    });
    expect(Object.keys(plan.env).join(" ")).not.toMatch(/API_KEY|AUTH_TOKEN|OAUTH_TOKEN|BASE_URL/);
  });

  it("disables the Codex inner sandbox without using its blanket bypass flag", () => {
    const plan = createInvocationPlan(agent("codex"), request());

    expect(plan.permissionMode).toBe("never-danger-full-access");
    expect(plan.args).toContain("danger-full-access");
    expect(plan.args).toContain('approval_policy="never"');
    expect(plan.args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
  });

  it("adds typed HTTP MCP configuration to Claude", () => {
    const plan = createInvocationPlan(agent("claude"), request({
      mcpServers: [{
        name: "ens-wiki",
        url: "http://127.0.0.1:8787/mcp",
        tools: ["grep_wiki"],
      }],
    }));

    const configIndex = plan.args.indexOf("--mcp-config");
    expect(configIndex).toBeGreaterThan(-1);
    expect(JSON.parse(plan.args[configIndex + 1] ?? "{}")).toEqual({
      mcpServers: {
        "ens-wiki": {
          type: "http",
          url: "http://127.0.0.1:8787/mcp",
        },
      },
    });
    // Claude permission rules keep the server name as written (verified on 2.1.317).
    expect(plan.args.join(" ")).toContain("mcp__ens-wiki__grep_wiki");
    expect(plan.args.join(" ")).toContain("ReadMcpResourceTool");
  });

  it("adds typed HTTP MCP configuration to Codex", () => {
    const plan = createInvocationPlan(agent("codex"), request({
      mcpServers: [{ name: "wiki", url: "http://127.0.0.1:8787/mcp" }],
    }));

    expect(plan.args).toContain(
      'mcp_servers.wiki.url="http://127.0.0.1:8787/mcp"',
    );
  });

  it.each([
    [[{ name: "bad name", url: "http://127.0.0.1:8787/mcp" }]],
    [[{ name: "wiki", url: "file:///tmp/wiki" }]],
    [[{ name: "wiki", url: "http://127.0.0.1:8787/mcp", tools: [""] }]],
    [[{ name: "wiki", url: "http://127.0.0.1:8787/mcp", tools: ["grep_wiki,WebFetch"] }]],
    [[{ name: "wiki", url: "http://127.0.0.1:8787/mcp", tools: ["grep_wiki", "grep_wiki"] }]],
    [[
      { name: "wiki", url: "http://127.0.0.1:8787/mcp" },
      { name: "wiki", url: "http://127.0.0.1:8788/mcp" },
    ]],
  ])("rejects invalid MCP configuration", (mcpServers) => {
    expect(() => createInvocationPlan(agent("claude"), request({ mcpServers })))
      .toThrow(InvocationPlanError);
  });

  it("adds Pi MCP servers through the bridge extension without moving the agent dir", () => {
    const plan = createInvocationPlan(agent("pi"), request({
      cwd: "/workspace/eval",
      supportDir: "/workspace/.support",
      mcpServers: [{
        name: "wiki",
        url: "http://127.0.0.1:8787/mcp",
        tools: ["grep_wiki"],
      }],
    }));

    expect(plan.env).not.toHaveProperty("PI_CODING_AGENT_DIR");
    expect(plan.args).toContain("--no-extensions");
    expect(plan.args).not.toContain("--no-mcp");
    expect(JSON.parse(plan.env.AGENT_BIND_PI_MCP_SERVERS ?? "{}")).toEqual({
      wiki: { url: "http://127.0.0.1:8787/mcp", exposure: "direct" },
    });
    expect(plan.supportFiles?.map((file) => file.relativePath)).toEqual(["pi-mcp-servers.mjs"]);
  });

  it("fails closed when an agent has no HTTP MCP plan", () => {
    expect(() => createInvocationPlan(agent("gemini"), request({
      mcpServers: [{ name: "wiki", url: "http://127.0.0.1:8787/mcp" }],
    }))).toThrow(InvocationPlanError);
  });

  it("uses Pi built-in tools without a generated extension", () => {
    const plan = createInvocationPlan(agent("pi"), request());

    expect(plan.permissionMode).toBe("built-in-tools");
    expect(plan.args).toContain("+grep,+find,+ls");
    expect(plan.args).not.toContain("--exclude-tools");
    expect(plan.args).toContain("--provider");
    expect(plan.args).toContain("anthropic");
    expect(plan.args).not.toContain("--no-builtin-tools");
    expect(plan.args).not.toContain("--extension");
    expect(plan.args).not.toContain("--offline");
  });

  it("removes shell tools from the Claude file-only profile", () => {
    const plan = createInvocationPlan(agent("claude"), request({ tools: "files" }));

    expect(commandLine(plan)).not.toMatch(/(?:^|,)Bash(?:,|$)/);
  });

  it("removes the Pi shell tool without replacing MCP tool selection", () => {
    const plan = createInvocationPlan(agent("pi"), request({ tools: "files" }));
    const excludeIndex = plan.args.indexOf("--exclude-tools");

    expect(plan.args[excludeIndex + 1]).toBe("bash");
    expect(plan.args).toContain("+grep,+find,+ls");
  });

  it("fails closed when Codex cannot provide a file-only tool profile", () => {
    expect(() => createInvocationPlan(agent("codex"), request({ tools: "files" }))).toThrow(InvocationPlanError)
  })

  it("fails closed instead of inheriting user execution configuration", () => {
    expect(() =>
      createInvocationPlan(
        agent("claude"),
        request({ userConfig: "inherit" }),
      ),
    ).toThrow(InvocationPlanError);
  });

  it("refuses Cursor unattended writes because they require --force", () => {
    expect(() => createInvocationPlan(agent("cursor"), request())).toThrow(
      InvocationPlanError,
    );
  });
});

describe("skills", () => {
  it("loads only the requested skill files for pi, after --no-skills", () => {
    const plan = createInvocationPlan(agent("pi"), request({ skills: ["/work/case-data/skill/SKILL.md"] }));
    const noSkills = plan.args.indexOf("--no-skills");
    const skill = plan.args.indexOf("--skill");
    expect(noSkills).toBeGreaterThanOrEqual(0);
    expect(skill).toBeGreaterThan(noSkills);
    expect(plan.args[skill + 1]).toBe("/work/case-data/skill/SKILL.md");
    expect(plan.args.indexOf("--")).toBeGreaterThan(skill);
  });

  it("adds no --skill when skills are omitted", () => {
    expect(createInvocationPlan(agent("pi"), request()).args).not.toContain("--skill");
  });

  it("rejects relative skill paths", () => {
    expect(() => createInvocationPlan(agent("pi"), request({ skills: ["SKILL.md"] }))).toThrow(InvocationPlanError);
  });

  it("rejects skill paths containing NUL", () => {
    expect(() => createInvocationPlan(agent("pi"), request({ skills: ["/work/skill\0/SKILL.md"] }))).toThrow(InvocationPlanError);
  });

  it.each(["claude", "codex", "gemini", "grok"] as const)("rejects skills for %s, which has no explicit skill flag here", (id) => {
    expect(() => createInvocationPlan(agent(id), request({ skills: ["/work/SKILL.md"] }))).toThrow(InvocationPlanError);
  });
});
