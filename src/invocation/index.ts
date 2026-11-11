import { resolve } from "node:path";

import type {
  AgentId,
  InvocationPlan,
  InvocationRequest,
  ResolvedAgent,
} from "../catalog/index.js";

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1_000;
const MCP_SERVER_NAME = /^[A-Za-z0-9_-]+$/;
const MCP_TOOL_NAME = /^[A-Za-z0-9_-]+$/;

const mcpServers = (
  request: InvocationRequest,
): NonNullable<InvocationRequest["mcpServers"]> => request.mcpServers ?? [];

const validateMcpServers = (request: InvocationRequest): void => {
  const names = new Set<string>();
  for (const server of mcpServers(request)) {
    if (!MCP_SERVER_NAME.test(server.name)) {
      throw new InvocationPlanError(
        "invalid_request",
        `MCP server name '${server.name}' must contain only letters, digits, '_' or '-'`,
      );
    }
    if (names.has(server.name)) {
      throw new InvocationPlanError(
        "invalid_request",
        `duplicate MCP server name '${server.name}'`,
      );
    }
    names.add(server.name);
    let url: URL;
    try {
      url = new URL(server.url);
    } catch {
      throw new InvocationPlanError(
        "invalid_request",
        `MCP server '${server.name}' has an invalid URL`,
      );
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new InvocationPlanError(
        "invalid_request",
        `MCP server '${server.name}' must use HTTP or HTTPS`,
      );
    }
    const tools = new Set<string>();
    for (const tool of server.tools ?? []) {
      if (!MCP_TOOL_NAME.test(tool)) {
        throw new InvocationPlanError(
          "invalid_request",
          `MCP tool '${tool}' on server '${server.name}' must contain only letters, digits, '_' or '-'`,
        );
      }
      if (tools.has(tool)) {
        throw new InvocationPlanError(
          "invalid_request",
          `duplicate MCP tool '${tool}' on server '${server.name}'`,
        );
      }
      tools.add(tool);
    }
  }
};

const claudeMcpConfig = (request: InvocationRequest): string => JSON.stringify({
  mcpServers: Object.fromEntries(
    mcpServers(request).map((server) => [
      server.name,
      { type: "http", url: server.url },
    ]),
  ),
});

const mcpToolNames = (
  server: NonNullable<InvocationRequest["mcpServers"]>[number],
): readonly string[] => (server.tools ?? []).map(
  (tool) => `mcp__${server.name.replaceAll("-", "_")}__${tool}`,
);

const piMcpConfig = (request: InvocationRequest): string => `${JSON.stringify({
  mcpServers: Object.fromEntries(
    mcpServers(request).map((server) => [
      server.name,
      {
        url: server.url,
        exposure: "direct",
      },
    ]),
  ),
}, null, 2)}\n`;

export class InvocationPlanError extends Error {
  readonly _tag = "InvocationPlanError";

  constructor(
    readonly code: "unsupported_policy" | "invalid_request",
    message: string,
  ) {
    super(message);
  }
}

const modelArgs = (
  flag: string,
  model: string | undefined,
): readonly string[] => (model ? [flag, model] : []);

const basePlan = (
  agent: ResolvedAgent,
  request: InvocationRequest,
  args: readonly string[],
  permissionMode: string,
  env: Readonly<Record<string, string>> = {},
  supportFiles: InvocationPlan["supportFiles"] = [],
): InvocationPlan => ({
  agentId: agent.id,
  command: agent.binary,
  args,
  cwd: request.cwd,
  env: { ...request.env, ...env },
  model: request.model ?? "default",
  timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  outputFormat: "jsonl",
  session: request.session,
  userConfig: request.userConfig,
  permissionMode,
  ...(supportFiles.length === 0 ? {} : { supportFiles }),
});

const claudePlan = (
  agent: ResolvedAgent,
  request: InvocationRequest,
): InvocationPlan => {
  const baseTools = request.tools === "full"
    ? "Read,Glob,Grep,Write,Edit,Bash"
    : "Read,Glob,Grep,Write,Edit";
  const servers = mcpServers(request);
  const tools = servers.length === 0
    ? baseTools
    : `${baseTools},ReadMcpResourceTool`;
  const allowedTools = [
    tools,
    ...servers.flatMap(mcpToolNames),
  ].join(",");
  return basePlan(
    agent,
    request,
    [
      "-p",
      request.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "dontAsk",
      "--permission-prompts",
      "none",
      "--restricted",
      "--setting-sources",
      "",
      ...(servers.length > 0
        ? ["--mcp-config", claudeMcpConfig(request)]
        : []),
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--tools",
      tools,
      "--allowedTools",
      allowedTools,
      ...(request.session === "ephemeral"
        ? ["--no-session-persistence"]
        : []),
      ...modelArgs("--model", request.model),
    ],
    "dontAsk-allowedTools",
  );
}

