import type {
  HttpMcpServer,
  McpServer,
  StdioMcpServer,
} from "../catalog/index.js";

/**
 * Agent-neutral MCP handling: validation plus one renderer per harness.
 *
 * Claude and Codex take MCP configuration inline. Pi has no inline flag, so it
 * gets a static bridge extension (identical bytes every run) that registers the
 * servers named in one environment variable. Secrets are always references
 * (`${NAME}` for Claude/Pi, `*_env_var` keys for Codex), never values.
 */

export class McpConfigError extends Error {
  readonly _tag = "McpConfigError";
}

const SERVER_NAME = /^[A-Za-z0-9_-]+$/;
const TOOL_NAME = /^[A-Za-z0-9_-]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const SENSITIVE_NAME = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|CREDENTIALS?)($|_)/i;
const CREDENTIAL_HEADERS = new Set(["authorization", "proxy-authorization", "cookie"]);

export const PI_MCP_ENV = "AGENT_BIND_PI_MCP_SERVERS";
export const PI_MCP_BRIDGE_FILE = "pi-mcp-servers.mjs";
export const PI_MCP_BRIDGE = `// effect-agent-bind Pi MCP bridge (static; the same bytes for every run).
// Registers the servers in $${PI_MCP_ENV}, a JSON object of mcp.json entries,
// for this session only. Secret values are \${NAME} references that Pi expands.
export default function agentBindMcpServers(pi) {
  const raw = process.env.${PI_MCP_ENV};
  if (raw === undefined || raw === "") throw new Error("${PI_MCP_ENV} is not set");
  for (const [name, config] of Object.entries(JSON.parse(raw))) pi.registerMcpServer(name, config);
}
`;

export const isStdio = (server: McpServer): server is StdioMcpServer =>
  server.transport === "stdio";

const fail = (message: string): never => {
  throw new McpConfigError(message);
};

const checkLiteral = (where: string, value: string, executable = false): void => {
  if (value.includes("${")) fail(`${where} must not contain '\${'; reference secrets by variable name instead`);
  if (executable && value.startsWith("!")) fail(`${where} must not start with '!' (Pi runs it as a command)`);
};

const checkEnvName = (where: string, name: string): void => {
  if (!ENV_NAME.test(name)) fail(`${where} '${name}' is not a valid environment variable name`);
};

const validateStdio = (server: StdioMcpServer): void => {
  if ("url" in server) fail(`MCP server '${server.name}' cannot set both command and url`);
  if (!server.command?.trim()) fail(`MCP server '${server.name}' needs a command`);
  checkLiteral(`MCP server '${server.name}' command`, server.command);
  for (const arg of server.args ?? []) checkLiteral(`MCP server '${server.name}' argument`, arg);
  if (server.cwd !== undefined) checkLiteral(`MCP server '${server.name}' cwd`, server.cwd);
  for (const [name, value] of Object.entries(server.env ?? {})) {
    checkEnvName(`MCP server '${server.name}' env`, name);
    if (SENSITIVE_NAME.test(name)) fail(`MCP server '${server.name}' env '${name}' looks secret; list it in passEnv instead`);
    checkLiteral(`MCP server '${server.name}' env '${name}'`, value, true);
  }
  for (const name of server.passEnv ?? []) {
    checkEnvName(`MCP server '${server.name}' passEnv`, name);
    if (server.env?.[name] !== undefined) fail(`MCP server '${server.name}' sets '${name}' in both env and passEnv`);
  }
};

