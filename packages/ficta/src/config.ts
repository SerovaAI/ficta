import { homedir } from "node:os";
import { join } from "node:path";
import { defaultLogDir } from "./defaults.js";
import { envEnabled, envFlag } from "@serovaai/ficta-engine";
import type { LogRetentionPolicy } from "./log-retention.js";
import { type LogLevel, parseLogLevel } from "./log-level.js";
import { loadUserConfig, wasLoadedFromUserConfig } from "./user-config.js";

loadUserConfig();

const DEFAULT_UPSTREAMS = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  // Codex on ChatGPT/OAuth auth talks to the ChatGPT backend, not the API.
  chatgpt: "https://chatgpt.com",
  // Antigravity (agy) on a Google subscription talks to the Code Assist backend. This is the host agy
  // itself uses by default; forwarding anywhere else would make proxied traffic differ from agy's own.
  cloudcode: "https://daily-cloudcode-pa.googleapis.com",
} as const;

const CODE_ASSIST_ORIGIN = new URL(DEFAULT_UPSTREAMS.cloudcode).origin;
const DEFAULT_UPSTREAM_ORIGINS = new Set(Object.values(DEFAULT_UPSTREAMS).map((url) => new URL(url).origin));
const DEFAULT_LOG_MAX_BYTES = 256 * 1024;
const DEFAULT_LOG_RETAIN_DAYS = 14;
const DEFAULT_LOG_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
const DEFAULT_LOG_TRACE_RETAIN_HOURS = 24;

export interface Config {
  host: string;
  port: number;
  upstreams: { anthropic: string; openai: string; chatgpt: string; cloudcode: string };
  forcedUpstream?: string;
  allowCustomUpstream: boolean;
  logDir: string;
  /** Root of the per-role capture tree that retention prunes (the explicit log dir when one is set). */
  logRoot: string;
  logRetention: LogRetentionPolicy;
  logLevel: LogLevel;
  logBodies: boolean;
  traceAudit: boolean;
  /** Dev/debug opt-in (FICTA_DEV_TRACE): agent launches capture a full trace of every request. */
  devTrace: boolean;
  /** Write structured logs to ficta.log only, never stderr (set by the agent wrapper under devTrace). */
  logFileOnly: boolean;
  logMaxBytes: number;
  failClosed: boolean;
  preserveLiterals: boolean;
}

