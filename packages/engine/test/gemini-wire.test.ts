// Gemini wire: Antigravity's Code Assist envelope (/v1internal:streamGenerateContent) and the public
// generateContent API. Request redaction must leave the envelope and provider blobs alone, the
// preservation instruction must be spliced in without re-encoding the client's bytes, and streamed
// responses must reassemble surrogates split across events while tool calls keep the tools policy.
import { describe, expect, it } from "vitest";
import { ProtectionEngine } from "../src/engine.js";
import type { DetectorPlugin, RestoreIntoToolsPolicy } from "../src/index.js";
import {
  buildPreservationInstruction,
  modelVisibleText,
  withPreservationInstruction,
} from "../src/preserve-literals.js";
import { wireOf } from "../src/wire.js";

const KEY = `${"k".repeat(16)}abcdefghijklmnopqrstuvwxyz0123456789`;
const SECRET = "regsecret-Hq4vT9mZ2c";
const EMAIL = "jane.doe@example.com";
const SURROGATE = /FICTA_[0-9a-f]{32}/g;
const CC_PATH = "/v1internal:streamGenerateContent";

/** Flags EMAIL wherever it appears, as an over-eager detector would. */
const emailDetector: DetectorPlugin = {
  kind: "detector",
  name: "fixture-email",
  detectText: (text) =>
    text.includes(EMAIL)
      ? [{ name: "email", value: EMAIL, source: "fixture", kind: "pii" as const, confidence: "high" as const }]
      : [],
};

function engine(intoTools: RestoreIntoToolsPolicy = "detected") {
  return new ProtectionEngine({
    config: { surrogate: { key: KEY }, detectors: { secretShapes: false, pii: false }, restore: { intoTools } },
    plugins: [emailDetector],
    values: [{ name: "API_TOKEN", value: SECRET, source: ".env", kind: "secret", confidence: "exact" }],
  });
}

/** A Code Assist request the way agy sends it (Go encoding: compact, HTML-safe escapes). */
function codeAssistBody(userText: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    project: `proj-${EMAIL}`,
    requestId: `agent/${EMAIL}/1`,
    request: {
      contents: [
        { role: "user", parts: [{ text: userText }] },
        { role: "model", parts: [{ text: "ok", thoughtSignature: `sig-${EMAIL}` }] },
      ],
      systemInstruction: { role: "user", parts: [{ text: "You are Antigravity. a \u003c b" }] },
      labels: { cascade_id: EMAIL },
      sessionId: EMAIL,
      ...extra,
    },
    model: "gemini-4-neon-high",
    userAgent: "antigravity",
    requestType: "agent",
  }).replace(/</g, "\\u003c");
}

describe("wireOf", () => {
  it("recognises Code Assist and public Gemini generate paths", () => {
    expect(wireOf("/v1internal:streamGenerateContent")).toBe("gemini");
    expect(wireOf("/v1internal:generateContent")).toBe("gemini");
    expect(wireOf("/v1beta/models/gemini-4-carbon:streamGenerateContent")).toBe("gemini");
    expect(wireOf("/v1internal:loadCodeAssist")).toBe("unknown");
    expect(wireOf("/v1internal:countTokens")).toBe("unknown");
  });
});

