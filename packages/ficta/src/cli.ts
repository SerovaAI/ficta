// ficta <agent> [args...]
// Starts an ephemeral redaction proxy and launches the agent pointed at it.
// `ficta install` adds shell shims so users can keep typing `claude` / `codex` / `pi` / `agy`.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeAgentEnv } from "./child-env.js";
import { applyRuntimeEnvDefaults } from "./defaults.js";
import { detectorFailClosed, envFlag, surrogateKeyWarning } from "@serovaai/ficta-engine";
import { detectionFailClosed, engineConfigFromEnv, surrogateStyle } from "./engine-env.js";
import { isGloballyDisabled, setGlobalDisabled } from "./global-disable.js";
import { defaultShimDir, findExecutable, installShims, uninstallShims } from "./install.js";
import { levelEnabled, parseLogLevel } from "./log-level.js";
import {
  agentCommands,
  allAgentCommands,
  allAgentIntegrations,
  findAgentIntegration,
  piiFailClosed,
  resolveAgentPiiEnabled,
  resolveAgentSecretShapesEnabled,
} from "./plugins/index.js";
import { renderStartupBanner, shouldPrintStartupDiagnostics } from "./startup-banner.js";
import {
  checkSurrogateKey,
  ensureSurrogateKey,
  loadUserConfig,
  requireStableSurrogateKey,
  SurrogateKeyError,
} from "./user-config.js";

// Snapshot the environment as the shell handed it to us, before loadUserConfig() and
// applyRuntimeEnvDefaults() merge config.toml and built-in defaults into process.env. Two uses:
//   - the agent-launch PII/secret-shapes gates below distinguish an explicit shell override from a
//     config-derived value;
//   - the launched agent inherits only these shell FICTA_* values (sanitizeAgentEnv), never our
//     merged runtime settings, so a nested launch re-resolves from config like a fresh shell would.
const shellEnv: NodeJS.ProcessEnv = { ...process.env };
const shellPiiEnabled = shellEnv.FICTA_PII_ENABLED;
const shellSecretShapesEnabled = shellEnv.FICTA_SECRET_SHAPES_ENABLED;

try {
  loadUserConfig();
} catch (error) {
  process.stderr.write(`ficta: ${(error as Error).message}\n`);
  process.exit(2);
}

const args = process.argv.slice(2);
const command = args[0];
const supportedAgents = agentCommands();

if (command === "-v" || command === "--version" || command === "version") {
  process.stdout.write(`${renderVersion()}\n`);
  process.exit(0);
}

if (command === "-h" || command === "--help" || command === undefined) {
  printHelp(command === undefined ? 2 : 0);
}

if (command === "setup") {
  const { runSetup } = await import("./setup.js");
  await runSetup({ supportedAgents });
  process.exit(0);
}

if (command === "install") {
  const result = installShims({
    agents: supportedAgents,
    force: args.includes("--force"),
    updateShell: !args.includes("--no-shell"),
  });
  process.stderr.write(`✓ ficta shim dir: ${result.shimDir}\n`);
  if (result.launcher.status === "skipped-existing") {
    process.stderr.write(`! skipped existing non-ficta launcher: ${result.launcher.path}\n`);
  } else {
    process.stderr.write(`✓ ${result.launcher.status} ficta launcher: ${result.launcher.path}\n`);
  }
  for (const shim of result.shims) {
    const suffix = shim.realAgent ? ` (real ${shim.agent}: ${shim.realAgent})` : " (real agent not found yet)";
    if (shim.status === "skipped-existing") process.stderr.write(`! skipped existing non-ficta file: ${shim.path}\n`);
    else if (shim.status === "skipped-launcher")
      process.stderr.write(`! skipped ${shim.agent} shim because launcher was not installed: ${shim.path}\n`);
    else process.stderr.write(`✓ ${shim.status} ${shim.agent} shim: ${shim.path}${suffix}\n`);
  }
  if (result.rcPath) {
    if (result.pathUpdated) process.stderr.write(`✓ added ${result.shimDir} to PATH in ${result.rcPath}\n`);
    else if (result.pathAlreadyConfigured) process.stderr.write(`✓ PATH already configured in ${result.rcPath}\n`);
  }
  let keyFailed = false;
  try {
    const keyResult = ensureSurrogateKey();
    process.stderr.write(
      keyResult.generated
        ? `✓ generated a stable surrogate key in ${keyResult.path} (0600, never printed)\n`
        : keyResult.status.stable
          ? "✓ stable surrogate key already configured\n"
          : "- no stable surrogate key (FICTA_CONFIG_FILE=0); surrogates change on every launch\n",
    );
  } catch (error) {
    if (!(error instanceof SurrogateKeyError)) throw error;
    keyFailed = true;
    process.stderr.write(`! ${error.message}\n`);
  }
  process.stderr.write(
    `\nRestart your shell, then run:\n  ${supportedAgents.join("\n  ")}\n\nBypass once with: FICTA_DISABLE=1 ${supportedAgents[0] ?? "claude"}\nDisable globally with: ficta disable\n`,
  );
  process.exit(
    keyFailed ||
      result.launcher.status === "skipped-existing" ||
      result.shims.some((s) => s.status === "skipped-existing" || s.status === "skipped-launcher")
      ? 1
      : 0,
  );
}