const validateHttp = (server: HttpMcpServer): void => {
  if ("command" in server) fail(`MCP server '${server.name}' cannot set both url and command`);
  let url: URL | undefined;
  try {
    url = new URL(server.url);
  } catch {
    fail(`MCP server '${server.name}' has an invalid URL`);
  }
  if (url?.protocol !== "http:" && url?.protocol !== "https:") fail(`MCP server '${server.name}' must use HTTP or HTTPS`);
  checkLiteral(`MCP server '${server.name}' url`, server.url);
  const names = new Set<string>();
  const addHeader = (header: string): void => {
    if (!HEADER_NAME.test(header)) fail(`MCP server '${server.name}' header '${header}' is not a valid header name`);
    if (names.has(header.toLowerCase())) fail(`MCP server '${server.name}' sets header '${header}' twice`);
    names.add(header.toLowerCase());
  };
  for (const [header, value] of Object.entries(server.headers ?? {})) {
    addHeader(header);
    if (CREDENTIAL_HEADERS.has(header.toLowerCase())) fail(`MCP server '${server.name}' header '${header}' carries credentials; use bearerTokenEnv or headersFromEnv`);
    checkLiteral(`MCP server '${server.name}' header '${header}'`, value, true);
  }
  for (const [header, variable] of Object.entries(server.headersFromEnv ?? {})) {
    addHeader(header);
    checkEnvName(`MCP server '${server.name}' headersFromEnv`, variable);
  }
  if (server.bearerTokenEnv !== undefined) {
    addHeader("Authorization");
    checkEnvName(`MCP server '${server.name}' bearerTokenEnv`, server.bearerTokenEnv);
  }
};

export const validateMcpServers = (servers: readonly McpServer[]): void => {
  const seen = new Map<string, string>();
  for (const server of servers) {
    if (!SERVER_NAME.test(server.name)) fail(`MCP server name '${server.name}' must contain only letters, digits, '_' or '-'`);
    const key = server.name.replaceAll("-", "_");
    const clash = seen.get(key);
    if (clash !== undefined) fail(clash === server.name ? `duplicate MCP server name '${server.name}'` : `MCP server names '${clash}' and '${server.name}' collide (Pi treats '-' and '_' alike)`);
    seen.set(key, server.name);
    if (server.tools !== undefined) {
      if (server.tools.length === 0) fail(`MCP server '${server.name}' tools must be omitted (all tools) or non-empty`);
      const tools = new Set<string>();
      for (const tool of server.tools) {
        if (!TOOL_NAME.test(tool)) fail(`MCP tool '${tool}' on server '${server.name}' must contain only letters, digits, '_' or '-'`);
        if (tools.has(tool)) fail(`duplicate MCP tool '${tool}' on server '${server.name}'`);
        tools.add(tool);
      }
    }
    if (server.transport !== undefined && server.transport !== "stdio" && server.transport !== "http") {
      fail(`MCP server '${server.name}' has unknown transport '${String(server.transport)}'`);
    }
    if (isStdio(server)) validateStdio(server);
    else validateHttp(server);
  }
};

/** Environment variable names the agent process must receive. */
export const mcpRequiredEnv = (servers: readonly McpServer[]): readonly string[] => [
  ...new Set(servers.flatMap((server) => isStdio(server)
    ? [...(server.passEnv ?? [])]
    : [
      ...(server.bearerTokenEnv === undefined ? [] : [server.bearerTokenEnv]),
      ...Object.values(server.headersFromEnv ?? {}),
    ])),
];

const ref = (name: string): string => `\${${name}}`;

/** mcp.json-style entry shared by Claude (`--mcp-config`) and Pi (`registerMcpServer`). */
const jsonEntry = (server: McpServer): Record<string, unknown> => {
  if (isStdio(server)) {
    const env = {
      ...server.env,
      ...Object.fromEntries((server.passEnv ?? []).map((name) => [name, ref(name)])),
    };
    return {
      command: server.command,
      ...(server.args === undefined ? {} : { args: [...server.args] }),
      ...(server.cwd === undefined ? {} : { cwd: server.cwd }),
      ...(Object.keys(env).length === 0 ? {} : { env }),
    };
  }
  const headers = {
    ...server.headers,
    ...Object.fromEntries(Object.entries(server.headersFromEnv ?? {}).map(([header, name]) => [header, ref(name)])),
    ...(server.bearerTokenEnv === undefined ? {} : { Authorization: `Bearer ${ref(server.bearerTokenEnv)}` }),
  };
  return {
    url: server.url,
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
  };
};