const codexPlan = (
  agent: ResolvedAgent,
  request: InvocationRequest,
): InvocationPlan =>
  basePlan(
    agent,
    request,
    [
      "exec",
      "--json",
      ...(request.session === "ephemeral" ? ["--ephemeral"] : []),
      "--skip-git-repo-check",
      "--ignore-user-config",
      "--ignore-rules",
      "-c",
      'approval_policy="never"',
      "--sandbox",
      "danger-full-access",
      "-C",
      request.cwd,
      ...mcpServers(request).flatMap((server) => [
        "-c",
        `mcp_servers.${server.name}.url=${JSON.stringify(server.url)}`,
      ]),
      ...modelArgs("--model", request.model),
      request.prompt,
    ],
    "never-danger-full-access",
  );

const piPlan = (
  agent: ResolvedAgent,
  request: InvocationRequest,
): InvocationPlan => {
  const servers = mcpServers(request);
  const agentDirectory = resolve(request.cwd, ".pi-agent");
  return basePlan(
    agent,
    request,
    [
      "--print",
      "--mode",
      "json",
      ...(request.session === "ephemeral" ? ["--no-session"] : []),
      ...(servers.length === 0 ? ["--no-extensions", "--no-mcp"] : []),
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--no-approve",
      "--tools",
      "+grep,+find,+ls",
      ...(request.tools === "files" ? ["--exclude-tools", "bash"] : []),
      ...modelArgs("--provider", request.provider),
      ...modelArgs("--model", request.model),
      "--",
      request.prompt,
    ],
    servers.length === 0 ? "built-in-tools" : "built-in-tools+isolated-mcp",
    servers.length === 0 ? {} : { PI_CODING_AGENT_DIR: agentDirectory },
    servers.length === 0
      ? []
      : [{ relativePath: ".pi-agent/mcp.json", content: piMcpConfig(request) }],
  );
}

const geminiPlan = (
  agent: ResolvedAgent,
  request: InvocationRequest,
): InvocationPlan =>
  basePlan(
    agent,
    request,
    [
      "--prompt",
      request.prompt,
      "--output-format",
      "stream-json",
      "--skip-trust",
      "--approval-mode",
      "auto_edit",
      ...modelArgs("--model", request.model),
    ],
    "auto-edit",
  );

const grokPlan = (
  agent: ResolvedAgent,
  request: InvocationRequest,
): InvocationPlan =>
  basePlan(
    agent,
    request,
    [
      "--cwd",
      request.cwd,
      "--single",
      request.prompt,
      "--output-format",
      "streaming-json",
      "--permission-mode",
      "dontAsk",
      "--disable-web-search",
      "--no-subagents",
      "--no-memory",
      "--no-leader",
      "--no-auto-update",
      "--tools",
      "read,grep,edit,bash",
      ...modelArgs("--model", request.model),
    ],
    "dontAsk",
  );

type PlanBuilder = (
  agent: ResolvedAgent,
  request: InvocationRequest,
) => InvocationPlan;

const PLAN_BUILDERS: Partial<Record<AgentId, PlanBuilder>> = {
  claude: claudePlan,
  codex: codexPlan,
  pi: piPlan,
  gemini: geminiPlan,
  grok: grokPlan,
};

export const createInvocationPlan = (
  agent: ResolvedAgent,
  request: InvocationRequest,
): InvocationPlan => {
  if (!request.prompt.trim()) {
    throw new InvocationPlanError("invalid_request", "prompt must not be empty");
  }
  if (!request.cwd) {
    throw new InvocationPlanError("invalid_request", "cwd must not be empty");
  }
  validateMcpServers(request);
  if (mcpServers(request).length > 0 && !["claude", "codex", "pi"].includes(agent.id)) {
    throw new InvocationPlanError(
      "unsupported_policy",
      `${agent.id} has no fail-closed HTTP MCP invocation plan`,
    );
  }
  if (request.userConfig === "inherit") {
    throw new InvocationPlanError(
      "unsupported_policy",
      "inherited user configuration can add tools, hooks, or execution rules",
    );
  }
  if (request.tools === "files" && agent.id !== "claude" && agent.id !== "pi") {
    throw new InvocationPlanError(
      "unsupported_policy",
      `${agent.id} cannot disable process tools for the file-only profile`,
    );
  }
  const build = PLAN_BUILDERS[agent.id];
  if (!build) {
    throw new InvocationPlanError(
      "unsupported_policy",
      `${agent.id} has no unattended invocation without a blanket approval flag`,
    );
  }
  return build(agent, request);
};