if (command === "uninstall") {
  const result = uninstallShims({ agents: allAgentCommands(), updateShell: !args.includes("--no-shell") });
  for (const shim of result.shims) {
    if (shim.status === "removed") process.stderr.write(`✓ removed ${shim.agent} shim: ${shim.path}\n`);
    else if (shim.status === "missing") process.stderr.write(`- missing ${shim.agent} shim: ${shim.path}\n`);
    else process.stderr.write(`! skipped non-ficta file: ${shim.path}\n`);
  }
  if (result.launcher.status === "removed") process.stderr.write(`✓ removed ficta launcher: ${result.launcher.path}\n`);
  else if (result.launcher.status === "missing")
    process.stderr.write(`- missing ficta launcher: ${result.launcher.path}\n`);
  else process.stderr.write(`! skipped non-ficta launcher: ${result.launcher.path}\n`);
  if (result.rcPath) {
    process.stderr.write(`${result.pathBlockRemoved ? "✓ removed" : "- no"} PATH block in ${result.rcPath}\n`);
  }
  process.exit(
    result.launcher.status === "skipped-not-ficta" || result.shims.some((s) => s.status === "skipped-not-ficta")
      ? 1
      : 0,
  );
}

if (command === "disable") {
  const result = setGlobalDisabled(true);
  process.stderr.write(
    result.changed
      ? `✓ ficta disabled globally: ${result.path}\n`
      : `- ficta already disabled globally: ${result.path}\n`,
  );
  process.stderr.write("Agent shims will bypass ficta until you run: ficta enable\n");
  process.exit(0);
}

if (command === "enable") {
  const result = setGlobalDisabled(false);
  process.stderr.write(
    result.changed
      ? `✓ ficta enabled globally (removed ${result.path})\n`
      : `- ficta already enabled globally: ${result.path} not present\n`,
  );
  process.exit(0);
}

if (command === "doctor") {
  const { collectDoctorReport, doctorExitCode, renderDoctorReport } = await import("./doctor.js");
  const report = await collectDoctorReport({ agent: args[1] });
  process.stderr.write(renderDoctorReport(report));
  process.exit(doctorExitCode(report));
}

if (command === "logs") {
  const { runLogsCommand } = await import("./logs-command.js");
  process.exit(await runLogsCommand(args.slice(1)));
}

if (command === "stats") {
  const { runStatsCommand } = await import("./stats-command.js");
  process.exit(await runStatsCommand(args.slice(1)));
}

if (command === "review") {
  const { runReview } = await import("./review.js");
  await runReview({ global: args.slice(1).includes("--global") });
  process.exit(0);
}

const explicitBypass = process.env.FICTA_DISABLE === "1" || isGloballyDisabled();
// A bypass runs the real agent without ficta, so it works for an opt-in agent that is off too (a
// shim left from when it was on must still honour FICTA_DISABLE=1).
const agent =
  findAgentIntegration(command) ??
  (explicitBypass ? allAgentIntegrations().find((candidate) => candidate.command === command) : undefined);
if (!agent) {
  const optIn = allAgentIntegrations().find((candidate) => candidate.command === command)?.optIn;
  if (optIn) {
    // An opt-in agent that is off. A shim may still call here (installed while it was on): refuse
    // rather than run the agent unprotected, and say how to turn it on or remove the shim.
    process.stderr.write(
      `ficta: ${command} support is opt-in and not enabled. To enable it, ${optIn.hint}.\n` +
        `  To run ${command} without ficta: FICTA_DISABLE=1 ${command}. To remove its shim: ficta uninstall\n`,
    );
    process.exit(2);
  }
  printHelp(2);
}
const { rest, allowEmpty, verbose } = extractFictaFlags(args.slice(1));