describe("Gemini request redaction", () => {
  it("redacts conversation text but not envelope ids, labels, session or thought signatures", async () => {
    const scope = engine().beginRequest();
    const body = codeAssistBody(`mail ${EMAIL} token ${SECRET}`);
    const { body: out } = await scope.redactBodyDetailed(body, { path: CC_PATH });
    const parsed = JSON.parse(out);
    expect(parsed.request.contents[0].parts[0].text).not.toContain(EMAIL);
    expect(parsed.request.contents[0].parts[0].text).not.toContain(SECRET);
    // The opaque fields are neither scanned nor rewritten, even for a value found in the conversation.
    expect(parsed.request.contents[1].parts[0].thoughtSignature).toBe(`sig-${EMAIL}`);
    expect(parsed.request.sessionId).toBe(EMAIL);
    expect(parsed.request.labels.cascade_id).toBe(EMAIL);
    expect(parsed.project).toBe(`proj-${EMAIL}`);
    expect(parsed.requestId).toBe(`agent/${EMAIL}/1`);
    // Everything else, Go's escaping included, is byte-for-byte what the client sent.
    expect(out).toContain('"You are Antigravity. a \\u003c b"');
  });

  it("leaves the envelope alone when nothing in the conversation is detected", async () => {
    const scope = engine().beginRequest();
    const body = codeAssistBody("hello");
    const { body: out, count } = await scope.redactBodyDetailed(body, { path: CC_PATH });
    expect(count).toBe(0);
    expect(out).toBe(body);
  });

  it("reports a registered secret inside an opaque field as a leak, so fail-closed blocks it", async () => {
    const scope = engine().beginRequest();
    const body = codeAssistBody("hello").replace('"sessionId":"jane', `"sessionId":"${SECRET}-jane`);
    const { leaks } = await scope.redactBodyDetailed(body, { path: CC_PATH });
    expect(leaks).toBeGreaterThan(0);
  });

  it("treats a thoughtSignature key anywhere but a content part as content", async () => {
    const scope = engine().beginRequest();
    const body = codeAssistBody("hello").replace(
      '"contents":[',
      `"contents":[{"role":"user","parts":[{"functionResponse":{"name":"t","response":{"thoughtSignature":"${EMAIL}"}}}]},`,
    );
    const { body: out } = await scope.redactBodyDetailed(body, { path: CC_PATH });
    expect(JSON.parse(out).request.contents[0].parts[0].functionResponse.response.thoughtSignature).not.toContain(
      EMAIL,
    );
  });

  it("lets a registered plain value through agy's ids, which are never rewritten", async () => {
    const eng = new ProtectionEngine({
      config: { surrogate: { key: KEY }, detectors: { secretShapes: false, pii: false } },
      plugins: [],
      values: [
        { name: "GOOGLE_CLOUD_PROJECT", value: "private-project", source: ".env", kind: "secret", confidence: "exact" },
      ],
    });
    for (const project of ["private-project", "projects/private-project"]) {
      const body = JSON.stringify({ project, request: { contents: [], sessionId: "1" } });
      const { leaks, body: out } = await eng.beginRequest().redactBodyDetailed(body, { path: CC_PATH });
      expect(leaks).toBe(0);
      expect(out).toBe(body);
    }
  });

  it("blocks a registered plain value in agy's other ids, inside a path or not", async () => {
    const eng = new ProtectionEngine({
      config: { surrogate: { key: KEY }, detectors: { secretShapes: false, pii: false } },
      plugins: [],
      values: [{ name: "INTERNAL_HOST", value: "build-box-7", source: ".env", kind: "secret", confidence: "exact" }],
    });
    for (const request of [{ sessionId: "build-box-7" }, { labels: { workspace: "/srv/build-box-7" } }]) {
      const body = JSON.stringify({ project: "p", request: { contents: [], ...request } });
      const { leaks } = await eng.beginRequest().redactBodyDetailed(body, { path: CC_PATH });
      expect(leaks).toBe(1);
    }
  });

  it("blocks a case variant of a known entity inside a path in agy's ids", async () => {
    let calls = 0;
    const once: DetectorPlugin = {
      kind: "detector",
      name: "fixture-once",
      detectText: () =>
        ++calls === 1
          ? [{ name: "org", value: "Copperkite", source: "fixture", kind: "pii" as const, confidence: "high" as const }]
          : [],
    };
    const eng = new ProtectionEngine({ allowEphemeralKey: true, plugins: [once] });
    const key = "org:gemini-entity";
    await eng.beginRequest(key).redactBodyDetailed(codeAssistBody("We work at Copperkite"), { path: CC_PATH });
    const body = JSON.stringify({ project: "p", request: { contents: [], sessionId: "/srv/COPPERKITE/run" } });
    const { leaks } = await eng.beginRequest(key).redactBodyDetailed(body, { path: CC_PATH });
    expect(leaks).toBe(1);
  });

  it("still blocks a credential-shaped registered value in agy's ids, inside a path or not", async () => {
    const token = "sk-live-Hq4vT9mZ2cXy81aB";
    const eng = new ProtectionEngine({
      config: { surrogate: { key: KEY }, detectors: { secretShapes: false, pii: false } },
      plugins: [],
      values: [{ name: "KEY", value: token, source: ".env", kind: "secret", confidence: "exact" }],
    });
    for (const [field, value] of [
      ["project", `projects/${token}`],
      ["requestId", token],
    ] as const) {
      const body = JSON.stringify({ [field]: value, request: { contents: [], sessionId: "1" } });
      const { leaks } = await eng.beginRequest().redactBodyDetailed(body, { path: CC_PATH });
      expect(leaks).toBe(1);
    }
  });

  it("keeps Go's escapes in a string it rewrites", async () => {
    const scope = engine().beginRequest();
    // Go escapes <, > and & everywhere; the rewritten string must too, so only the secret changes.
    const body = codeAssistBody(`<config> & ${SECRET}`).replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
    const { body: out } = await scope.redactBodyDetailed(body, { path: CC_PATH });
    expect(out).not.toContain(SECRET);
    const token = out.match(SURROGATE)?.[0] ?? "";
    expect(out).toBe(body.replace(SECRET, token));
  });

  it("only exempts envelope fields on the Gemini wire", async () => {
    const scope = engine().beginRequest();
    const body = JSON.stringify({ project: EMAIL, messages: [{ role: "user", content: "hi" }] });
    const { body: out } = await scope.redactBodyDetailed(body, { path: "/v1/messages" });
    expect(out).not.toContain(EMAIL);
  });
});

