import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AgentBypassContext,
  type AgentIntegration,
  type AgentIntegrationPlugin,
  type AgentPreflightNotice,
  FICTA_LAUNCH_TOKEN_HEADER,
} from "./agent-types.js";

/** Env var Codex maps to the launch-token header, so the token value stays out of argv. */
const CODEX_LAUNCH_TOKEN_ENV = "FICTA_CODEX_LAUNCH_TOKEN";

/**
 * Split a ficta base URL into its origin and (optional) launch token. The CLI appends the token as
 * `…/__ficta_l/<token>`; agents that carry it in the URL path keep the whole string, while Codex
 * uses the origin plus a header (see its configureLaunch).
 */
function splitLaunchBaseUrl(baseUrl: string): { origin: string; token?: string } {
  const m = baseUrl.match(/^(.*)\/__ficta_l\/([^/]+)\/?$/);
  return m ? { origin: m[1] ?? baseUrl, token: m[2] } : { origin: baseUrl };
}

export const claudeAgent: AgentIntegration = {
  id: "builtin/claude",
  command: "claude",
  label: "Claude Code",
  description: "Uses ANTHROPIC_BASE_URL to route Claude Messages API traffic through ficta",
  shouldBypass: commonNonModelCommand,
  isMachineReadable: claudeMachineReadableCommand,
  preflight: claudeRemoteControlPreflight,
  configureLaunch: ({ baseUrl, args, realExecutable, env }) => ({
    executable: realExecutable,
    args,
    env: {
      ...env,
      ANTHROPIC_BASE_URL: baseUrl,
      // Claude Code treats any base URL whose host is not api.anthropic.com as a third-party gateway
      // and switches to a reduced /model picker that lists models from a stale account cache (e.g.
      // Fable 5.1 when 5.2 is current). ficta forwards to api.anthropic.com, so tell Claude Code to
      // behave as first-party. A user-set value wins, so it can be turned off.
      _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL ?? "1",
      // First-party mode also enables Claude Code's crash reporting, which goes directly to Anthropic
      // and can carry error text ficta never sees. Turning it off costs the user nothing visible.
      // Memory sync is left alone on purpose: ficta stays best effort and does not disable features
      // (see docs/threat-model.md#claude-code-first-party-mode).
      DISABLE_ERROR_REPORTING: env.DISABLE_ERROR_REPORTING ?? "1",
    },
  }),
};

export const codexAgent: AgentIntegration = {
  id: "builtin/codex",
  command: "codex",
  label: "OpenAI Codex CLI",
  description: "Injects a temporary custom provider config for OpenAI/Codex traffic",
  shouldBypass: commonNonModelCommand,
  isMachineReadable: codexMachineReadableCommand,
  configureLaunch: (ctx) => {
    const { baseUrl, realExecutable, env } = ctx;
    // Deliver the per-launch token via an env-mapped header rather than in base_url. Codex passes
    // provider overrides on the command line (-c …), so a token in base_url would sit in argv, which
    // ps exposes (to the same user everywhere, and to other users on default-configured Linux). With
    // env_http_headers only the env var *name* is on argv; the token value lives in the child env.
    const { origin, token } = splitLaunchBaseUrl(baseUrl);
    const overrides = [
      `model_provider="ficta"`,
      `model_providers.ficta.name="ficta"`,
      `model_providers.ficta.base_url="${origin}/v1"`,
      // chatgpt_base_url can't point at ficta (Codex >=0.156 requires an HTTPS workspace backend), so
      // its traffic goes direct. Analytics event bodies there can carry registered values; switch
      // them off. The rest (account/plugin/usage GETs) carries no conversation content.
      "analytics.enabled=false",
    ];
    if (codexUsesChatgptAuth(env)) overrides.push("model_providers.ficta.requires_openai_auth=true");
    let launchEnv = env;
    if (token !== undefined) {
      overrides.push(
        `model_providers.ficta.env_http_headers={ "${FICTA_LAUNCH_TOKEN_HEADER}" = "${CODEX_LAUNCH_TOKEN_ENV}" }`,
      );
      launchEnv = { ...env, [CODEX_LAUNCH_TOKEN_ENV]: token };
    }
    return {
      executable: realExecutable,
      args: codexConfigOverrideArgs(overrides, ctx),
      env: launchEnv,
    };
  },
  configureBypass: (ctx) => {
    const { realExecutable, env } = ctx;
    const cleanup = codexPersistedFictaCleanupOverrides(env);
    return {
      executable: realExecutable,
      args: codexConfigOverrideArgs(cleanup, ctx),
      env,
    };
  },
};