// Escape hatch for installed shims: run the real agent without starting ficta.
const disableReason =
  process.env.FICTA_DISABLE === "1"
    ? "FICTA_DISABLE=1"
    : isGloballyDisabled()
      ? "global disable is active; run `ficta enable` to re-enable"
      : undefined;
if (disableReason) {
  const agentPath = resolveAgentExecutable(agent.command);
  if (!agentPath) {
    process.stderr.write(`ficta: disabled but could not find real ${agent.command} outside the shim dir\n`);
    process.exit(127);
  }
  const env = sanitizeAgentEnv(process.env, shellEnv);
  const plan = agent.configureBypass?.({ args: rest, realExecutable: agentPath, env, cwd: process.cwd() }) ?? {
    executable: agentPath,
    args: rest,
    env,
  };
  process.stderr.write(`ficta disabled (${disableReason}) — launching ${plan.executable}\n`);
  const code = await runChild(spawn(plan.executable, plan.args, { stdio: "inherit", env: plan.env }));
  await plan.cleanup?.();
  process.exit(code);
}

// Some agent subcommands (help/version/package management) do not call a model. Do not require a
// loaded registry or start a proxy for those; just delegate to the real executable.
if (agent.shouldBypass?.(rest)) {
  const agentPath = resolveAgentExecutable(agent.command);
  if (!agentPath) {
    process.stderr.write(`ficta: could not find real ${agent.command} outside the shim dir\n`);
    process.exit(127);
  }
  process.exit(
    await runChild(spawn(agentPath, rest, { stdio: "inherit", env: sanitizeAgentEnv(process.env, shellEnv) })),
  );
}

// Some invocations ask for behaviour that ficta's routing silently defeats (notably Claude Code's
// remote control, which requires a direct api.anthropic.com endpoint). Say so before the proxy
// starts and before a full-screen agent TUI can repaint the message away.
const preflight = agent.preflight?.(rest, process.env);
if (preflight && (preflight.level === "block" || agent.isMachineReadable?.(rest) !== true)) {
  process.stderr.write(`${preflight.lines.join("\n")}\n`);
  if (preflight.level === "block") process.exit(1);
}

// Route this shim's capture logs to a per-agent, per-instance subtree so concurrent agent launches
// (and the gateway's own proxy) never share a run dir or race protection-stats.json. Must run before
// config/log load (the dynamic import("./server.js") below); FICTA_LOG_DIR still overrides the whole
// path — see resolveLogDir in config.ts.
const logInstanceId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
process.env.FICTA_LOG_ROLE ??= `agents/${agent.command}/${logInstanceId}`;

// FICTA_DEV_TRACE (dev/debug opt-in): full trace of every request — raw bodies, restored bodies and
// raw-value audit sidecars under this instance's log dir — plus a debug ficta.log. Logs go to the
// file only so the agent TUI stays clean. The capture files hold real protected values.
const devTrace = envFlag(process.env.FICTA_DEV_TRACE); // config.toml [logging] dev_trace is merged by now
if (devTrace) {
  // Always shown, unlike the banner: a forgotten persisted switch captures raw values on every launch.
  process.stderr.write(
    "⚠ ficta: dev trace is on (FICTA_DEV_TRACE or [logging] dev_trace) — raw request bodies and protected values from this session are written to its log dir\n",
  );
  process.env.FICTA_LOG_LEVEL ??= "debug";
  process.env.FICTA_LOG_FILE_ONLY = "1";
  process.env.FICTA_TRACE_AUDIT ??= "1";
  // Claude Code request bodies routinely exceed the 256 KiB default; a truncated capture hides the
  // turn. Must precede applyRuntimeEnvDefaults, which would otherwise set the default first.
  process.env.FICTA_LOG_MAX_BYTES ??= String(16 * 1024 * 1024);
}
// Sensible defaults BEFORE the proxy starts. logger.ts initializes lazily, so this level is captured
// before any request-time proxy logs are emitted.
applyRuntimeEnvDefaults(process.env);
process.env.FICTA_LOG_LEVEL ??= "silent"; // keep the terminal clean for the agent unless explicitly overridden
// The embedded proxy now enforces strict registry readiness at request time too. Carry the CLI's
// one-run escape hatch into that shared runtime policy so --allow-empty keeps its documented meaning.
if (allowEmpty) process.env.FICTA_ALLOW_EMPTY = "1";