describe("Gemini preservation instruction", () => {
  const SURR = [`FICTA_${"ab".repeat(16)}`];

  it("appends a part to the Code Assist systemInstruction and leaves every other byte alone", () => {
    const body = codeAssistBody(`see ${SURR[0]}`);
    const out = withPreservationInstruction(body, "gemini", SURR);
    const parts = JSON.parse(out).request.systemInstruction.parts;
    expect(parts).toHaveLength(2);
    expect(parts[0].text).toBe("You are Antigravity. a < b");
    expect(parts[1].text).toBe(buildPreservationInstruction(SURR));
    const inserted = out.slice(out.indexOf(',{"text":"The messages below'));
    expect(out.replace(inserted.slice(0, inserted.indexOf("}]") + 1), "")).toBe(body);
  });

  it("encodes the inserted text the way Go does", () => {
    const out = withPreservationInstruction(codeAssistBody("x"), "gemini", ["FICTA_<&>"]);
    expect(out).toContain("FICTA_\\u003c\\u0026\\u003e");
    expect(out).not.toMatch(/FICTA_[<&>]/);
  });

  it("handles the public API shape, an empty parts array, and brackets inside strings", () => {
    const pub = JSON.stringify({
      contents: [{ role: "user", parts: [{ text: "a ] } [ {" }] }],
      systemInstruction: { parts: [] },
    });
    const parts = JSON.parse(withPreservationInstruction(pub, "gemini", SURR)).systemInstruction.parts;
    expect(parts).toEqual([{ text: buildPreservationInstruction(SURR) }]);
  });

  it("returns a body without systemInstruction parts unchanged", () => {
    const body = JSON.stringify({ request: { contents: [{ role: "user", parts: [{ text: "x" }] }] } });
    expect(withPreservationInstruction(body, "gemini", SURR)).toBe(body);
  });

  it("does not list surrogates that appear only in envelope fields", () => {
    const visible = modelVisibleText(
      JSON.stringify({
        project: "p1",
        requestId: "r1",
        request: { sessionId: "s1", labels: { a: "l1" }, contents: [] },
      }),
    );
    for (const id of ["p1", "r1", "s1", "l1"]) expect(visible).not.toContain(id);
    expect(visible).toContain("contents");
  });
});

async function tokens() {
  const eng = engine();
  const scope = eng.beginRequest();
  const { body } = await scope.redactBodyDetailed(codeAssistBody(`token ${SECRET} mail ${EMAIL}`), {
    path: CC_PATH,
  });
  const text = JSON.parse(body).request.contents[0].parts[0].text as string;
  const [secret, email] = text.match(SURROGATE) ?? [];
  expect(secret).toBeDefined();
  expect(email).toBeDefined();
  return { scope, secret: secret ?? "", email: email ?? "" };
}

const envelope = (parts: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
  response: { candidates: [{ content: { role: "model", parts }, ...extra }], modelVersion: "gemini-4" },
  traceId: "t1",
});

async function restoreSse(
  scope: Awaited<ReturnType<typeof tokens>>["scope"],
  events: readonly unknown[],
  step = 1_000_000,
): Promise<string> {
  const sse = events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join("");
  const enc = new TextEncoder();
  const src = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < sse.length; i += step) c.enqueue(enc.encode(sse.slice(i, i + step)));
      c.close();
    },
  });
  return new Response(src.pipeThrough(scope.restoreEventStream("gemini"))).text();
}