// ---- Claude Code: --mcp-config <json> --strict-mcp-config ------------------

export const claudeMcpConfig = (servers: readonly McpServer[]): string => {
  for (const server of servers) {
    if (isStdio(server) && server.cwd !== undefined) {
      fail(`Claude has no per-server cwd; MCP server '${server.name}' must not set cwd`);
    }
  }
  return JSON.stringify({
    mcpServers: Object.fromEntries(servers.map((server) => [
      server.name,
      { type: isStdio(server) ? "stdio" : "http", ...jsonEntry(server) },
    ])),
  });
};

/** Claude permission rules use the server name exactly as configured. */
export const claudeMcpAllowedTools = (servers: readonly McpServer[]): readonly string[] =>
  servers.flatMap((server) => server.tools === undefined
    ? [`mcp__${server.name}`]
    : server.tools.map((tool) => `mcp__${server.name}__${tool}`));

// ---- Codex: -c mcp_servers.<name>.<key>=<toml> ------------------------------

const tomlString = (value: string): string => JSON.stringify(value);
const tomlArray = (values: readonly string[]): string => `[${values.map(tomlString).join(",")}]`;
const tomlTable = (entries: Readonly<Record<string, string>>): string =>
  `{${Object.entries(entries).map(([key, value]) => `${tomlString(key)}=${tomlString(value)}`).join(",")}}`;

export const codexMcpOverrides = (servers: readonly McpServer[]): readonly string[] =>
  servers.flatMap((server) => {
    const key = (field: string, value: string): string => `mcp_servers.${server.name}.${field}=${value}`;
    const values = isStdio(server)
      ? [
        key("command", tomlString(server.command)),
        ...(server.args === undefined ? [] : [key("args", tomlArray(server.args))]),
        ...(server.cwd === undefined ? [] : [key("cwd", tomlString(server.cwd))]),
        ...(server.env === undefined || Object.keys(server.env).length === 0 ? [] : [key("env", tomlTable(server.env))]),
        ...(server.passEnv === undefined || server.passEnv.length === 0 ? [] : [key("env_vars", tomlArray(server.passEnv))]),
      ]
      : [
        key("url", tomlString(server.url)),
        ...(server.headers === undefined || Object.keys(server.headers).length === 0 ? [] : [key("http_headers", tomlTable(server.headers))]),
        ...(server.headersFromEnv === undefined || Object.keys(server.headersFromEnv).length === 0 ? [] : [key("env_http_headers", tomlTable(server.headersFromEnv))]),
        ...(server.bearerTokenEnv === undefined ? [] : [key("bearer_token_env_var", tomlString(server.bearerTokenEnv))]),
      ];
    return [
      ...values,
      ...(server.tools === undefined ? [] : [key("enabled_tools", tomlArray(server.tools))]),
    ].flatMap((value) => ["-c", value]);
  });

// ---- Pi: -e builtin:mcp -e <supportDir>/pi-mcp-servers.mjs + env JSON -------

export const PI_MCP_RESOURCE_TOOLS = [
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
] as const;

const piName = (value: string): string => value.replace(/[^A-Za-z0-9_]/g, "_");

export const piMcpServersEnv = (servers: readonly McpServer[]): string => JSON.stringify(
  Object.fromEntries(servers.map((server) => [server.name, { ...jsonEntry(server), exposure: "direct" }])),
);

/** `--tools` entries that keep only the requested MCP servers' tools. */
export const piMcpToolPatterns = (servers: readonly McpServer[]): readonly string[] =>
  servers.flatMap((server) => server.tools === undefined
    ? [`mcp__${piName(server.name)}__*`]
    : server.tools.map((tool) => `mcp__${piName(server.name)}__${piName(tool)}`));
