import { pluginRuntimeFromEnv } from "../engine-env.js";
import {
  piiPlugin,
  resetPiiRecognizerStateForTests,
  collectPluginConfigs,
  collectPluginSetups,
  loadPluginRegistry as loadPluginRegistryCore,
  type PluginRegistrySnapshot,
  secretShapesPlugin,
  type ConfigBinding,
  type ConfigSection,
  envFlag,
  type FictaPluginBase,
  type PluginDiscovery,
  type PluginDiscoveryStatus,
  type ProtectedValue,
  type RedactionPlugin,
  type RegistryPolicy,
  type RegistrySetupDiscoveryContext,
  type RegistrySetupSource,
  plural,
} from "@serovaai/ficta-engine";
import type { AgentIntegration, AgentIntegrationPlugin } from "./agent-types.js";
import { builtInAgentPlugin } from "./agents.js";
import { dopplerPlugin, resetDopplerPluginCacheForTests } from "./doppler.js";
import { knownEnvPlugin, resetKnownEnvPluginCacheForTests } from "./known-env.js";
import { managedRegistryFilePlugin, resetManagedRegistryFilePluginCacheForTests } from "./managed-registry-file.js";

// Public plugin facade + product-side composition.
//
// This module is the one place allowed to bridge the engine's generic plugin machinery (registry.ts,
// the detectors, policy, types) with the product-side plugins (Doppler/known-env registry sources and
// the agent integrations). It also preserves the `@serovaai/ficta/plugins` public API — every symbol
// external plugin authors import stays resolvable here regardless of where files moved internally.

// Env-reading helpers come from the engine's env adapter, which defaults them to `process.env`.
export {
  activeBackend,
  activeBackends,
  checkOpenmedHealth,
  checkPresidioHealth,
  openmedConfig,
  piiEnabled,
  piiFailClosed,
  presidioConfig,
  secretShapesEnabled,
  selectedBackendName,
  selectedBackendNames,
} from "../engine-env.js";
export {
  piiPlugin,
  resetPiiRecognizerStateForTests,
  resolveAgentPiiEnabled,
  OpenmedUnavailableError,
  PresidioUnavailableError,
  type PiiRecognizer,
  backendHealthCheck,
  builtInBackendNames,
  DEFAULT_BACKEND,
  ENV_BACKEND,
  ENV_BACKENDS,
  type UserExclusionParse,
  type UserExclusionScope,
  buildRegistryPolicy,
  parseUserExclusionRule,
  protectedValueExcludedBy,
  USER_EXCLUSION_PLUGIN,
  USER_EXCLUSION_RULE_ID,
  USER_PROJECT_EXCLUSION_RULE_ID,
  type PluginRegistrySnapshot,
  validatePluginBoundaries,
  detectSecretShapeLeaves,
  detectSecretShapes,
  resolveAgentSecretShapesEnabled,
  secretShapesPlugin,
  type ConfigBinding,
  type ConfigBindingKind,
  type ConfigSection,
  type DetectorPlugin,
  type DetectTextContext,
  type EffectiveRegistryExclusionRule,
  type EngineConfig,
  type PluginDiscovery,
  type PluginDiscoveryStatus,
  type PluginRuntime,
  type ProtectedValue,
  type ProtectedValueKind,
  type ProtectedValueSpan,
  type ProtectionConfidence,
  type RedactionPlugin,
  type RegistryExclusionKind,
  type RegistryExclusionRule,
  type RegistryPluginConfig,
  type RegistryPluginSetup,
  type RegistryPolicy,
  type RegistryPolicyContribution,
  type RegistrySetupDiscoveryContext,
  type RegistrySetupPromptContext,
  type RegistrySetupSource,
  type RegistrySourcePlugin,
} from "@serovaai/ficta-engine";
export type {
  AgentBypassContext,
  AgentIntegration,
  AgentIntegrationPlugin,
  AgentLaunchContext,
  AgentLaunchPlan,
} from "./agent-types.js";
// --- Re-exports: the public plugin API surface (kept stable across the engine/product split). ---
export { FICTA_LAUNCH_TOKEN_HEADER } from "./agent-types.js";
export {
  agyAgent,
  claudeAgent,
  codexAgent,
  codexPersistedFictaCleanupOverrides,
  piAgent,
  piModelsConfig,
} from "./agents.js";
export { dopplerPlugin } from "./doppler.js";
export {
  managedRegistryFilePlugin,
  managedRegistryLoadCounts,
  resetManagedRegistryFilePluginCache,
  retainManagedRegistryFilePluginCacheForCurrentFiles,
} from "./managed-registry-file.js";

