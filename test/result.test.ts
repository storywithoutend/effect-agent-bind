import { describe, expect, it } from "vitest";
import { normalizeResult } from "../src/result/index.js";

describe("normalizeResult", () => {
  it("reads the final Claude result event", () => {
    const output = [
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "draft" }] } }),
      JSON.stringify({ type: "result", result: '{"answer":"final"}' }),
    ].join("\n");

    expect(normalizeResult("claude", output)).toEqual({
      text: '{"answer":"final"}',
    });
  });

  it("reads the final Codex agent message", () => {
    const output = [
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "draft" } }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"answer":"final"}' } }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10 } }),
    ].join("\n");

    expect(normalizeResult("codex", output)).toEqual({
      text: '{"answer":"final"}',
    });
  });

  it("reads Pi assistant text blocks", () => {
    const output = [
      JSON.stringify({ type: "session", version: 3 }),
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "final" }],
        },
      }),
    ].join("\n");

    expect(normalizeResult("pi", output)).toEqual({ text: "final" });
  });

  it("reads the final Gemini assistant event", () => {
    const output = [
      JSON.stringify({ role: "assistant", content: [{ type: "text", text: "draft" }] }),
      JSON.stringify({ role: "assistant", content: "final" }),
    ].join("\n");

    expect(normalizeResult("gemini", output)).toEqual({ text: "final" });
  });

  it("returns undefined when the output contains no final agent text", () => {
    expect(normalizeResult("grok", '{"type":"completed"}')).toBeUndefined();
  });
});