export function loadConfig(): Config {
  const logLevel = parseLogLevel(process.env.FICTA_LOG_LEVEL);
  return {
    // Bind loopback by default. Overriding to a non-loopback host (0.0.0.0, a LAN IP) exposes the
    // proxy — and the provider auth headers it forwards — to the network, so it is opt-in only.
    host: process.env.FICTA_HOST ?? "127.0.0.1",
    port: Number(process.env.FICTA_PORT ?? 8787),
    upstreams: {
      anthropic: process.env.FICTA_ANTHROPIC_UPSTREAM ?? DEFAULT_UPSTREAMS.anthropic,
      openai: process.env.FICTA_OPENAI_UPSTREAM ?? DEFAULT_UPSTREAMS.openai,
      chatgpt: process.env.FICTA_CHATGPT_UPSTREAM ?? DEFAULT_UPSTREAMS.chatgpt,
      cloudcode: process.env.FICTA_CLOUDCODE_UPSTREAM ?? DEFAULT_UPSTREAMS.cloudcode,
    },
    // Override routing entirely (handy for testing with loopback upstreams).
    forcedUpstream: process.env.FICTA_UPSTREAM,
    allowCustomUpstream: envFlag(process.env.FICTA_ALLOW_CUSTOM_UPSTREAM),
    logDir: resolveLogDir(),
    logRoot: resolveLogRoot(),
    // Every launch leaves a capture dir; prune idle ones by age and total size, and raw-value trace
    // files much sooner. 0 disables a limit.
    logRetention: {
      maxAgeMs: positiveOrUndefined(process.env.FICTA_LOG_RETAIN_DAYS, DEFAULT_LOG_RETAIN_DAYS, 86_400_000),
      maxTotalBytes: positiveOrUndefined(process.env.FICTA_LOG_MAX_TOTAL_BYTES, DEFAULT_LOG_MAX_TOTAL_BYTES, 1),
      traceMaxAgeMs: positiveOrUndefined(
        process.env.FICTA_LOG_TRACE_RETAIN_HOURS,
        DEFAULT_LOG_TRACE_RETAIN_HOURS,
        3_600_000,
      ),
    },
    // Single verbosity knob. Standalone default is "info"; the wrapper sets "silent" so proxy
    // output never garbles the agent TUI (cli.ts). "debug" adds unknown-wire (non-model) traffic.
    logLevel,
    // Raw body capture is granted only through the ephemeral runtime admin control. Keep this field
    // false so lower-level logging helpers never capture unless the request handler passes the grant.
    logBodies: false,
    // Audit sidecars remain an operator capability, but are written only while the runtime grant and
    // per-request selector are both active.
    traceAudit: envFlag(process.env.FICTA_TRACE_AUDIT),
    devTrace: envFlag(process.env.FICTA_DEV_TRACE),
    logFileOnly: envFlag(process.env.FICTA_LOG_FILE_ONLY),
    logMaxBytes: boundedInt(process.env.FICTA_LOG_MAX_BYTES, DEFAULT_LOG_MAX_BYTES, 1024, 16 * 1024 * 1024),
    // Privacy boundary: refuse to forward if a registered value survived redaction. Default ON.
    // FICTA_FAIL_CLOSED=0 to fall back to forwarding (lab/debug only).
    failClosed: process.env.FICTA_FAIL_CLOSED !== "0",
    // Inject a system/developer instruction listing the exact surrogate tokens in the outbound request and
    // telling the model to reproduce them verbatim. Improves restore reliability (models otherwise truncate
    // or editorialise long opaque tokens). Default on; FICTA_PRESERVE_LITERALS=0 opts out because this modifies
    // the prompt sent upstream. See preserve-literals.ts.
    preserveLiterals: envEnabled(process.env.FICTA_PRESERVE_LITERALS, true),
  };
}

/**
 * Resolve the full upstream URL (host + possibly-rewritten path) for a request.
 *
 * Codex on ChatGPT/OAuth (detected by the `chatgpt-account-id` header) sends
 * OpenAI-style `/v1/responses` to its custom provider; the real endpoint is the
 * ChatGPT backend, so we rewrite the path — mirroring headroom's approach.
 */
export function resolveTarget(
  cfg: Config,
  pathname: string,
  search: string,
  headers: Headers,
): { url: string; note: string } {
  const t = (base: string, path: string, note: string) => ({ url: base + path + search, note });
  if (cfg.forcedUpstream) return t(cfg.forcedUpstream, pathname, "forced");

  // Antigravity's Code Assist RPCs (`/v1internal:<method>`), model calls and housekeeping alike. Checked
  // first: they carry a Google OAuth token, which must never fall through to another provider.
  if (isCodeAssistPath(pathname)) {
    return t(cfg.upstreams.cloudcode, pathname, "cloudcode");
  }

  const oauth = headers.has("chatgpt-account-id"); // Codex ChatGPT/OAuth

  // Already a ChatGPT-backend path (Codex housekeeping) → passthrough to chatgpt.
  if (pathname.includes("/backend-api")) return t(cfg.upstreams.chatgpt, pathname, "chatgpt");

  // Model inference: Codex's custom provider posts /v1/responses or /v1/codex/responses.
  if (pathname.endsWith("/responses")) {
    return oauth
      ? t(cfg.upstreams.chatgpt, "/backend-api/codex/responses", "chatgpt(responses↦backend)")
      : t(cfg.upstreams.openai, pathname, "openai");
  }
  // Model registry. Anthropic clients (Claude Code builds its /model picker from this) always send
  // `anthropic-version`; everything else is OpenAI-style, where public /v1/models 403s on OAuth →
  // ChatGPT backend.
  if (pathname.endsWith("/models") || pathname.includes("/models/")) {
    if (headers.has("anthropic-version") || headers.has("x-api-key")) {
      return t(cfg.upstreams.anthropic, pathname, "anthropic(models)");
    }
    return oauth
      ? t(cfg.upstreams.chatgpt, "/backend-api/codex/models", "chatgpt(models↦backend)")
      : t(cfg.upstreams.openai, pathname, "openai");
  }
  if (pathname.includes("/completions")) return t(cfg.upstreams.openai, pathname, "openai");
  if (pathname.includes("/messages")) return t(cfg.upstreams.anthropic, pathname, "anthropic");
  return t(cfg.upstreams.anthropic, pathname, "anthropic(default)");
}

