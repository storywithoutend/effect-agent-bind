export type AgentId =
  | "claude"
  | "codex"
  | "pi"
  | "gemini"
  | "cursor"
  | "grok";

export type AgentCatalogEntry = {
  readonly id: AgentId;
  readonly binaries: readonly string[];
  readonly notes: string;
};

export type ProbeHit = {
  readonly id: AgentId;
  readonly binary: string;
  readonly versionLine?: string;
};

export type ProbeCommand = {
  readonly command: string;
  readonly args: readonly string[];
  readonly timeoutMs: number;
};

export type ProbeCommandResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type ProbeExecutor = (
  input: ProbeCommand,
) => Promise<ProbeCommandResult>;

export type ResolvedAgent = {
  readonly id: AgentId;
  readonly binary: string;
};

/**
 * One MCP server description shared by every agent adapter.
 *
 * Secrets never appear as values. Name an environment variable instead
 * (`passEnv`, `bearerTokenEnv`, `headersFromEnv`); the plan lists those names in
 * `requiredEnv` and the caller supplies them to the agent process.
 */
type McpServerBase = {
  /** Letters, digits, `_` or `-`. Names differing only by `-`/`_` collide. */
  readonly name: string;
  /** Tool allowlist by the server's own tool names. Omitted: every tool. */
  readonly tools?: readonly string[];
};

export type StdioMcpServer = McpServerBase & {
  readonly transport: "stdio";
  /** One executable (not a shell string). Must exist where the agent runs. */
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  /** Non-secret literal environment for the server process. */
  readonly env?: Readonly<Record<string, string>>;
  /** Variables forwarded by name from the agent's environment (secrets go here). */
  readonly passEnv?: readonly string[];
};

export type HttpMcpServer = McpServerBase & {
  /** Streamable HTTP. Optional for compatibility with `{ name, url, tools }`. */
  readonly transport?: "http";
  readonly url: string;
  /** Non-secret literal headers. `Authorization` is rejected; use `bearerTokenEnv`. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Header name -> variable holding the complete header value. */
  readonly headersFromEnv?: Readonly<Record<string, string>>;
  /** Sends `Authorization: Bearer $NAME`. */
  readonly bearerTokenEnv?: string;
};

export type McpServer = StdioMcpServer | HttpMcpServer;

export type AgentSelection =
  | {
      readonly kind: "explicit";
      readonly id: AgentId;
    }
  | {
      readonly kind: "auto";
      readonly preference?: readonly AgentId[];
    };

export type InvocationSupportFile = {
  /** Path relative to the plan's `supportDir`. */
  readonly relativePath: string;
  readonly content: string;
};

export type InvocationRequest = {
  readonly prompt: string;
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly model?: string;
  readonly provider?: string;
  readonly timeoutMs?: number;
  readonly mcpServers?: readonly McpServer[];
  /**
   * Absolute paths, as seen by the agent process, of skill files to load
   * explicitly (Pi `--skill`). Global skills stay disabled. Pi only.
   */
  readonly skills?: readonly string[];
  /**
   * Absolute directory, as seen by the agent process, where the caller will
   * write the plan's `supportFiles`. Only needed when an adapter cannot take
   * the configuration inline (Pi with MCP servers). `prepareInvocation` from
   * `effect-agent-bind/support` creates and removes one for host runs.
   */
  readonly supportDir?: string;
  readonly session: "ephemeral" | "persistent";
  readonly userConfig: "auth-only" | "inherit";
  readonly permissionMode: "unattended";
  readonly tools: "files" | "full";
};

export type InvocationPlan = {
  readonly agentId: AgentId;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly model: string;
  readonly timeoutMs: number;
  readonly outputFormat: "jsonl";
  readonly session: "ephemeral" | "persistent";
  readonly userConfig: "auth-only" | "inherit";
  readonly permissionMode: string;
  /** Present only when `supportFiles` is non-empty. */
  readonly supportDir?: string;
  readonly supportFiles?: readonly InvocationSupportFile[];
  /** Environment variable names the agent process must receive (MCP secrets). */
  readonly requiredEnv?: readonly string[];
};

export type NormalizedResult = {
  readonly text: string;
};

export type NormalizedUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalCostUsd: number;
  readonly wallClockSeconds: number;
  readonly turnCount: number;
  readonly commandCount: number;
  readonly outputBytes: number;
};