// Per-surface PII gate: this is a launched coding agent, so PII detection is off unless explicitly
// opted in (see resolveAgentPiiEnabled). Force FICTA_PII_ENABLED to the resolved value before the
// proxy loads — the engine, discovery/banner, and doctor all read that one var. sanitizeAgentEnv keeps
// the forced value out of the agent's own env: the agent never reads it, and a nested launch would
// otherwise mistake it for an explicit shell override (forcing PII — and the Presidio sidecar — on).
process.env.FICTA_PII_ENABLED = resolveAgentPiiEnabled({
  shellValue: shellPiiEnabled,
  enabled: process.env.FICTA_PII_ENABLED,
  agents: process.env.FICTA_PII_AGENTS,
})
  ? "1"
  : "0";

// Secret-shape detection has the same per-surface issue as PII: useful in the web/chat gateway, but
// surprising inside coding-agent launches that may edit docs/tests containing example tokens.
process.env.FICTA_SECRET_SHAPES_ENABLED = resolveAgentSecretShapesEnabled({
  shellValue: shellSecretShapesEnabled,
  enabled: process.env.FICTA_SECRET_SHAPES_ENABLED,
  agents: process.env.FICTA_SECRET_SHAPES_AGENTS,
})
  ? "1"
  : "0";

// Stable surrogates by default for every entry path — generate/persist a local key if absent,
// before the proxy builds its engine config from FICTA_SURROGATE_KEY.
const startupVerbose = verbose || levelEnabled(parseLogLevel(process.env.FICTA_LOG_LEVEL, "silent"), "debug");
const printStartupDiagnostics = shouldPrintStartupDiagnostics({
  verbose: startupVerbose,
  stderrIsTTY: process.stderr.isTTY,
  machineReadable: agent.isMachineReadable?.(rest),
});

// With surrogate.require_stable_key, never mint a fresh key at launch: a silently regenerated key
// would orphan every surrogate issued under the old one. Refuse instead (startProxy re-checks).
let surrogate: ReturnType<typeof ensureSurrogateKey>;
try {
  surrogate = ensureSurrogateKey(undefined, { generate: !requireStableSurrogateKey() });
  checkSurrogateKey();
} catch (error) {
  if (!(error instanceof SurrogateKeyError)) throw error;
  process.stderr.write(`\n🛑 ficta: ${error.message}\n`);
  process.exit(2);
}
if (surrogate.generated && printStartupDiagnostics) {
  process.stderr.write(`🔑 ficta — generated a stable surrogate key (${surrogate.path}, 0600)\n`);
}

const { startProxy } = await import("./server.js");
// Every launched agent owns its loopback proxy, so one process-owned scope is the correct isolation
// boundary. Keeping detected mappings across its model requests lets hidden compaction/subagent
// calls echo a surrogate into a later tool call without turning that placeholder into file content.
// Per-launch caller token: baked into the agent's base URL so only this launched agent can reach
// the proxy. Any other process on the shared loopback port (which could otherwise bounce a known
// placeholder off the proxy to recover its real value) is refused. The agents treat the base URL as
// an opaque prefix, so the token rides along with no per-agent plumbing.
const launchToken = randomBytes(24).toString("base64url");
const proxy = await startProxy({
  port: 0,
  defaultScopeKey: `agent:${agent.command}:${logInstanceId}`,
  launchToken,
  traceAllRequests: devTrace,
});
const base = `http://127.0.0.1:${proxy.port}/__ficta_l/${launchToken}`;
// For display only — the banner shows the origin, never the token-bearing path.
const baseOrigin = `http://127.0.0.1:${proxy.port}`;