/**
 * The redaction plugins ficta ships and enforces by default: exact-value registry sources
 * (Doppler, known-env) plus the built-in detectors. This is the set handed to `ProtectionEngine`.
 */
export const defaultRedactionPlugins: readonly RedactionPlugin[] = [
  dopplerPlugin,
  knownEnvPlugin,
  managedRegistryFilePlugin,
  secretShapesPlugin,
  piiPlugin,
];

/** A ficta plugin: a redaction plugin (engine-processed) or an agent integration (CLI-only). */
export type FictaPlugin = RedactionPlugin | AgentIntegrationPlugin;

/** The full built-in plugin set: the redaction plugins plus the agent integrations (CLI launch). */
export const defaultPlugins: readonly FictaPlugin[] = [...defaultRedactionPlugins, builtInAgentPlugin];

/**
 * Plugins core vouches for. Only these may contribute *enforced* registry exclusions (un-protection).
 * Identity-based so a fixture/external plugin cannot grant itself trust by name. Only redaction
 * plugins declare exclusions (Doppler/known-env), so the agent plugin need not be included.
 */
const TRUSTED_BUILTINS: ReadonlySet<FictaPluginBase> = new Set(defaultRedactionPlugins);

/** Keep only the redaction plugins (drop agent integrations, which the engine machinery ignores). */
function redactionOnly(plugins: readonly FictaPlugin[]): RedactionPlugin[] {
  return plugins.filter((plugin): plugin is RedactionPlugin => plugin.kind !== "agent-integration");
}

export function pluginConfigBindings(plugins: readonly FictaPlugin[] = defaultRedactionPlugins): ConfigBinding[] {
  return collectPluginConfigs(redactionOnly(plugins)).flatMap((config) => [...config.bindings]);
}

export function pluginConfigSections(plugins: readonly FictaPlugin[] = defaultRedactionPlugins): ConfigSection[] {
  return collectPluginConfigs(redactionOnly(plugins)).flatMap((config) => [...config.sections]);
}

export function pluginEnvDefaults(plugins: readonly FictaPlugin[] = defaultRedactionPlugins): Record<string, string> {
  const out: Record<string, string> = {};
  for (const config of collectPluginConfigs(redactionOnly(plugins))) Object.assign(out, config.envDefaults);
  return out;
}

export function registrySetupDefaults(
  ctx: RegistrySetupDiscoveryContext = { env: process.env },
  plugins: readonly FictaPlugin[] = defaultRedactionPlugins,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const setup of collectPluginSetups(redactionOnly(plugins)))
    Object.assign(out, setup.registryDefaults?.(ctx) ?? {});
  return out;
}

export function registrySetupSources(
  ctx: RegistrySetupDiscoveryContext = { env: process.env },
  plugins: readonly FictaPlugin[] = defaultRedactionPlugins,
): RegistrySetupSource[] {
  return collectPluginSetups(redactionOnly(plugins)).flatMap((setup) => [...setup.registrySources(ctx)]);
}

/**
 * Load exact registry values + build the effective registry policy for the built-in (or a supplied)
 * plugin set, enforcing only the trusted built-ins' exclusions. Agent integrations are ignored.
 * Settings (exclusion lists, detector enablement for discovery) come from this process's env.
 */
export function loadPluginRegistry(plugins: readonly FictaPlugin[] = defaultRedactionPlugins): PluginRegistrySnapshot {
  return loadPluginRegistryCore(redactionOnly(plugins), TRUSTED_BUILTINS, pluginRuntimeFromEnv());
}

export function loadRegistryValues(plugins: readonly FictaPlugin[] = defaultRedactionPlugins): ProtectedValue[] {
  return loadPluginRegistry(plugins).values;
}

/** Every registered agent integration, opt-in ones included whether or not they are turned on. */
export function allAgentIntegrations(plugins: readonly FictaPlugin[] = defaultPlugins): AgentIntegration[] {
  return plugins.flatMap((plugin) => (plugin.kind === "agent-integration" ? [...plugin.agents] : []));
}

