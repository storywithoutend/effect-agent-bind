// Test-only pi extension: registers a scripted Anthropic-compatible provider at $FAKE_MODEL_URL.
export default function (pi) {
  pi.registerProvider("fake", {
    name: "Fake",
    baseUrl: process.env.FAKE_MODEL_URL,
    apiKey: "dummy",
    api: "anthropic-messages",
    models: [{ type: "chat", id: "fake-model", name: "Fake", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }],
  });
}