if (printStartupDiagnostics) {
  process.stderr.write(
    renderStartupBanner({
      protectedValues: proxy.protectedValues,
      agentCommand: agent.command,
      baseUrl: baseOrigin,
      discoveries: proxy.registry,
      policyExcluded: proxy.policyExcluded,
      policyExcludedBySource: proxy.policyExcludedBySource,
      registryPolicy: proxy.registryPolicy,
      // Resolve the detector's own override against the global default so the banner states the
      // outage posture; env is fully merged (loadUserConfig + applyRuntimeEnvDefaults) by now.
      piiFailClosed: detectorFailClosed(piiFailClosed(), detectionFailClosed()),
      // Same fully-merged env as above governs the surrogate token style shown on the banner.
      surrogateStyle: surrogateStyle(),
      // --ficta-verbose is banner-only sugar (it never unmutes proxy logs); an explicit
      // FICTA_LOG_LEVEL=debug also opts into the detailed registry report.
      verbose: startupVerbose,
    }),
  );
}

const strictRegistry =
  process.env.FICTA_REQUIRE_REGISTRY === "1" && !allowEmpty && process.env.FICTA_ALLOW_EMPTY !== "1";
if (strictRegistry && proxy.registry.some((discovery) => discovery.status === "error")) {
  process.stderr.write(
    "\n🛑 ficta registry source error(s) were reported and FICTA_REQUIRE_REGISTRY=1 is set.\n" +
      "   Run `ficta doctor` or disable/fix the failing source before launching.\n",
  );
  proxy.close();
  process.exit(2);
}

if (proxy.protectedValues === 0 && strictRegistry) {
  process.stderr.write(
    "\n🛑 ficta found no protected values and FICTA_REQUIRE_REGISTRY=1 is set.\n" +
      "   Add .env values, configure a registry source, run `ficta setup`,\n" +
      "   or bypass strict mode with --allow-empty / FICTA_ALLOW_EMPTY=1.\n",
  );
  proxy.close();
  process.exit(2);
}

if (proxy.protectedValues === 0 && printStartupDiagnostics) {
  process.stderr.write(
    "   ⚠ no protected values loaded — launching anyway in passthrough mode; set FICTA_REQUIRE_REGISTRY=1 to block instead\n",
  );
}
const keyWarning = surrogateKeyWarning(engineConfigFromEnv().surrogate.key);
if (keyWarning && printStartupDiagnostics) process.stderr.write(`   ⚠ ${keyWarning}\n`);

const agentPath = resolveAgentExecutable(agent.command);
if (!agentPath) {
  process.stderr.write(
    `ficta: failed to find real ${agent.command} outside ${process.env.FICTA_SHIM_DIR ?? defaultShimDir()}\n`,
  );
  proxy.close();
  process.exit(127);
}

const plan = agent.configureLaunch({
  baseUrl: base,
  args: rest,
  realExecutable: agentPath,
  env: sanitizeAgentEnv(process.env, shellEnv),
  cwd: process.cwd(),
});

const child = spawn(plan.executable, plan.args, { stdio: "inherit", env: plan.env });

// Prune old capture dirs and expired raw traces in the background (at most hourly across launches).
// Best effort: it never throws, and an agent exiting first just leaves the rest for the next pass.
void pruneLogsInBackground();

let cleaned = false;
const shutdown = async () => {
  if (printStartupDiagnostics) process.stderr.write(`\n${proxy.statsSummary()}`);
  proxy.close();
  if (!cleaned) {
    cleaned = true;
    await plan.cleanup?.();
  }
};
child.on("exit", async (code, signal) => {
  await shutdown();
  process.exit(childExitCode(code, signal));
});
child.on("error", async (e) => {
  process.stderr.write(`ficta: failed to launch ${agent.command}: ${(e as Error).message}\n`);
  await shutdown();
  process.exit(1);
});