function codexConfigOverrideArgs(overrides: readonly string[], ctx: AgentBypassContext): string[] {
  const { args, realExecutable, env, cwd } = ctx;
  if (overrides.length === 0) return args;

  // Per-process provider overrides cannot run on Codex's shared daemon. Explicitly select embedded
  // mode to avoid its fallback warning, but probe help so older CLIs never receive an unknown flag.
  let modeArgs: string[] = [];
  if (!args.includes("--no-daemon")) {
    const help = spawnSync(realExecutable, ["--help"], {
      env,
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
      maxBuffer: 256 * 1024,
    });
    if (help.status === 0 && /(?:^|\s)--no-daemon(?:\s|$)/m.test(help.stdout ?? "")) {
      modeArgs = ["--no-daemon"];
    }
  }
  return [...modeArgs, ...overrides.flatMap((o) => ["-c", o]), ...args];
}

const PI_AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

export const piAgent: AgentIntegration = {
  id: "builtin/pi",
  command: "pi",
  label: "Pi coding agent",
  description:
    "Routes Pi's built-in providers through ficta via an ephemeral PI_CODING_AGENT_DIR with a models.json base-URL override",
  shouldBypass: (args) => commonNonModelCommand(args) || PI_NON_MODEL_COMMANDS.has(args[0] ?? ""),
  configureLaunch: ({ baseUrl, args, realExecutable, env }) => {
    // Pi ignores an extension's registerProvider({ baseUrl }) override for routing
    // (it patches model copies post-load and the override never reaches the request
    // layer). The reliable override is a models.json provider baseUrl, applied at
    // startup before model selection. So we point Pi at a throwaway agent dir that
    // mirrors the user's real auth/settings but swaps in a ficta-routed models.json.
    const sourceDir = piSourceAgentDir(env);
    const dir = makePiMirrorDir(sourceDir);
    const sourceModels = mirrorPiAgentDir(sourceDir, dir);
    writeFileSync(join(dir, "models.json"), piModelsConfig(baseUrl, sourceModels), { mode: 0o600 });
    return {
      executable: realExecutable,
      args,
      env: { ...env, [PI_AGENT_DIR_ENV]: dir },
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
  },
};

/**
 * Antigravity CLI subcommands that send no conversation content. They run as plain agy: the account
 * calls some of them make (models, usage) go to Google exactly as they would without ficta.
 */
const AGY_NON_MODEL_COMMANDS = new Set([
  "help",
  "changelog",
  "install",
  "update",
  "login",
  "logout",
  "models",
  "usage",
  "mcp",
  "plugin",
  "plugins",
  "agent",
  "agents",
  "conversations",
  "server",
  "mic-serve",
]);

/** `agy acp` runs its own embedded server and takes no `--no-server` (it is a top-level flag only). */
const AGY_EMBEDDED_SUBCOMMANDS = new Set(["acp"]);

export const agyAgent: AgentIntegration = {
  id: "builtin/agy",
  command: "agy",
  label: "Antigravity CLI",
  // Opt-in for now: it routes a Google consumer subscription's private Code Assist API, which the
  // user should choose deliberately. See docs/agy.md.
  optIn: {
    env: "FICTA_AGY_ENABLED",
    hint: "set FICTA_AGY_ENABLED=1, or `agy = true` under [agents] in ~/.ficta/config.toml",
  },
  description:
    "Sets CLOUD_CODE_URL so agy's own Code Assist traffic (Google subscription) goes through ficta, in an embedded server",
  shouldBypass: (args) =>
    agyOptions(args).some((flag) => ["--help", "-h", "--version", "-v"].includes(flag)) ||
    AGY_NON_MODEL_COMMANDS.has(args[0] ?? "") ||
    (args[0] === "remote-control" && args[1] !== "start"),
  isMachineReadable: claudeMachineReadableCommand, // same --output-format json|stream-json flag
  preflight: agyPreflight,
  configureLaunch: ({ baseUrl, args, realExecutable, env }) => {
    // agy reads CLOUD_CODE_URL for every Code Assist call (it logs "Overriding CloudCodeServerURL via
    // CLOUD_CODE_URL") and keeps a base path, so the launch token rides in the URL as for Claude.
    // Nothing else changes: agy signs in, builds every request and sends its own headers; ficta only
    // rewrites conversation text in between. See docs/agy.md.
    //
    // By default agy attaches to a shared background server, which keeps the environment it started
    // with: a server started outside ficta would send this session's traffic to Google directly. Run
    // the language server embedded in this process instead.
    // Always prepended (agy accepts the flag twice): a `--no-server` found among the args may be a
    // prompt's text, not the flag.
    const launchArgs = AGY_EMBEDDED_SUBCOMMANDS.has(args[0] ?? "") ? args : ["--no-server", ...args];
    return {
      executable: realExecutable,
      args: launchArgs,
      env: { ...env, CLOUD_CODE_URL: baseUrl },
    };
  },
};

/** agy's top-level flags that take a value (from `agy --help`; `-p` errors "flag needs an argument"). */
const AGY_VALUE_FLAGS = new Set([
  "--add-dir",
  "--agent",
  "--conversation",
  "-r",
  "--resume",
  "--effort",
  "--hub-port",
  "--input-format",
  "--json-schema",
  "--log-file",
  "--mode",
  "--model",
  "--output-format",
  "-p",
  "--print",
  "--prompt",
  "-i",
  "--prompt-interactive",
  "--print-timeout",
  "--project",
  "--settings",
]);

/**
 * The flag names agy itself would parse, so a prompt such as `-p "--server"` is not read as a flag.
 * Like Go's flag package, parsing stops at `--` or the first non-flag argument, and a value flag
 * consumes the next argument unless written `--flag=value`.
 */
export function agyOptions(args: readonly string[]): string[] {
  const flags: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--" || !arg.startsWith("-") || arg === "-") break;
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg : arg.slice(0, eq);
    flags.push(name);
    if (eq === -1 && AGY_VALUE_FLAGS.has(name)) i++;
  }
  return flags;
}

