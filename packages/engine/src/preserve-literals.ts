/**
 * Surrogate literal-preservation instruction.
 *
 * Restore only works when the model reproduces a surrogate token exactly; models often truncate long
 * opaque tokens (`FICTA_62a02923…`), editorialise them ("this is a placeholder"), or drop them. This
 * module builds a system/developer instruction — carrying the exact allow-list of surrogates present in
 * the outbound request — and injects it into the request body per provider wire, so the model is told to
 * preserve those literals verbatim. It is a mitigation, not a guarantee (pair it with response
 * validation); it only ever adds surrogate tokens the proxy itself minted, never raw protected values.
 */

import type { Wire } from "./wire.js";

// Cap the explicit allow-list so a pathological request can't bloat the prompt. Beyond this the policy
// still applies (the model is told there are more of the same form); the listed ones are the strong hint.
const MAX_LISTED_SURROGATES = 500;

/** The system-prompt text: the preservation policy plus the exact allow-list of surrogates to preserve. */
export function buildPreservationInstruction(surrogates: readonly string[]): string {
  const listed = surrogates.slice(0, MAX_LISTED_SURROGATES);
  const lines = [
    "The messages below contain protected literal identifiers — real tokens in the source text, not " +
      "placeholders, redaction markers, or comments. For every protected identifier you must:",
    "- reproduce it exactly, character-for-character, wherever it appears in your response;",
    '- never shorten or truncate it, and never replace any part of it with an ellipsis ("...");',
    "- never describe it as a placeholder, redacted, or a token, and never omit it as “redacted”;",
    "- never invent new identifiers of this form.",
    "When you quote, summarise, tabulate, translate, or rewrite any passage containing one, the " +
      "identifier must appear verbatim in your output.",
    `Protected identifiers in this input: ${listed.join(", ")}`,
  ];
  if (surrogates.length > listed.length) {
    lines.push(`(and ${surrogates.length - listed.length} more of the same form; the same rules apply to all.)`);
  }
  return lines.join("\n");
}

/**
 * Inject the preservation instruction into a redacted request body at the wire's system/developer slot
 * (leading for the OpenAI wires, trailing for Anthropic — see the anthropic case for why).
 * Returns the body unchanged when there is nothing to do (no surrogates, unknown wire, non-JSON body, or
 * an unrecognised shape) so it can never corrupt a request it does not understand.
 */
/**
 * Top-level request fields the provider reads but the model never sees: client identifiers and cache
 * or safety keys. A surrogate that appears only here must not be listed in the preservation
 * instruction, or the instruction itself is the one place the model learns that token.
 */
const NON_MODEL_FIELDS = [
  "metadata",
  "user",
  "safety_identifier",
  "prompt_cache_key",
  "service_tier",
  // Gemini Code Assist envelope (Antigravity): routing and client identifiers around `request`.
  "project",
  "requestId",
  "requestType",
  "userAgent",
] as const;

/** Fields inside the Gemini Code Assist `request` the model never sees. */
const GEMINI_ENVELOPE_REQUEST_FIELDS = ["labels", "sessionId"] as const;

/**
 * The part of a JSON request body the model reads: the body without {@link NON_MODEL_FIELDS}. Used
 * to pick the surrogates the preservation instruction lists. A non-JSON body is returned unchanged.
 */
export function modelVisibleText(body: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return body;
  const visible: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
  for (const field of NON_MODEL_FIELDS) delete visible[field];
  const request = visible.request;
  if (request && typeof request === "object" && !Array.isArray(request)) {
    const inner: Record<string, unknown> = { ...(request as Record<string, unknown>) };
    for (const field of GEMINI_ENVELOPE_REQUEST_FIELDS) delete inner[field];
    visible.request = inner;
  }
  return JSON.stringify(visible);
}

