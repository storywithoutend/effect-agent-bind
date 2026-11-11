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

Plans contain command, arguments, cwd, environment additions, model, timeout, output format, session mode, permission mode, and optional non-secret support files. They contain no generated policy files, sandbox profiles, isolation receipts, credential material, or host execution code. The caller validates and materializes support files inside its workspace before execution.

`mcpServers` accepts allowlisted HTTP or HTTPS endpoints. Its optional `tools` list names the exact MCP tools Claude may call without a permission prompt. Claude plans also enable MCP resource reads. Claude and Codex receive native MCP configuration in their arguments. Pi receives an isolated `mcp.json` support file and `PI_CODING_AGENT_DIR` environment override. Other harnesses fail closed because the package cannot configure MCP without inheriting user configuration.

The package never reads provider configuration or credential file contents. Probing checks allowlisted binary names and version output only.

## CLI

```sh
effect-agent-bind probe --json
effect-agent-bind resolve --id claude --json
effect-agent-bind plan --id claude --prompt "inspect the captures" \
  --mcp wiki=http://127.0.0.1:8787/mcp --json
```

The CLI prints plans. It does not execute them.

## Verification

```sh
npm run typecheck
npm test
npm run build
```
