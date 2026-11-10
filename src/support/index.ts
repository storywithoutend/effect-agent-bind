import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import { Data, Effect, type Scope } from "effect";

import type {
  InvocationPlan,
  InvocationRequest,
  ResolvedAgent,
} from "../catalog/index.js";
import {
  createInvocationPlan,
  InvocationPlanError,
} from "../invocation/index.js";

/**
 * The one place agent-bind touches the filesystem: a private, scoped support
 * directory for harnesses that cannot take configuration inline (today only Pi
 * with MCP servers). The planner itself stays pure.
 */

export class SupportDirError extends Data.TaggedError("SupportDirError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type PrepareOptions = {
  /** Parent for the temporary directory. Default: the OS temp directory. */
  readonly parentDir?: string;
};

const plan = (agent: ResolvedAgent, request: InvocationRequest) =>
  Effect.try({
    try: () => createInvocationPlan(agent, request),
    catch: (cause) => cause instanceof InvocationPlanError
      ? cause
      : new SupportDirError({ message: String(cause), cause }),
  });

/** True when the plan for this request carries support files. */
export const needsSupportDir = (agent: ResolvedAgent, request: InvocationRequest): boolean =>
  agent.id === "pi" && (request.mcpServers?.length ?? 0) > 0;

/** Rejects support paths that would escape the support directory. */
export const supportFilePath = (dir: string, relativePath: string): string => {
  const clean = normalize(relativePath);
  if (isAbsolute(clean) || clean === "." || clean.startsWith("..")) {
    throw new SupportDirError({ message: `unsafe support file path '${relativePath}'` });
  }
  return join(dir, clean);
};

/** Writes a plan's support files into `plan.supportDir` (0600, must not exist). */
export const writeSupportFiles = (prepared: InvocationPlan): Effect.Effect<void, SupportDirError> =>
  Effect.forEach(prepared.supportFiles ?? [], (file) => Effect.tryPromise({
    try: () => writeFile(supportFilePath(prepared.supportDir ?? "", file.relativePath), file.content, { mode: 0o600, flag: "wx" }),
    catch: (cause) => cause instanceof SupportDirError
      ? cause
      : new SupportDirError({ message: `could not write support file ${file.relativePath}`, cause }),
  }), { discard: true });

const supportDir = (parentDir: string): Effect.Effect<string, SupportDirError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const dir = await mkdtemp(join(parentDir, "agent-bind-"));
        await chmod(dir, 0o700);
        return dir;
      },
      catch: (cause) => new SupportDirError({ message: `could not create a support directory in ${parentDir}`, cause }),
    }),
    (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
  );

/**
 * Plans an invocation for a host run. When the harness needs support files, a
 * private temporary directory is created, filled, and removed when the
 * enclosing Scope closes, whether the run succeeds or fails.
 *
 * Sandboxed callers (epochbox) instead pass their own `supportDir` to
 * `createInvocationPlan` and write `plan.supportFiles` inside the sandbox.
 */
export const prepareInvocation = (
  agent: ResolvedAgent,
  request: InvocationRequest,
  options: PrepareOptions = {},
): Effect.Effect<InvocationPlan, InvocationPlanError | SupportDirError, Scope.Scope> =>
  needsSupportDir(agent, request)
    ? Effect.gen(function* () {
      const dir = yield* supportDir(options.parentDir ?? tmpdir());
      const prepared = yield* plan(agent, { ...request, supportDir: dir });
      yield* writeSupportFiles(prepared);
      return prepared;
    })
    : plan(agent, request);