export function withPreservationInstruction(body: string, wire: Wire, surrogates: readonly string[]): string {
  if (wire === "unknown" || surrogates.length === 0) return body;
  if (wire === "gemini") return withGeminiPreservationInstruction(body, buildPreservationInstruction(surrogates));

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body; // non-JSON body: nothing safe to modify
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return body;

  const obj = parsed as Record<string, unknown>;
  const instruction = buildPreservationInstruction(surrogates);

  switch (wire) {
    case "openai-responses": {
      // Responses API carries the system prompt in `instructions`; prepend so ours leads.
      const existing = typeof obj.instructions === "string" ? obj.instructions : "";
      obj.instructions = existing ? `${instruction}\n\n${existing}` : instruction;
      break;
    }
    case "openai-chat": {
      // Chat Completions: a leading system message. Only touch a well-formed messages array.
      if (!Array.isArray(obj.messages)) return body;
      obj.messages = [{ role: "system", content: instruction }, ...obj.messages];
      break;
    }
    case "anthropic": {
      // Anthropic `system` is a string or an array of content blocks; APPEND a new text block and
      // never change the caller's own text. Subscription (OAuth) traffic is checked against it:
      // Claude Code sends an `x-anthropic-billing-header: …` block as `system[0]`, and Agent SDK
      // callers send the exact SDK identity prompt as a plain string. api.anthropic.com rejects a
      // displaced or edited prompt with a bare `429 rate_limit_error "Error"` on every retry, so a
      // non-empty string becomes its own first block, unchanged. Appending also keeps the caller's
      // cached system prefix (its `cache_control` breakpoints) byte-identical.
      const existing = obj.system;
      if (typeof existing === "string") {
        obj.system = existing
          ? [
              { type: "text", text: existing },
              { type: "text", text: instruction },
            ]
          : instruction;
      } else if (Array.isArray(existing)) {
        obj.system = [...existing, { type: "text", text: instruction }];
      } else {
        obj.system = instruction;
      }
      break;
    }
  }

  return JSON.stringify(obj);
}

/**
 * Gemini: APPEND a text part to `systemInstruction.parts` (inside `request` for the Code Assist
 * envelope Antigravity sends). Like the Anthropic case, the client's own system text and its order
 * stay untouched. Unlike the other wires the body is not re-serialized: the part is spliced into the
 * raw text, so every other byte the client sent (Go's JSON escaping, field order, number formatting)
 * reaches the provider as the client wrote it. A body with no `systemInstruction.parts` array is
 * returned unchanged.
 */
function withGeminiPreservationInstruction(body: string, instruction: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return body;
  const request = (parsed as Record<string, unknown>).request;
  const enveloped = Boolean(request && typeof request === "object" && !Array.isArray(request));
  const span = rawArraySpan(
    body,
    enveloped ? ["request", "systemInstruction", "parts"] : ["systemInstruction", "parts"],
  );
  if (!span) return body;
  const empty = body.slice(span.open + 1, span.close).trim() === "";
  const part = `${empty ? "" : ","}{"text":${goJsonString(instruction)}}`;
  return body.slice(0, span.close) + part + body.slice(span.close);
}

/** JSON-encode a string the way Go's encoding/json does (HTML-safe escapes, U+2028/2029 escaped). */
function goJsonString(text: string): string {
  return JSON.stringify(text)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Offsets of the `[` and `]` of the array at `path` (object keys only) in raw JSON text, or undefined
 * when there is none. A small structural scan: strings are skipped whole, so brackets inside them
 * never count. Duplicate keys resolve to the first occurrence.
 */
function rawArraySpan(text: string, path: readonly string[]): { open: number; close: number } | undefined {
  interface Frame {
    readonly kind: "{" | "[";
    readonly matches: boolean;
    key?: string;
    expectKey: boolean;
  }
  const stack: Frame[] = [];
  let open = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const top = stack[stack.length - 1];
      if (top?.kind === "{" && top.expectKey) {
        try {
          top.key = JSON.parse(text.slice(i, j + 1)) as string;
        } catch {
          return undefined;
        }
        top.expectKey = false;
      }
      i = j;
      continue;
    }
    if (ch === "{" || ch === "[") {
      const parent = stack[stack.length - 1];
      const depth = stack.length; // path segments matched so far by the parents
      const matches =
        parent === undefined ||
        (parent.matches && parent.kind === "{" && depth - 1 < path.length && parent.key === path[depth - 1]);
      stack.push({ kind: ch, matches, expectKey: ch === "{" });
      if (ch === "[" && matches && depth === path.length && open < 0) open = i;
      continue;
    }
    if (ch === "}" || ch === "]") {
      if (ch === "]" && open >= 0 && stack.length === path.length + 1 && stack[stack.length - 1]?.matches) {
        return { open, close: i };
      }
      stack.pop();
      continue;
    }
    if (ch === ",") {
      const top = stack[stack.length - 1];
      if (top?.kind === "{") top.expectKey = true;
    }
  }
  return undefined;
}