/** True when an integration may be used: it is not opt-in, or the user turned it on. */
export function agentEnabled(agent: AgentIntegration, env: NodeJS.ProcessEnv = process.env): boolean {
  return agent.optIn === undefined || envFlag(env[agent.optIn.env]);
}

/** The agent integrations in use: opt-in ones only once the user turned them on. */
export function agentIntegrations(
  plugins: readonly FictaPlugin[] = defaultPlugins,
  env: NodeJS.ProcessEnv = process.env,
): AgentIntegration[] {
  return allAgentIntegrations(plugins).filter((agent) => agentEnabled(agent, env));
}

export function agentCommands(
  plugins: readonly FictaPlugin[] = defaultPlugins,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return agentIntegrations(plugins, env).map((agent) => agent.command);
}

/** Commands of every integration, for uninstalling shims left by one the user has since turned off. */
export function allAgentCommands(plugins: readonly FictaPlugin[] = defaultPlugins): string[] {
  return allAgentIntegrations(plugins).map((agent) => agent.command);
}

export function findAgentIntegration(
  command: string,
  plugins: readonly FictaPlugin[] = defaultPlugins,
): AgentIntegration | undefined {
  return agentIntegrations(plugins).find((agent) => agent.command === command);
}

export function resetPluginCachesForTests(): void {
  resetDopplerPluginCacheForTests();
  resetKnownEnvPluginCacheForTests();
  resetManagedRegistryFilePluginCacheForTests();
  resetPiiRecognizerStateForTests();
}

/**
 * Resolve a discovery to the `ProtectedValue.source` key its values carry, so per-source exclusion
 * counts (keyed by source) can be attributed back to a discovery line. The id/source naming is not
 * uniform across built-ins (Doppler's id is `doppler-cli/secrets-download` but its source is
 * `doppler`), so this small lookup is the single place that bridges the two.
 */
export function discoverySourceKey(discovery: PluginDiscovery): string | undefined {
  if (discovery.id.endsWith("/process-env")) return "process-env";
  if (discovery.id.endsWith("/env-file")) return "env-file";
  if (discovery.plugin === "managed-registry-file") return "managed-registry-file";
  if (discovery.plugin === "doppler-cli") return "doppler";
  return undefined;
}

/** Safe one-line summaries of registry-policy exclusions, for verbose reports. */
export function registryPolicyLines(
  policy: RegistryPolicy,
  indent = "  ",
  opts: { enforcedOnly?: boolean } = {},
): string[] {
  const rules = opts.enforcedOnly ? policy.exclusions.filter((rule) => rule.trusted) : policy.exclusions;
  if (rules.length === 0) return [];
  const out: string[] = [];
  for (const rule of rules) {
    const state = rule.trusted ? "enforced" : "declared, not enforced (untrusted plugin)";
    out.push(
      `${indent}${rule.trusted ? "✓" : "!"} ${rule.plugin}: ${rule.names.join(", ")} — ${rule.reason} [${state}]`,
    );
  }
  return out;
}

export function registryDiscoveryLines(
  discoveries: readonly PluginDiscovery[],
  indent = "  ",
  excludedBySource: Record<string, number> = {},
): string[] {
  if (discoveries.length === 0) return [`${indent}- no registry sources reported`];

  const out: string[] = [];
  for (const d of discoveries) {
    const count = d.valueCount === undefined ? "" : ` (${d.valueCount} ${plural(d.valueCount, "value")})`;
    const excluded = excludedBySource[discoverySourceKey(d) ?? ""] ?? 0;
    const excludedNote = excluded > 0 ? ` (${excluded} excluded by policy)` : "";
    const message = d.message ? ` — ${d.message}` : "";
    out.push(`${indent}${statusIcon(d.status)} ${d.label}${count}${excludedNote}${message}`);
    for (const detail of d.details?.slice(0, 6) ?? []) out.push(`${indent}    ${detail}`);
    if ((d.details?.length ?? 0) > 6) out.push(`${indent}    … ${(d.details?.length ?? 0) - 6} more`);
  }
  return out;
}

function statusIcon(status: PluginDiscoveryStatus): string {
  switch (status) {
    case "loaded":
      return "✓";
    case "active":
      return "✓";
    case "available":
      return "!";
    case "error":
      return "✗";
    case "disabled":
    case "not_found":
      return "-";
  }
}
