import { describe, expect, it } from "vitest";
import { loadConfig, resolveTarget, upstreamPolicyIssue } from "../src/config.js";

const cfg = loadConfig();
const H = (o: Record<string, string>) => new Headers(o);

describe("resolveTarget", () => {
  it("Antigravity Code Assist (/v1internal:*) → daily-cloudcode-pa, path and query untouched", () => {
    const r = resolveTarget(cfg, "/v1internal:streamGenerateContent", "?alt=sse", H({ authorization: "Bearer g" }));
    expect(r.url).toBe("https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse");
    expect(r.note).toBe("cloudcode");
  });

  it("refuses to send a Code Assist call (Google token) to another provider's host", () => {
    for (const host of ["https://api.openai.com", "https://api.anthropic.com", "https://chatgpt.com"]) {
      expect(upstreamPolicyIssue(cfg, `${host}/v1internal:loadCodeAssist`)).toMatch(/another provider/);
    }
    expect(upstreamPolicyIssue(cfg, "http://evil.example/v1internal:x")).toMatch(/https/);
    expect(upstreamPolicyIssue(cfg, "https://daily-cloudcode-pa.googleapis.com/v1internal:x")).toBeUndefined();
    expect(upstreamPolicyIssue(cfg, "http://127.0.0.1:9/v1internal:x")).toBeUndefined();
    // A forced upstream with a base path hides /v1internal in the target; the request path decides.
    expect(
      upstreamPolicyIssue(cfg, "https://api.openai.com/proxy/v1internal:loadCodeAssist", { codeAssist: true }),
    ).toMatch(/another provider/);
    // Nor another provider's traffic (and credentials) to the Code Assist host.
    expect(upstreamPolicyIssue(cfg, "https://daily-cloudcode-pa.googleapis.com/v1/messages")).toMatch(
      /Code Assist host/,
    );
    // Other providers' own paths are unaffected.
    expect(upstreamPolicyIssue(cfg, "https://api.openai.com/v1/responses")).toBeUndefined();
  });

  it("never sends a Code Assist RPC to another provider, whatever it is named", () => {
    for (const path of ["/v1internal:fetchAvailableModels", "/v1internal:countTokens", "/v1internal/models"]) {
      expect(resolveTarget(cfg, path, "", H({ "anthropic-version": "x" })).url).toContain(
        "https://daily-cloudcode-pa.googleapis.com/",
      );
    }
  });

  it("Claude → Anthropic", () => {
    expect(resolveTarget(cfg, "/v1/messages", "", H({})).url).toContain("api.anthropic.com/v1/messages");
  });

  it("OpenAI chat → OpenAI", () => {
    expect(resolveTarget(cfg, "/v1/chat/completions", "", H({})).url).toContain("api.openai.com");
  });

  it("API-key Codex (/v1/responses, no account header) → OpenAI", () => {
    expect(resolveTarget(cfg, "/v1/responses", "", H({})).url).toBe("https://api.openai.com/v1/responses");
  });

  it("OAuth Codex (/v1/responses + account header) → ChatGPT backend, rewritten", () => {
    const r = resolveTarget(cfg, "/v1/responses", "", H({ "chatgpt-account-id": "acct" }));
    expect(r.url).toBe("https://chatgpt.com/backend-api/codex/responses");
  });

  it("OAuth model registry (/v1/models) → ChatGPT backend", () => {
    const r = resolveTarget(cfg, "/v1/models", "", H({ "chatgpt-account-id": "acct" }));
    expect(r.url).toContain("/backend-api/codex/models");
  });

  it("Anthropic model registry (/v1/models + anthropic-version) → Anthropic", () => {
    const r = resolveTarget(cfg, "/v1/models", "?limit=100", H({ "anthropic-version": "2023-06-01" }));
    expect(r.url).toBe("https://api.anthropic.com/v1/models?limit=100");
    const one = resolveTarget(cfg, "/v1/models/claude-fable-5-2", "", H({ "x-api-key": "k" }));
    expect(one.url).toBe("https://api.anthropic.com/v1/models/claude-fable-5-2");
  });

  it("API-key OpenAI model registry (/v1/models, no Anthropic headers) → OpenAI", () => {
    const r = resolveTarget(cfg, "/v1/models", "", H({ authorization: "Bearer sk-x" }));
    expect(r.url).toBe("https://api.openai.com/v1/models");
  });

  it("ChatGPT housekeeping (/backend-api/*) → ChatGPT passthrough", () => {
    expect(resolveTarget(cfg, "/backend-api/ps/mcp", "", H({})).url).toBe("https://chatgpt.com/backend-api/ps/mcp");
  });
});