function events(out: string): Record<string, unknown>[] {
  return out
    .split(/\r?\n\r?\n/)
    .map((record) => record.split(/\r?\n/).find((line) => line.startsWith("data: ")))
    .filter((line): line is string => line !== undefined)
    .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
}

function streamedText(out: string, thought = false): string {
  let text = "";
  for (const event of events(out)) {
    const response = event.response as { candidates?: { content?: { parts?: Record<string, unknown>[] } }[] };
    for (const part of response?.candidates?.[0]?.content?.parts ?? []) {
      if (typeof part.text === "string" && (part.thought === true) === thought) text += part.text;
    }
  }
  return text;
}

describe("Gemini response restore", () => {
  it("restores a surrogate split across stream events, keeping the client's envelope", async () => {
    const { scope, email } = await tokens();
    const cut = 14;
    const out = await restoreSse(scope, [
      envelope([{ text: `write to ${email.slice(0, cut)}` }]),
      envelope([{ text: `${email.slice(cut)} today` }], { finishReason: "STOP" }),
    ]);
    expect(streamedText(out)).toBe(`write to ${EMAIL} today`);
    for (const event of events(out)) expect(event).toHaveProperty("response");
    expect(out).not.toMatch(SURROGATE);
  });

  it("restores at any chunking, and keeps thought text apart from answer text", async () => {
    const { scope, email } = await tokens();
    for (const step of [1, 7, 64]) {
      const out = await restoreSse(
        scope,
        [
          envelope([{ text: `thinking about ${email}`, thought: true }]),
          envelope([{ text: `mail ${email.slice(0, 10)}` }]),
          envelope([{ text: email.slice(10) }], { finishReason: "STOP" }),
        ],
        step,
      );
      expect(streamedText(out, true)).toBe(`thinking about ${EMAIL}`);
      expect(streamedText(out)).toBe(`mail ${EMAIL}`);
    }
  });

  it("emits a finishing event's text whole, with nothing after it", async () => {
    const { scope } = await tokens();
    const out = await restoreSse(scope, [
      envelope([{ text: "grade " }]),
      envelope([{ text: "F" }], { finishReason: "STOP" }),
    ]);
    const all = events(out);
    expect(streamedText(out)).toBe("grade F");
    expect((all.at(-1)?.response as any)?.candidates?.[0]?.finishReason).toBe("STOP");
  });

  it("joins a held tail to the finishing event's text", async () => {
    const { scope, email } = await tokens();
    const out = await restoreSse(scope, [
      envelope([{ text: `to ${email.slice(0, 9)}` }]),
      envelope([{ text: `${email.slice(9)}.` }], { finishReason: "STOP" }),
    ]);
    expect(streamedText(out)).toBe(`to ${EMAIL}.`);
    expect(events(out)).toHaveLength(2);
  });

  it("joins a surrogate split across two text parts of the finishing event", async () => {
    const { scope, email } = await tokens();
    const out = await restoreSse(scope, [
      envelope([{ text: `to ${email.slice(0, 9)}` }, { text: `${email.slice(9)}.` }], { finishReason: "STOP" }),
    ]);
    expect(streamedText(out)).toBe(`to ${EMAIL}.`);
  });

  it("flushes a held tail at the end of the stream", async () => {
    const { scope } = await tokens();
    const out = await restoreSse(scope, [envelope([{ text: "ends with F" }])]);
    expect(streamedText(out)).toBe("ends with F");
  });

  it("applies restore_into_tools to function call arguments", async () => {
    const { scope, secret, email } = await tokens();
    const out = await restoreSse(scope, [
      envelope([{ text: "running" }]),
      envelope([{ functionCall: { name: "run_command", args: { cmd: `echo ${secret} ${email}` } } }]),
    ]);
    const call = events(out)
      .map((e) => (e.response as any)?.candidates?.[0]?.content?.parts?.[0]?.functionCall)
      .find(Boolean);
    // Detected values are restored into tools by default; registered secrets are withheld.
    expect(call.args.cmd).toBe(`echo ${secret} ${EMAIL}`);
    expect(streamedText(out)).toBe("running");
  });

  it("applies restore_into_tools to a buffered response and a JSON-array stream", async () => {
    const { scope, secret } = await tokens();
    const payload = envelope([{ functionCall: { name: "run_command", args: { cmd: `echo ${secret}` } } }]);
    for (const body of [payload, [payload]]) {
      const out = scope.restoreJson(JSON.stringify(body), "gemini");
      expect(out).toContain(secret);
      expect(out).not.toContain(SECRET);
    }
  });
});
