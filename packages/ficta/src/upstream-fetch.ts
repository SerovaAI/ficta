/**
 * The proxy's upstream HTTP client: a dedicated undici dispatcher plus a single retry for failures
 * that happen before any request bytes leave the machine.
 *
 * Node's built-in happy-eyeballs (`autoSelectFamily`) is sequential rather than racing: when an
 * attempt exceeds `autoSelectFamilyAttemptTimeout` (250–500ms by default) the attempt is abandoned
 * and the next address is tried. On a high-latency link with an IPv6 address that has no working
 * route — common with VPNs and Tailscale, which assign ULA addresses and default routes — a slow but
 * healthy IPv4 connect is dropped in favour of an unreachable IPv6 one and the request fails with
 * `AggregateError [ETIMEDOUT]`. Agents connecting directly do not fail this way, so the proxy must
 * not be the more fragile path.
 *
 * HTTP/2 is disabled: undici 8 negotiates h2 by default, and providers occasionally reset an h2
 * stream before sending headers (`NGHTTP2_INTERNAL_ERROR`), which surfaces as a 502 that a direct
 * HTTP/1.1 client would not see.
 *
 * Requests go out through undici's `request`, not `fetch`: the Fetch standard makes `fetch` add
 * `accept`, `accept-language`, `sec-fetch-mode` and its own `accept-encoding` to every request,
 * which the agents themselves do not send and which mark the traffic as Node. `request` sends only
 * the headers it is given. The two things `fetch` did besides are kept as interceptors: redirects
 * are followed inside the proxy (so the agent never resends its unredacted body to a `Location`
 * outside it; credentials are dropped on a cross-origin hop), and compressed responses are decoded
 * so they can be restored.
 */
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { Agent, type Dispatcher, interceptors, request } from "undici";
import { log } from "./logger.js";

/** Per-address connect budget before trying the next address family. Generous because Node cancels rather than races. */
const AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 2_500;
/** Overall connect budget across all addresses (undici's default). */
const CONNECT_TIMEOUT_MS = 10_000;
const CONNECT_RETRY_DELAY_MS = 250;

/** Codes that can only arise while establishing the connection, before the request is written. */
const CONNECT_PHASE_CODES = new Set([
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** fetch's redirect limit. */
const MAX_REDIRECTIONS = 20;

/** Content codings the decompress interceptor decodes; the only ones the proxy asks upstreams for. */
const DECODABLE_CODINGS = new Set(["gzip", "x-gzip", "deflate", "br", "zstd", "identity"]);

/** Statuses whose response must have no body (a web `Response` refuses one). */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

let dispatcher: Dispatcher | undefined;

function upstreamDispatcher(): Dispatcher {
  dispatcher ??= new Agent({
    allowH2: false,
    connect: {
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS,
      timeout: CONNECT_TIMEOUT_MS,
    },
  }).compose(
    interceptors.redirect({ maxRedirections: MAX_REDIRECTIONS }),
    // Error bodies are decoded too: they are logged and relayed to the agent as text.
    interceptors.decompress({ skipErrorResponses: false }),
  );
  return dispatcher;
}

/**
 * The agent's own `accept-encoding`, minus codings the proxy could not decode (and `*`, which would
 * let the upstream pick one), so the response can still be restored. Undefined when nothing is left:
 * the request then goes without the header, as an agent that sends none would.
 */
export function upstreamAcceptEncoding(value: string | null): string | undefined {
  if (!value) return undefined;
  const kept = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => DECODABLE_CODINGS.has(part.split(";")[0]?.trim().toLowerCase() ?? ""));
  return kept.length > 0 ? kept.join(", ") : undefined;
}

export interface UpstreamRequestInit {
  method: string;
  headers: Headers;
  body: string | undefined;
  signal?: AbortSignal;
}

type FetchImpl = (target: string, init: UpstreamRequestInit) => Promise<Response>;

const defaultFetch: FetchImpl = async (target, init) => {
  const res = await request(target, {
    method: init.method as Dispatcher.HttpMethod,
    headers: Object.fromEntries(init.headers),
    body: init.body,
    signal: init.signal,
    dispatcher: upstreamDispatcher(),
  });
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  if (NULL_BODY_STATUSES.has(res.statusCode) || init.method === "HEAD") {
    res.body.resume();
    return new Response(null, { status: res.statusCode, headers });
  }
  return new Response(Readable.toWeb(res.body) as ReadableStream<Uint8Array>, { status: res.statusCode, headers });
};

/**
 * Forward a request upstream. A connect-phase failure is retried once: nothing has reached the
 * provider yet, so this is safe even for non-idempotent requests. Any other failure is thrown as-is.
 */
export async function fetchUpstream(
  target: string,
  init: UpstreamRequestInit,
  options: { fetchImpl?: FetchImpl; retryDelayMs?: number; reqId?: number } = {},
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  try {
    return await fetchImpl(target, init);
  } catch (err) {
    if (init.signal?.aborted || !isConnectPhaseFailure(err)) throw err;
    log.warn({ reqId: options.reqId }, "↻ upstream connect failed before sending; retrying once");
    await delay(options.retryDelayMs ?? CONNECT_RETRY_DELAY_MS, undefined, { signal: init.signal });
    return await fetchImpl(target, init);
  }
}

/**
 * True when the fetch error proves the request was never sent: a connect-syscall error, a DNS
 * lookup retry, a connect timeout, or an AggregateError of connection attempts that all failed.
 * Errors after the connection was established (e.g. `ECONNRESET` on read) are not retried.
 */
export function isConnectPhaseFailure(error: unknown): boolean {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  return isConnectError(cause);
}

function isConnectError(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (value instanceof AggregateError) {
    return value.errors.length > 0 && value.errors.every(isConnectError);
  }
  const { code, syscall } = value as { code?: unknown; syscall?: unknown };
  if (syscall === "connect") return true;
  return typeof code === "string" && CONNECT_PHASE_CODES.has(code);
}
