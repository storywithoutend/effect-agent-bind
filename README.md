# effect-agent-bind

`effect-agent-bind` is a small allowlisted adapter for coding-agent CLIs. It catalogs known harnesses, probes binaries through a caller-owned process boundary, selects one fail-closed, builds a structured invocation, and normalizes structured usage output.

It does not execute an agent or provide filesystem, Git, process, credential, or network isolation. The caller owns the execution boundary.

## Install

```sh
npm install effect-agent-bind
```

Node.js 22 or later is required.

## Supported catalog

| ID | Binary | Unattended invocation |
| --- | --- | --- |
| `claude` | `claude` | Claude stream JSON with explicit tools |
| `codex` | `codex` | Codex JSONL with its inner sandbox disabled |
| `pi` | `pi` | Pi JSON mode with explicit built-in tools |
| `gemini` | `gemini` | Gemini stream JSON |
| `cursor` | `cursor-agent` | Catalog and probe only; unattended writes fail closed |
| `grok` | `grok` | Grok streaming JSON |

Claude and Pi support both `full` and `files` tool profiles. Other harnesses fail closed for `files` because they cannot reliably remove process tools.

## API

```ts
import {
  createInvocationPlan,
  normalizeResult,
  normalizeUsage,
  probeInstalledAgentsWith,
  selectAgent,
} from "effect-agent-bind"

const hits = await probeInstalledAgentsWith(async ({ command, args }) => {
  const result = await sandbox.exec([command, ...args])
  return {
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
  }
})

const agent = selectAgent({ kind: "explicit", id: "claude" }, hits)
const plan = createInvocationPlan(agent, {
  prompt: "inspect the captures",
  cwd: "/workspace/eval",
  model: "claude-haiku-4-5",
  provider: "anthropic",
  mcpServers: [{
    name: "wiki",
    url: "http://127.0.0.1:8787/mcp",
    tools: ["grep_wiki"],
  }],
  session: "ephemeral",
  userConfig: "auth-only",
  permissionMode: "unattended",
  tools: "full",
})

const result = await sandbox.exec(
  [plan.command, ...plan.args],
  { cwd: plan.cwd, env: plan.env },
)
const usage = normalizeUsage(plan.agentId, result.stdout, elapsedSeconds)
const finalResult = normalizeResult(plan.agentId, result.stdout)
```

`normalizeResult` extracts the final assistant text from supported structured event streams. It returns `undefined` when the harness output contains no recognized final message.

`probeInstalledAgents()` is the local-process convenience probe. `probeInstalledAgentsWith()` is the boundary-preserving form for containers, sandboxes, and remote workers.

Automatic selection fails when multiple installed agents match unless the caller supplies a preference order. Explicit selection fails when the requested harness is unavailable.

## Invocation boundary

Unattended plans assume the caller already provides the security boundary. In particular, the Codex plan disables Codex's inner sandbox and sets a non-interactive approval policy. Do not execute unattended plans directly on an untrusted host workspace.

Plans contain command, arguments, cwd, environment additions, model, timeout, output format, session mode, permission mode, required environment names, and optional non-secret support files. They contain no generated policy files, sandbox profiles, isolation receipts, credential material, or host execution code. The caller validates and materializes support files inside its workspace before execution.

Pi disables discovered skills by default. Set `skills` to absolute `SKILL.md` paths to load only those files with repeated `--skill` flags. Other harnesses reject a non-empty `skills` list because this adapter has no equivalent explicit loading rule for them.

### MCP servers

`mcpServers` is one interface for every harness that supports MCP (Claude, Codex, Pi). Each entry is either stdio or streamable HTTP:

```ts
const wiki: McpServer = {
  name: "ens-wiki",
  transport: "http",
  url: "http://127.0.0.1:8787/mcp",
  bearerTokenEnv: "ENS_WIKI_TOKEN", // optional: Authorization: Bearer $ENS_WIKI_TOKEN
  tools: ["grep_wiki"],             // optional allowlist; omitted means every tool
}
const local: McpServer = {
  name: "fixture",
  transport: "stdio",
  command: "node",
  args: ["server.mjs"],
  env: { MODE: "eval" },            // non-secret literals only
  passEnv: ["FIXTURE_TOKEN"],       // forwarded by name from the agent's environment
}
```

Secrets are never values. Literal `Authorization`/`Cookie` headers, secret-looking literal env names, and literals containing `${` (or starting with `!`, which Pi executes) are rejected. The plan lists the variable names the agent process needs in `requiredEnv`; the caller supplies them.

| Harness | How servers are passed | Tool allowlist |
|---|---|---|
| Claude | inline `--mcp-config <json>` with `--strict-mcp-config`; secrets as `${NAME}` | `--allowedTools mcp__<name>__<tool>` (or `mcp__<name>`), name kept as written |
| Codex | `-c mcp_servers.<name>.*` overrides with `--ignore-user-config`; secrets via `env_vars`, `bearer_token_env_var`, `env_http_headers`; `--disable apps` (only when MCP servers are set) keeps ChatGPT connectors out | `enabled_tools` |
| Pi | `--no-extensions -e builtin:mcp -e <supportDir>/pi-mcp-servers.mjs`; servers in `AGENT_BIND_PI_MCP_SERVERS`; secrets as `${NAME}` | explicit `--tools ...,mcp__<name>__<tool>` |

Pi has no inline MCP flag, so its plan carries one static support file (the same bytes every run) and needs `supportDir`, an absolute path where the caller writes it. Pi's own agent directory, auth, and models are left alone. For host runs, `prepareInvocation` from `effect-agent-bind/support` creates a private temp directory, writes the files, and removes it when the Effect scope closes:

```ts
import { Effect } from "effect"
import { prepareInvocation } from "effect-agent-bind/support"

await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const plan = yield* prepareInvocation(agent, { ...request, mcpServers: [wiki] })
  // run plan.command / plan.args with plan.env plus plan.requiredEnv values
})))
```

Sandboxed callers pass their own `supportDir` to `createInvocationPlan` and write `plan.supportFiles` inside the sandbox. Gemini, Grok and Cursor fail closed when MCP servers are requested.

`AGENT_BIND_REAL_CLI=1 npx vitest run test/mcp-real.test.ts` checks the wiring against the installed `claude`, `codex` and `pi` with a scripted local model endpoint and a fake MCP server, so no provider is called.

The package never reads provider configuration or credential file contents. Probing checks allowlisted binary names and version output only.

## CLI

```sh
effect-agent-bind probe --json
effect-agent-bind resolve --id claude --json
effect-agent-bind plan --id claude --prompt "inspect the captures" \
  --mcp wiki=http://127.0.0.1:8787/mcp --json
effect-agent-bind plan --id pi --prompt "inspect the captures" \
  --mcp wiki=http://127.0.0.1:8787/mcp --support-dir /workspace/.agent-bind --json
```

The CLI prints plans. It does not execute them.

## Verification

```sh
npm run typecheck
npm test
npm run build
```
