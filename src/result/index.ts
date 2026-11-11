import type { AgentId, NormalizedResult } from "../catalog/index.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseLines = (output: string): readonly unknown[] =>
  output
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        const parsed: unknown = JSON.parse(line);
        return [parsed];
      } catch {
        return [];
      }
    });

const textBlocks = (value: unknown): readonly string[] => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textBlocks);
  if (!isRecord(value)) return [];
  if (value.type === "text" && typeof value.text === "string") {
    return [value.text];
  }
  return [];
};

const claudeText = (entries: readonly unknown[]): string | undefined => {
  for (const entry of [...entries].reverse()) {
    if (!isRecord(entry)) continue;
    if (entry.type === "result" && typeof entry.result === "string") {
      return entry.result;
    }
    if (entry.type === "assistant" && isRecord(entry.message)) {
      const text = textBlocks(entry.message.content).join("");
      if (text) return text;
    }
  }
  return undefined;
};

const codexText = (entries: readonly unknown[]): string | undefined => {
  for (const entry of [...entries].reverse()) {
    if (!isRecord(entry) || entry.type !== "item.completed" || !isRecord(entry.item)) {
      continue;
    }
    if (entry.item.type === "agent_message" && typeof entry.item.text === "string") {
      return entry.item.text;
    }
  }
  return undefined;
};

const piText = (entries: readonly unknown[]): string | undefined => {
  for (const entry of [...entries].reverse()) {
    if (!isRecord(entry) || entry.type !== "message_end" || !isRecord(entry.message)) {
      continue;
    }
    if (entry.message.role !== "assistant") continue;
    const text = textBlocks(entry.message.content).join("");
    if (text) return text;
  }
  return undefined;
};

const geminiText = (entries: readonly unknown[]): string | undefined => {
  for (const entry of [...entries].reverse()) {
    if (!isRecord(entry) || entry.role !== "assistant") continue;
    const text = textBlocks(entry.content).join("");
    if (text) return text;
  }
  return undefined;
};

export const normalizeResult = (
  agentId: AgentId,
  output: string,
): NormalizedResult | undefined => {
  const entries = parseLines(output);
  const text = agentId === "claude"
    ? claudeText(entries)
    : agentId === "codex"
      ? codexText(entries)
      : agentId === "pi"
        ? piText(entries)
        : agentId === "gemini"
          ? geminiText(entries)
          : undefined;
  return text === undefined ? undefined : { text };
};