function printHelp(exitCode: number): never {
  const agents = supportedAgents.length > 0 ? supportedAgents.join(", ") : "agent";
  const help = [
    "ficta — keep your registered secrets out of the LLM",
    "",
    "Usage:",
    "  ficta <command> [options]",
    "  ficta <agent> [args...]",
    "",
    "Commands:",
    renderHelpRows([
      ["setup", "Configure registry sources in ~/.ficta/config.toml"],
      ["review [--global]", "Review protected names; deselect to exclude in this project (--global: everywhere)"],
      ["doctor [agent]", "Check config, registry sources, and agent routing"],
      [
        "logs [prune [--traces]]",
        "Show capture-log usage; prune applies retention now (--traces: drop all raw traces)",
      ],
      ["stats [--since <Nd|date>] [--json]", "Protection totals across every logged session, by agent/model/label/day"],
      ["logs audit [--json] [--save]", "Check captured traces for protected values sent upstream or into tool calls"],
      ["install [--force] [--no-shell]", `Install ${supportedAgents.join("/")} shims into ~/.ficta/bin`],
      ["uninstall [--no-shell]", "Remove installed shims"],
      ["disable", "Globally bypass installed shims"],
      ["enable", "Re-enable installed shims globally"],
      ["version, --version, -v", "Print version information"],
      ["<agent> [args...]", "Launch an agent through an ephemeral proxy"],
    ]),
    "",
    "Agents:",
    `  ${agents}`,
    "",
    "Agent flags:",
    renderHelpRows([
      ["--allow-empty", "Bypass FICTA_REQUIRE_REGISTRY=1 for this run"],
      ["--ficta-verbose", "Show startup diagnostics and detailed registry source report"],
    ]),
    "",
    "Environment:",
    renderHelpRows([
      ["FICTA_DISABLE=1", "Bypass ficta for one agent launch"],
      ["FICTA_LOG_LEVEL=<level>", "silent|error|warn|info|debug|trace (structured log verbosity)"],
      ["FICTA_TRACE_AUDIT=1", "With runtime trace capture, also write raw protected-value audit sidecars"],
      ["FICTA_DEV_TRACE=1", "Dev/debug: trace every agent request (raw values!) and log to ficta.log"],
      ["FICTA_REQUIRE_REGISTRY=1", "Block provider requests and agent launch until the registry is ready"],
      ["FICTA_ALLOWED_HOSTS=<names>", "Extra Host names the proxy answers to (IP literals and localhost always)"],
    ]),
    "",
    "Registry sources:",
    "  Configure with `ficta setup` or ~/.ficta/config.toml.",
  ].join("\n");
  const stream = exitCode === 0 ? process.stdout : process.stderr;
  stream.write(`${help}\n`);
  process.exit(exitCode);
}

function renderHelpRows(rows: Array<[string, string]>, maxWidth?: number): string {
  const width = maxWidth ?? Math.max(...rows.map(([label]) => label.length));
  return rows
    .map(([label, description]) => {
      if (label.length > width) return `  ${label}\n  ${"".padEnd(width)}  ${description}`;
      return `  ${label.padEnd(width)}  ${description}`;
    })
    .join("\n");
}

function renderVersion(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const packagePath = join(dirname(currentFile), "..", "package.json");
  const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as { version?: unknown };
  const version = typeof pkg.version === "string" ? pkg.version : "unknown";
  const suffix = currentFile.endsWith(join("src", "cli.ts")) ? "+dev" : "";
  return `ficta ${version}${suffix}`;
}

function extractFictaFlags(argv: string[]): { rest: string[]; allowEmpty: boolean; verbose: boolean } {
  const rest: string[] = [];
  let allowEmpty = false;
  let verbose = false;
  for (const arg of argv) {
    if (arg === "--allow-empty") allowEmpty = true;
    else if (arg === "--ficta-verbose") verbose = true;
    else rest.push(arg);
  }
  return { rest, allowEmpty, verbose };
}

function resolveAgentExecutable(command: string): string | undefined {
  const envName = `FICTA_REAL_${command.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
  const override = process.env[envName];
  if (override) return override;
  const excludeDirs = [defaultShimDir(), process.env.FICTA_SHIM_DIR].filter((v): v is string => Boolean(v));
  return findExecutable(command, { excludeDirs });
}

/** Shell convention: a child killed by a signal exits 128 + signal number, never 0. */
function childExitCode(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  return 128 + ((signal && osConstants.signals[signal]) || 1);
}

function runChild(child: ChildProcess): Promise<number> {
  return new Promise((resolve) => {
    child.on("exit", (code, signal) => resolve(childExitCode(code, signal)));
    child.on("error", (e) => {
      process.stderr.write(`ficta: failed to launch: ${(e as Error).message}\n`);
      resolve(1);
    });
  });
}

async function pruneLogsInBackground(): Promise<void> {
  const [{ loadConfig }, { maybePruneLogs }, { auditBeforeTraceRemoval }] = await Promise.all([
    import("./config.js"),
    import("./log-retention.js"),
    import("./log-audit.js"),
  ]);
  const cfg = loadConfig();
  await maybePruneLogs(cfg.logRoot, cfg.logRetention, { beforeTraceRemoval: auditBeforeTraceRemoval(cfg.logRoot) });
}
