/**
 * Provider wire-format identity, derived from the request path. Kept side-effect-free so the
 * restore hot path (engine/vault/wire-restore) can depend on it without dragging in log.ts's
 * import-time setup.
 */

export type Wire = "anthropic" | "openai-chat" | "openai-responses" | "gemini" | "unknown";

/**
 * Gemini `generateContent` / `streamGenerateContent`: the public API's
 * `/v1beta/models/<model>:streamGenerateContent` and the Code Assist backend Antigravity (`agy`) uses
 * on a Google subscription, `/v1internal:streamGenerateContent`, which wraps the same request and
 * response in an envelope (`{ project, model, request: {…} }` / `{ response: {…} }`).
 */
const GEMINI_GENERATE = /:(?:stream)?generateContent$/i;

export function wireOf(path: string): Wire {
  if (GEMINI_GENERATE.test(path)) return "gemini";
  if (path.includes("/chat/completions")) return "openai-chat";
  if (path.includes("/responses")) return "openai-responses";
  if (path.includes("/messages")) return "anthropic";
  return "unknown";
}