/**
 * Invocations whose model traffic cannot go through ficta. `--server` and `agentview` use the shared
 * agy server, which sends model calls with the environment it started with; `--remote-agent` runs the
 * conversation on Google's remote agents; `remote-control start` registers a daemon that outlives
 * this launch's proxy. None of them sends model calls from this process through ficta: refuse them.
 * A session's `--remote-control` mirrors it to Google's web and mobile clients over a channel ficta
 * does not see, while its model calls still pass through ficta: warn.
 */
function agyPreflight(args: readonly string[]): AgentPreflightNotice | undefined {
  const outside = (invocation: string) => [
    `  To use it, run it outside ficta: FICTA_DISABLE=1 ${invocation}`,
    "  That session's model traffic is not redacted.",
  ];
  if (args[0] === "agentview") {
    return {
      level: "block",
      lines: [
        "ficta: `agy agentview` cannot be protected by ficta.",
        "  It works through the shared agy server, which sends model calls with the environment it",
        "  started with, so prompts would go to Google without passing through ficta.",
        "  Resume a conversation in a protected session instead: agy --conversation <id>",
        ...outside("agy agentview"),
      ],
    };
  }
  if (args[0] === "remote-control") {
    return {
      level: "block",
      lines: [
        "ficta: `agy remote-control start` cannot be protected by ficta.",
        "  It registers a long-running daemon, and ficta's proxy lives only as long as one agy",
        "  session. Use `agy --remote-control` on a session instead (its transcript mirror is not",
        "  redacted, its model calls are).",
        ...outside("agy remote-control start"),
      ],
    };
  }
  const flags = agyOptions(args);
  if (flags.includes("--server")) {
    return {
      level: "block",
      lines: [
        "ficta: `agy --server` cannot be protected by ficta.",
        "  It attaches to a shared agy server that sends model calls with the environment it started",
        "  with, so this session's prompts would go to Google without passing through ficta.",
        ...outside("agy --server"),
      ],
    };
  }
  if (flags.includes("--remote-agent")) {
    return {
      level: "block",
      lines: [
        "ficta: `agy --remote-agent` cannot be protected by ficta.",
        "  Remote agents run the conversation on Google's servers, so no model call passes through",
        "  this machine's ficta proxy.",
        ...outside("agy --remote-agent"),
      ],
    };
  }
  if (flags.includes("--remote-control")) {
    return {
      level: "warn",
      lines: [
        "⚠ ficta: agy remote control mirrors this session to Google's web and mobile clients over a",
        "  channel ficta does not route. Model calls are still redacted; the mirrored transcript is not.",
      ],
    };
  }
  return undefined;
}

export const builtInAgentPlugin: AgentIntegrationPlugin = {
  kind: "agent-integration",
  name: "builtin-agent-integrations",
  description: "Launch adapters for supported coding agents",
  agents: [claudeAgent, codexAgent, piAgent, agyAgent],
};

const PI_NON_MODEL_COMMANDS = new Set(["install", "remove", "uninstall", "update", "list", "config"]);