/** Antigravity's Code Assist RPCs (`/v1internal:<method>`), which carry a Google OAuth token. */
export function isCodeAssistPath(pathname: string): boolean {
  return pathname.startsWith("/v1internal:") || pathname.startsWith("/v1internal/");
}

/**
 * `codeAssist` is the classification of the client's own request path. Pass it: the target URL alone
 * can hide it (a `FICTA_UPSTREAM` base path such as `https://api.openai.com/proxy` moves `/v1internal`
 * away from the start of the target path).
 */
export function upstreamPolicyIssue(
  cfg: Config,
  target: string,
  opts: { codeAssist?: boolean } = {},
): string | undefined {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return `invalid upstream URL: ${target}`;
  }

  if (opts.codeAssist ?? isCodeAssistPath(url.pathname)) {
    const issue = codeAssistOriginIssue(url);
    if (issue) return issue;
  } else if (url.origin === CODE_ASSIST_ORIGIN && url.pathname.length > 1 && !cfg.allowCustomUpstream) {
    // The reverse: another provider's request (and credentials) never goes to the Code Assist host by
    // default. A bare base URL is configuration, checked above for Code Assist calls.
    return `${url.origin} is the Code Assist host; other provider traffic there needs FICTA_ALLOW_CUSTOM_UPSTREAM=1`;
  }
  if (DEFAULT_UPSTREAM_ORIGINS.has(url.origin) || isLoopbackHost(url.hostname)) return undefined;
  if (!cfg.allowCustomUpstream) {
    return `custom upstream ${url.origin} requires FICTA_ALLOW_CUSTOM_UPSTREAM=1 before provider auth headers are forwarded`;
  }
  if (url.protocol !== "https:") return `non-loopback custom upstream ${url.origin} must use https`;
  return undefined;
}

/**
 * Code Assist calls carry agy's Google OAuth token, so they only ever go to a Google API host or a
 * loopback test server: never to another provider's default origin, whichever override
 * (`FICTA_UPSTREAM`, `FICTA_CLOUDCODE_UPSTREAM`) points there. A non-Google host still needs
 * FICTA_ALLOW_CUSTOM_UPSTREAM like any custom upstream.
 */
function codeAssistOriginIssue(url: URL): string | undefined {
  if (isLoopbackHost(url.hostname)) return undefined;
  if (url.protocol !== "https:") return `Code Assist upstream ${url.origin} must use https`;
  if (DEFAULT_UPSTREAM_ORIGINS.has(url.origin) && !url.hostname.endsWith(".googleapis.com")) {
    return `Code Assist upstream ${url.origin} is another provider's host; refusing to send a Google token there`;
  }
  return undefined;
}

export function configuredUpstreamPolicyIssues(cfg: Config): string[] {
  const bases = [
    cfg.forcedUpstream,
    cfg.upstreams.anthropic,
    cfg.upstreams.openai,
    cfg.upstreams.chatgpt,
    cfg.upstreams.cloudcode,
  ].filter((value): value is string => Boolean(value));
  const issues = bases.map((base) => upstreamPolicyIssue(cfg, base));
  // The Code Assist upstream is checked as Code Assist traffic: it receives agy's Google token.
  issues.push(upstreamPolicyIssue(cfg, cfg.upstreams.cloudcode, { codeAssist: true }));
  return [...new Set(issues.filter((issue): issue is string => Boolean(issue)))];
}

