import { mkdtempSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { piiPlugin } from "../src/plugins/index.js";

// End-to-end through the real proxy handler, the way agy (Antigravity CLI) talks to it: Code Assist
// RPCs under CLOUD_CODE_URL with the launch token in the base path. The upstream is a loopback stand-in
// for daily-cloudcode-pa. Asserts what agy's provider would see: its own headers and envelope, the
// conversation redacted, the preservation part appended, and nothing else changed.

const EMAIL = "jane.doe@example.com";
const SURROGATE_G = /FICTA_[0-9a-f]{32}/g;
const TOKEN = "launch-token-abc";
const AGY_UA = "antigravity/cli/1.6.1 (aidev_client; os_type=darwin; arch=arm64; auth_method=consumer)";

interface Seen {
  method?: string;
  url?: string;
  headers: IncomingHttpHeaders;
  body: string;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function withProxy(
  reply: (seen: Seen) => { contentType: string; body: string },
  run: (base: string, seen: Seen[]) => Promise<void>,
): Promise<void> {
  const seen: Seen[] = [];
  const upstream = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const record = { method: req.method, url: req.url, headers: req.headers, body };
      seen.push(record);
      const out = reply(record);
      res.writeHead(200, { "content-type": out.contentType });
      res.end(out.body);
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("FICTA_CLOUDCODE_UPSTREAM", `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);
  vi.stubEnv("FICTA_UPSTREAM", "");
  vi.stubEnv("FICTA_PII_ENABLED", "1");
  vi.stubEnv("FICTA_PII_RECOGNIZERS", "regex");
  vi.stubEnv("FICTA_LOG_LEVEL", "silent");
  vi.stubEnv("FICTA_LOG_DIR", mkdtempSync(join(tmpdir(), "ficta-agy-")));
  vi.resetModules();
  const { startProxy } = await import("../src/server.js");
  const proxy = await startProxy({ port: 0, plugins: [piiPlugin], launchToken: TOKEN });
  try {
    await run(`http://127.0.0.1:${proxy.port}/__ficta_l/${TOKEN}`, seen);
  } finally {
    proxy.close();
    upstream.closeAllConnections();
    upstream.close();
  }
}

/** agy's request: Go-encoded (compact, HTML-safe escapes), envelope around a Gemini request. */
function agyBody(text: string): string {
  return JSON.stringify({
    project: "rugged-ember-x1",
    requestId: "agent/1766134921/1a2b",
    request: {
      contents: [{ role: "user", parts: [{ text }] }],
      systemInstruction: { role: "user", parts: [{ text: "You are Antigravity. <rules> & more" }] },
      tools: [{ functionDeclarations: [{ name: "run_command", description: "Run", parameters: { type: "OBJECT" } }] }],
      labels: { cascade_id: "c1", trajectory_id: "t1" },
      generationConfig: { maxOutputTokens: 65535, thinkingConfig: { includeThoughts: true, thinkingLevel: "high" } },
      sessionId: "-3141592653589793",
    },
    model: "gemini-4-neon-high",
    userAgent: "antigravity",
    requestType: "agent",
  })
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

const agyHeaders = {
  authorization: "Bearer ya29.google-oauth-token",
  "content-type": "application/json",
  "user-agent": AGY_UA,
};

describe("agy through the proxy", () => {
  it("forwards Code Assist housekeeping untouched", async () => {
    const body = '{"metadata":{"ideType":"ANTIGRAVITY","pluginType":"GEMINI"}}';
    await withProxy(
      () => ({ contentType: "application/json; charset=UTF-8", body: '{"currentTier":{"id":"standard-tier"}}' }),
      async (base, seen) => {
        const res = await fetch(`${base}/v1internal:loadCodeAssist`, { method: "POST", headers: agyHeaders, body });
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('{"currentTier":{"id":"standard-tier"}}');
        expect(seen[0]?.url).toBe("/v1internal:loadCodeAssist");
        expect(seen[0]?.body).toBe(body);
      },
    );
  });

  it("redacts the conversation, keeps agy's envelope and headers, and restores the streamed reply", async () => {
    await withProxy(
      (seen) => {
        // The fake model answers with the surrogate it was sent, split across two events.
        const token = seen.body.match(SURROGATE_G)?.[0] ?? "";
        const event = (text: string, extra = {}) =>
          `data: ${JSON.stringify({ response: { candidates: [{ content: { role: "model", parts: [{ text }] }, ...extra }] }, traceId: "tr" })}\r\n\r\n`;
        return {
          contentType: "text/event-stream",
          body: event(`Mailing ${token.slice(0, 12)}`) + event(`${token.slice(12)} now.`, { finishReason: "STOP" }),
        };
      },
      async (base, seen) => {
        const body = agyBody(`Email ${EMAIL} the report`);
        const res = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
          method: "POST",
          headers: agyHeaders,
          body,
        });
        const text = await res.text();
        const sent = seen[0];
        expect(sent?.url).toBe("/v1internal:streamGenerateContent?alt=sse");

        // Provider-facing body: the email is gone; the only other change is one appended system part.
        expect(sent?.body).not.toContain(EMAIL);
        const token = sent?.body.match(SURROGATE_G)?.[0] ?? "";
        expect(token).not.toBe("");
        const appended = sent?.body.match(/,\{"text":"The messages below[^}]*\}(?=\]\},"tools")/)?.[0] ?? "";
        expect(appended).not.toBe("");
        expect(sent?.body.replace(appended, "").replace(token, EMAIL)).toBe(body);

        // Headers: agy's own auth and user agent, nothing of ficta's.
        expect(sent?.headers.authorization).toBe(agyHeaders.authorization);
        expect(sent?.headers["user-agent"]).toBe(AGY_UA);
        expect(Object.keys(sent?.headers ?? {}).filter((name) => name.startsWith("x-ficta"))).toEqual([]);

        // Client-facing stream: the real value, in agy's envelope.
        const restored = text
          .split(/\r?\n\r?\n/)
          .filter((record) => record.startsWith("data: "))
          .map((record) => JSON.parse(record.slice(6)).response.candidates[0].content.parts[0].text)
          .join("");
        expect(restored).toBe(`Mailing ${EMAIL} now.`);
      },
    );
  });
});