function commonNonModelCommand(args: readonly string[]): boolean {
  return args.some((arg) => arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v");
}

function claudeMachineReadableCommand(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const format =
      arg === "--output-format"
        ? args[i + 1]?.toLowerCase()
        : arg?.startsWith("--output-format=")
          ? arg.slice("--output-format=".length).toLowerCase()
          : undefined;
    if (format === "json" || format === "stream-json") return true;
  }
  return false;
}

function codexMachineReadableCommand(args: readonly string[]): boolean {
  return args.includes("--json");
}

const CLAUDE_RC_FLAGS = new Set(["--remote-control", "--rc"]);

/**
 * Claude Code only starts the remote-control bridge when it talks to the provider directly: its gate
 * is `new URL(ANTHROPIC_BASE_URL).host === "api.anthropic.com"` (host includes the port, so even a
 * loopback proxy on a spoofed hostname fails), and the `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL`
 * escape hatch is explicitly excluded from this check. ficta owns ANTHROPIC_BASE_URL for the launched
 * agent, so remote control cannot work under ficta at all — Claude Code prints its own reason and
 * carries on as a local session, but that notice is repainted away by the TUI, so the flag reads as
 * simply not working. Say so ourselves before the TUI can bury it.
 *
 * `claude remote-control` exists only to serve remote control, so launching it is pointless: block.
 * A bare `--rc` on an otherwise normal session still gives a useful local session: warn and continue.
 * Sessions that enable remote control from settings (auto-start) or the in-session toggle are not
 * visible in argv and fall through silently.
 */
function claudeRemoteControlPreflight(args: readonly string[]): AgentPreflightNotice | undefined {
  const why = [
    "  ficta routes Claude Code through its local redaction proxy (ANTHROPIC_BASE_URL), and Claude",
    "  Code only starts the remote-control bridge when that points at api.anthropic.com.",
  ];
  // Remote control mirrors the transcript over api.anthropic.com control-plane endpoints
  // (/v1/environments/*, /v1/sessions) that ficta does not parse or redact, so bypassing ficta to
  // get it is a real trade, not a formality. Name it at the moment of the decision.
  const bypass = (invocation: string) => [
    `  To use remote control, run it outside ficta: FICTA_DISABLE=1 ${invocation}`,
    "  That session's model traffic is not redacted, and remote control mirrors the transcript to",
    "  Anthropic over control-plane endpoints ficta does not redact even when it does route them.",
  ];

  if (args[0] === "remote-control") {
    return {
      level: "block",
      lines: ["ficta: `claude remote-control` cannot work under ficta.", ...why, ...bypass("claude remote-control")],
    };
  }

  const flag = args.find((arg) => CLAUDE_RC_FLAGS.has(arg));
  if (!flag) return undefined;
  return {
    level: "warn",
    lines: [
      `⚠ ficta: ${flag} is a no-op under ficta — continuing as a normal local session.`,
      ...why,
      ...bypass(`claude ${flag}`),
    ],
  };
}

export function codexUsesChatgptAuth(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const home = codexHome(env);
    const data = JSON.parse(readFileSync(join(home, "auth.json"), "utf8"));
    if (typeof data.auth_mode === "string") return data.auth_mode.toLowerCase() === "chatgpt";
    return Boolean(data?.tokens?.account_id);
  } catch {
    return false;
  }
}