function expandHome(path: string): string {
  return path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/**
 * Compose the per-instance capture-log directory as ROOT + ROLE so concurrent proxies never share
 * one tree. `defaultLogDir()` is the root (~/.ficta/logs). The standalone/gateway server uses the
 * default role "gateway"; each `ficta <agent>` shim sets FICTA_LOG_ROLE to agents/<agent>/<instance>
 * before config loads (cli.ts). An explicit FICTA_LOG_DIR is a full override of the whole path —
 * EXCEPT a "neutral legacy" value: an older `ficta setup` persisted `[logging].log_dir = <root>`
 * into config.toml, which would now pin every role to the flat root. When FICTA_LOG_DIR came from
 * the config file (not the shell) and still equals the default root, ignore it so the split applies.
 * Pure (all inputs passed in) so every branch is unit-testable.
 */
export function composeLogDir(opts: {
  explicit?: string;
  explicitFromConfig: boolean;
  root?: string;
  role?: string;
  /** Return the root the role dir would sit under instead of the role dir. */
  rootOnly?: boolean;
}): string {
  // Treat empty-string env vars as unset (e.g. `FICTA_LOG_ROOT= ficta …`) so we never emit a
  // relative path or a role-less root.
  const explicit = opts.explicit?.trim() || undefined;
  const root = opts.root?.trim() || undefined;
  const role = opts.role?.trim() || undefined;
  const neutralLegacy = Boolean(explicit) && opts.explicitFromConfig && expandHome(explicit ?? "") === defaultLogDir();
  if (explicit && !neutralLegacy) return expandHome(explicit);
  if (opts.rootOnly) return expandHome(root ?? defaultLogDir());
  return join(expandHome(root ?? defaultLogDir()), role ?? "gateway");
}

/** The tree {@link composeLogDir} places role dirs under — the explicit dir itself when one applies. */
export function composeLogRoot(opts: { explicit?: string; explicitFromConfig: boolean; root?: string }): string {
  return composeLogDir({ ...opts, role: undefined, rootOnly: true });
}

function resolveLogRoot(): string {
  return composeLogRoot({
    explicit: process.env.FICTA_LOG_DIR,
    explicitFromConfig: wasLoadedFromUserConfig("FICTA_LOG_DIR"),
    root: process.env.FICTA_LOG_ROOT,
  });
}

function positiveOrUndefined(value: string | undefined, fallback: number, scale: number): number | undefined {
  const n = Number(value?.trim() || fallback);
  if (!Number.isFinite(n) || n < 0) return fallback * scale;
  return n === 0 ? undefined : n * scale;
}

function resolveLogDir(): string {
  return composeLogDir({
    explicit: process.env.FICTA_LOG_DIR,
    explicitFromConfig: wasLoadedFromUserConfig("FICTA_LOG_DIR"),
    root: process.env.FICTA_LOG_ROOT,
    role: process.env.FICTA_LOG_ROLE,
  });
}

function boundedInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "localhost" || normalized === "::1") return true;
  // Only a real IPv4 literal in 127.0.0.0/8 is loopback. A bare prefix check would also accept
  // registrable DNS names like "127.0.0.1.attacker.example" or "127.foo.com", which resolve to
  // arbitrary public IPs and would let provider auth headers be forwarded off-box over plain HTTP.
  // Shorthand forms (127.1, 0x7f000001, 2130706433) need no special-casing here: the only caller
  // passes `new URL(target).hostname`, which has already normalized them to dotted-quad 127.0.0.1.
  const octets = normalized.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!octets) return false;
  const parts = octets.slice(1).map(Number);
  return parts.every((part) => part <= 255) && parts[0] === 127;
}
