import type { FictaPluginBase } from "@serovaai/ficta-engine";

// Agent-launch types. These are a product concern (how the CLI launches Claude/Codex/Pi through
// ficta) and are deliberately kept out of the engine's type surface — the engine never launches
// agents, and an agent-integration plugin contributes nothing to redaction.

export interface AgentBypassContext {
  /** User-supplied args after the agent command and ficta-only flags were removed. */
  args: string[];
  /** Real executable resolved outside ~/.ficta/bin. */
  realExecutable: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export interface AgentLaunchContext extends AgentBypassContext {
  /** Base ficta proxy URL, no trailing slash, e.g. http://127.0.0.1:8787. */
  baseUrl: string;
}

/**
 * Header carrying the per-launch caller token, as an alternative to the `/__ficta_l/<token>/…`
 * base-URL path segment. Used for agents (Codex) that would otherwise expose the token on the
 * `ps`-visible command line: the token value rides in an env var the agent maps to this header, so
 * only the env var *name* appears in argv. It is an `x-ficta-*` header, so the proxy's existing
 * header sweep strips it before any request reaches the upstream vendor.
 */
export const FICTA_LAUNCH_TOKEN_HEADER = "x-ficta-launch";

export interface AgentLaunchPlan {
  executable: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** Remove temporary config/extension files after the agent exits. */
  cleanup?: () => void | Promise<void>;
}

/**
 * A pre-launch verdict for an invocation ficta cannot serve faithfully — e.g. an agent flag whose
 * behaviour depends on reaching the provider directly, which routing through ficta silently defeats.
 */
export interface AgentPreflightNotice {
  /** "block" refuses the launch (exit 1); "warn" prints and launches anyway. */
  level: "block" | "warn";
  /** stderr lines, without trailing newlines. */
  lines: readonly string[];
}

/** How to launch one AI coding client through ficta. */
export interface AgentIntegration {
  /** Stable id, e.g. builtin/claude. */
  id: string;
  /** Executable/shim command, e.g. claude, codex, pi. */
  command: string;
  label: string;
  description?: string;
  /**
   * Set for an integration the user must turn on: it is left out of shims, help, and launches until
   * `env` is truthy (from the shell or its config.toml key). `hint` tells the user how to enable it.
   */
  optIn?: { env: string; hint: string };
  /** Return true for commands that do not call a model (e.g. --version, package management). */
  shouldBypass?(args: readonly string[]): boolean;
  /** Return true when the invocation is intended for machine-readable output, so diagnostics stay quiet by default. */
  isMachineReadable?(args: readonly string[]): boolean;
  /** Flag invocations ficta routing silently breaks. Runs after shouldBypass, before the proxy starts. */
  preflight?(args: readonly string[], env: NodeJS.ProcessEnv): AgentPreflightNotice | undefined;
  /** Launch through ficta. */
  configureLaunch(ctx: AgentLaunchContext): AgentLaunchPlan;
  /** Optional dynamic cleanup for FICTA_DISABLE=1 bypasses, e.g. neutralizing stale persisted config. */
  configureBypass?(ctx: AgentBypassContext): AgentLaunchPlan;
}

export interface AgentIntegrationPlugin extends FictaPluginBase {
  kind: "agent-integration";
  agents: readonly AgentIntegration[];
  config?: never;
  setup?: never;
  discover?: never;
  loadValues?: never;
  detectText?: never;
}