export function codexPersistedFictaCleanupOverrides(env: NodeJS.ProcessEnv = process.env): string[] {
  const text = readCodexConfig(env);
  if (!text || !codexConfigHasPersistedFictaRouting(text)) return [];

  if (codexUsesChatgptAuth(env)) {
    return [
      `model_provider="ficta_direct_chatgpt"`,
      `model_providers.ficta_direct_chatgpt.name="ChatGPT direct (ficta bypass)"`,
      `model_providers.ficta_direct_chatgpt.base_url="https://chatgpt.com/backend-api/codex"`,
      "model_providers.ficta_direct_chatgpt.requires_openai_auth=true",
      `chatgpt_base_url="https://chatgpt.com/backend-api/"`,
    ];
  }

  const overrides: string[] = [];
  if (/^\s*model_provider\s*=\s*["']ficta["']/m.test(text)) overrides.push(`model_provider="openai"`);
  if (/^\s*openai_base_url\s*=\s*["']https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/v1\/?["']/m.test(text)) {
    overrides.push(`openai_base_url="https://api.openai.com/v1"`);
  }
  if (/^\s*chatgpt_base_url\s*=\s*["']https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/backend-api\/?["']/m.test(text)) {
    overrides.push(`chatgpt_base_url="https://chatgpt.com/backend-api/"`);
  }
  return overrides;
}

function codexConfigHasPersistedFictaRouting(text: string): boolean {
  return (
    /^\s*model_provider\s*=\s*["']ficta["']/m.test(text) ||
    /^\s*openai_base_url\s*=\s*["']https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/v1\/?["']/m.test(text) ||
    /^\s*chatgpt_base_url\s*=\s*["']https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/backend-api\/?["']/m.test(text) ||
    /^\s*base_url\s*=\s*["']https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/v1\/?["']/m.test(text)
  );
}

function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME ?? join(homedir(), ".codex");
}

function readCodexConfig(env: NodeJS.ProcessEnv): string | undefined {
  try {
    return readFileSync(join(codexHome(env), "config.toml"), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Create the ephemeral mirror as a sibling of the real agent dir, not under tmpdir(): Pi resolves
 * relative local package sources in settings.json (e.g. "../../src/tools/pi-wt") against the agent
 * dir by pure path math and silently skips missing paths, so a mirror elsewhere makes those
 * extensions vanish. A sibling sits at the same depth in the same parent, so every relative source
 * resolves to the same target; ./-style sources hit the mirrored symlinks. Falls back to tmpdir()
 * when the parent is missing or unwritable (accepting the relative-source skip there).
 */
function makePiMirrorDir(sourceDir: string): string {
  const parent = dirname(sourceDir);
  sweepStalePiMirrors(parent);
  try {
    return mkdtempSync(join(parent, ".ficta-pi-"));
  } catch {
    return mkdtempSync(join(tmpdir(), "ficta-pi-"));
  }
}

const STALE_PI_MIRROR_MS = 24 * 60 * 60 * 1000;

/**
 * Mirrors normally die with the launch's cleanup(); this reaps ones orphaned by a killed session.
 * The age threshold keeps it from touching a concurrent session's live mirror.
 */
function sweepStalePiMirrors(parent: string): void {
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(".ficta-pi-")) continue;
    const path = join(parent, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > STALE_PI_MIRROR_MS) rmSync(path, { recursive: true, force: true });
    } catch {
      // Best effort; a mirror we cannot stat or remove is left for the next sweep.
    }
  }
}

/** Resolve the user's real Pi agent dir (honoring an existing PI_CODING_AGENT_DIR). */
function piSourceAgentDir(env: NodeJS.ProcessEnv): string {
  const override = env[PI_AGENT_DIR_ENV];
  if (override) return override.startsWith("~") ? join(homedir(), override.slice(1)) : override;
  return join(homedir(), ".pi", "agent");
}

/**
 * Symlink every entry of the user's agent dir into `dest` except `models.json`
 * (which ficta regenerates), so Pi keeps its real auth/settings/trust/sessions.
 * Returns the source models.json contents if present, for merging.
 */
function mirrorPiAgentDir(sourceDir: string, dest: string): string | undefined {
  if (!existsSync(sourceDir)) return undefined;
  let sourceModels: string | undefined;
  for (const name of readdirSync(sourceDir)) {
    if (name === "models.json") {
      try {
        sourceModels = readFileSync(join(sourceDir, name), "utf8");
      } catch {
        // Unreadable; fall back to overrides-only.
      }
      continue;
    }
    try {
      symlinkSync(join(sourceDir, name), join(dest, name));
    } catch {
      // Best effort: skip entries we cannot link (e.g. already present).
    }
  }
  return sourceModels;
}

/**
 * Build a Pi `models.json` that overrides the base URLs of the built-in providers
 * ficta can route (`anthropic`, `openai`, `openai-codex`) to the local proxy, while
 * preserving any user-defined providers untouched. Custom providers point at their
 * own upstreams, which ficta cannot forward, so they are intentionally left as-is.
 */
export function piModelsConfig(baseUrl: string, sourceModels?: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  let top: Record<string, unknown> = {};
  let providers: Record<string, Record<string, unknown>> = {};
  if (sourceModels) {
    try {
      const parsed = JSON.parse(sourceModels) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") {
        top = parsed;
        const p = parsed.providers;
        if (p && typeof p === "object") providers = { ...(p as Record<string, Record<string, unknown>>) };
      }
    } catch {
      // Malformed user models.json — start from overrides only.
    }
  }
  const override = (name: string, providerBase: string) => {
    providers[name] = { ...providers[name], baseUrl: providerBase };
  };
  override("anthropic", base); // Pi appends /v1/messages
  override("openai", `${base}/v1`); // Pi appends /chat/completions or /responses
  override("openai-codex", `${base}/backend-api`); // ChatGPT/Codex backend
  return JSON.stringify({ ...top, providers }, null, 2);
}
