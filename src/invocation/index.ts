import type {
  AgentId,
  InvocationPlan,
  InvocationRequest,
  ResolvedAgent,
} from "../catalog/index.js";
import {
  claudeMcpAllowedTools,
  claudeMcpConfig,
  codexMcpOverrides,
  McpConfigError,
  mcpRequiredEnv,
  PI_MCP_BRIDGE,
  PI_MCP_BRIDGE_FILE,
  PI_MCP_ENV,
  PI_MCP_RESOURCE_TOOLS,
  piMcpServersEnv,
  piMcpToolPatterns,
  validateMcpServers,
} from "../mcp/index.js";

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1_000;
const MCP_AGENTS: readonly AgentId[] = ["claude", "codex", "pi"];

const mcpServers = (
  request: InvocationRequest,
): NonNullable<InvocationRequest["mcpServers"]> => request.mcpServers ?? [];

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
): InvocationPlan => {
  const requiredEnv = mcpRequiredEnv(mcpServers(request));
  return {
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
  ...(supportFiles.length === 0 ? {} : { supportDir: request.supportDir, supportFiles }),
  ...(requiredEnv.length === 0 ? {} : { requiredEnv }),
  };
};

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
    : `${baseTools},ListMcpResourcesTool,ReadMcpResourceTool`;
  const allowedTools = [
    tools,
    ...claudeMcpAllowedTools(servers),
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
        ? ["--mcp-config", claudeMcpConfig(servers)]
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
    // No telemetry, error reporting, or auto-update calls; credentials stay with the caller.
    { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" },
  );
}

const codexPlan = (
  agent: ResolvedAgent,
  request: InvocationRequest,
): InvocationPlan => {
  const servers = mcpServers(request);
  return basePlan(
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
      // ChatGPT app connectors arrive as an MCP server even with --ignore-user-config.
      // Only MCP runs turn them off, so plans without MCP stay as they were.
      ...(servers.length === 0 ? [] : ["--disable", "apps"]),
      ...codexMcpOverrides(servers),
      ...modelArgs("--model", request.model),
      request.prompt,
    ],
    "never-danger-full-access",
  );
};

const PI_BUILTIN_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;

const piToolArgs = (request: InvocationRequest): readonly string[] => {
  const servers = mcpServers(request);
  if (servers.length === 0) {
    return [
      "--tools",
      "+grep,+find,+ls",
      ...(request.tools === "files" ? ["--exclude-tools", "bash"] : []),
    ];
  }
  // An explicit allowlist that names mcp__ entries also filters MCP tools, so only
  // the requested servers' tools reach the model.
  const builtins = PI_BUILTIN_TOOLS.filter((tool) => request.tools === "full" || tool !== "bash");
  return [
    "--tools",
    [...builtins, ...PI_MCP_RESOURCE_TOOLS, ...piMcpToolPatterns(servers)].join(","),
    ...(request.tools === "files" ? ["--exclude-tools", "bash"] : []),
  ];
};

const piPlan = (
  agent: ResolvedAgent,
  request: InvocationRequest,
): InvocationPlan => {
  const servers = mcpServers(request);
  if (servers.length > 0 && !request.supportDir) {
    throw new InvocationPlanError(
      "invalid_request",
      "pi MCP servers need supportDir for the bridge extension; use prepareInvocation from effect-agent-bind/support",
    );
  }
  return basePlan(
    agent,
    request,
    [
      "--print",
      "--mode",
      "json",
      ...(request.session === "ephemeral" ? ["--no-session"] : []),
      "--no-extensions",
      ...(servers.length === 0
        ? ["--no-mcp"]
        : ["-e", "builtin:mcp", "-e", `${request.supportDir}/${PI_MCP_BRIDGE_FILE}`]),
      "--no-skills",
      ...(request.skills ?? []).flatMap((skill) => ["--skill", skill]),
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--no-approve",
      ...piToolArgs(request),
      ...modelArgs("--provider", request.provider),
      ...modelArgs("--model", request.model),
      "--",
      request.prompt,
    ],
    servers.length === 0 ? "built-in-tools" : "built-in-tools+mcp-bridge",
    servers.length === 0 ? {} : { [PI_MCP_ENV]: piMcpServersEnv(servers) },
    servers.length === 0
      ? []
      : [{ relativePath: PI_MCP_BRIDGE_FILE, content: PI_MCP_BRIDGE }],
  );
};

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
  try {
    validateMcpServers(mcpServers(request));
  } catch (cause) {
    if (cause instanceof McpConfigError) throw new InvocationPlanError("invalid_request", cause.message);
    throw cause;
  }
  if (mcpServers(request).length > 0 && !MCP_AGENTS.includes(agent.id)) {
    throw new InvocationPlanError(
      "unsupported_policy",
      `${agent.id} has no fail-closed MCP invocation plan`,
    );
  }
  const skills = request.skills ?? [];
  if (skills.some((skill) => !skill.startsWith("/") || skill.includes("\0"))) {
    throw new InvocationPlanError("invalid_request", "skills must be absolute paths");
  }
  if (skills.length > 0 && agent.id !== "pi") {
    throw new InvocationPlanError("unsupported_policy", `${agent.id} has no explicit skill loading in this adapter`);
  }
  if (request.supportDir !== undefined && !request.supportDir.startsWith("/")) {
    throw new InvocationPlanError("invalid_request", "supportDir must be an absolute path");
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
  try {
    return build(agent, request);
  } catch (cause) {
    if (cause instanceof McpConfigError) throw new InvocationPlanError("unsupported_policy", cause.message);
    throw cause;
  }
};
