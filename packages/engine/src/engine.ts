import { createHash, createHmac } from "node:crypto";
import {
  type EngineConfig,
  type EngineConfigInput,
  DEFAULT_DESTROY_MARKER_PATTERN,
  destroyLabel,
  destroysAnything,
  type PluginRuntime,
  resolveEngineConfig,
} from "./config.js";
import { compareCategoryClaims } from "./detection-priority.js";
import { detectorFailClosed } from "./detection-policy.js";
import { noopWarnSink, type WarnSink } from "./diagnostics.js";
import { type EntityLinkAnchorIndex, entityLinkAnchorIndex, linkDetectedEntityClaims } from "./entity-linker.js";
import { expandEntities, expansionSpans } from "./expander.js";
import { BackgroundVaultWrites, KeyedScopePersistence } from "./keyed-vault.js";
import {
  type Entity,
  type EntityClaim,
  type EntityForm,
  mapJoinedOffsets,
  type Occurrence,
  type ResolvedOccurrence,
  resolveOccurrences,
  spliceResolvedOccurrences,
} from "./occurrence.js";
import { protectedValueExcludedBy } from "./plugins/policy.js";
import { defaultDetectors, loadPluginRegistry, type PluginRegistrySnapshot } from "./plugins/registry.js";
import type {
  DetectTextContext,
  FictaPluginBase,
  ProtectedValue,
  RedactionPlugin,
  RegistryPolicy,
} from "./plugins/types.js";
import {
  entityClaimsFromProtectionRecords,
  literalProtectionRecords,
  type ProtectionRecord,
  protectionRecordSurfaces,
} from "./protection.js";
import {
  type AmbiguousEntityLinkDiagnostic,
  type BodyRedactionContext,
  type BodyRedactionDetails,
  type ContentRedactionContext,
  type ContentRedactionDetails,
  DetectorUnavailableError,
  type EngineRegistryStatus,
  type ProtectionHit,
  type ProtectionTraceOccurrence,
  type ProtectionTraceValue,
  type RedactionEngine,
  RedactionInvariantError,
  type RequestScope,
  type RestoreOptions,
  type RestoreTextDetailedOptions,
  type RestoreTextDetails,
  type RestoreTraceDetails,
  type TextRedactionContext,
  type TextRedactionDetails,
} from "./redaction-engine.js";
import { entityFamilySurrogateStrategy, ephemeralSurrogateKey, surrogateStrategy } from "./surrogate.js";
import {
  type BodyLeaf,
  type ScopedVault,
  stripRestoreMarkers,
  type SurrogateTable,
  Vault,
  looksLikeCredentialMaterial,
  rawJsonBody,
  visitBodyLeaves,
} from "./vault.js";
import { isClaudeCodeUserId } from "./client-identifiers.js";
import { type Wire, wireOf } from "./wire.js";
import type { VaultStore } from "./vault-store.js";
import { bufferedRestoreAdapterFor, sseRestoreAdapterFor } from "./wire-restore.js";

export interface ProtectionEngineOptions {
  plugins?: readonly RedactionPlugin[];
  values?: readonly ProtectedValue[];
  /**
   * Plugins whose registry exclusions core should enforce (the un-protection fence). Defaults to the
   * engine's own plugin set — the caller of `new ProtectionEngine` curates that set (the proxy passes
   * the built-in `defaultRedactionPlugins`), so trusting it is equivalent to today's behaviour. The
   * fence against *external* plugins lives in the public `loadPluginRegistry` (see plugins/index.ts).
   */
  trusted?: ReadonlySet<FictaPluginBase>;
  /**
   * This engine's settings (surrogate key/style, detectors, fail-closed, restore policy, exclusions).
   * Omitted fields take their defaults; the engine never reads `process.env`. Fixed for the engine's
   * lifetime, so engines in one process can be configured independently.
   */
  config?: EngineConfigInput;
  /** Sink for values-free detector-domain warnings (e.g. a PII backend outage). Default: discard. */
  onWarn?: WarnSink;
  /**
   * Permit construction without `config.surrogate.key`, falling back to a random key generated once
   * per process. Surrogates minted under that key change on every restart, so anything persisted or
   * restored across processes breaks. Off by default: a library caller must pass a key. The ficta CLI
   * opts in, because it reports an ephemeral key at startup and can be told to refuse one.
   */
  allowEphemeralKey?: boolean;
  /**
   * Persist keyed scopes' value↔token mappings in this store (encrypted at rest), so another engine
   * process with the same surrogate key and scope key can restore them, and they survive restarts.
   * Only keyed scopes (`beginRequest(scopeKey)`) persist. The engine never closes the store: call
   * {@link ProtectionEngine.flushVault} and then the store's `close()` when done. Requires a stable
   * surrogate key, so it cannot be combined with `allowEphemeralKey` without `config.surrogate.key`.
   */
  vault?: VaultStore;
}

/**
 * Thrown by {@link ProtectionEngine} when no surrogate key is configured and none may be generated,
 * and by `createEngine` when `surrogateKey` is missing.
 */
export class MissingSurrogateKeyError extends Error {
  constructor(message?: string) {
    super(
      message ??
        "ProtectionEngine needs a surrogate key: pass config.surrogate.key (a stable, high-entropy secret of at " +
          "least 32 bytes), or set allowEphemeralKey: true to accept a random per-process key",
    );
    this.name = "MissingSurrogateKeyError";
  }
}

/** How long a keyed scope's detected PII may sit idle in memory before it is dropped. */
const KEYED_SCOPE_IDLE_TTL_MS = 30 * 60_000;
/** Upper bound on concurrently-retained keyed scopes (least-recently-used evicted first). */
const KEYED_SCOPE_MAX = 256;
/** Hard safety bounds for adversarial detector/expander output; invariant failures always block. */
const MAX_BODY_ENTITIES = 10_000;
const MAX_BODY_OCCURRENCES = 100_000;

/**
 * Persistent state for one scope key: the detected value↔surrogate layer shared by the key's
 * requests, that layer's value metadata, and hashes of body string-leaves every available detector
 * has already swept (so re-sent transcript prefixes are not re-detected each turn).
 */
interface KeyedScopeState {
  detected: SurrogateTable;
  registryDerived: SurrogateTable;
  metadata: Map<string, ProtectedValue[]>;
  tokenOnly: Set<string>;
  seenLeaves: Set<string>;
  lastUsedAt: number;
  /** Present when the engine has a persistent vault store. */
  persistence?: KeyedScopePersistence;
}

interface BodyDocument {
  readonly body: string;
  readonly leaves: readonly BodyLeaf[];
  /** `body` with rewritten leaves spliced in; every other byte is the original. */
  render(replacements: ReadonlyMap<number, string>): string;
}

interface DetectionPass {
  readonly complete: boolean;
  readonly values: readonly ProtectedValue[];
  /** Detectors that did not run to completion on this pass (fail-open outages or crashes). */
  readonly skipped: readonly string[];
}

interface BodyDetectedValue {
  readonly value: ProtectedValue;
  readonly leaves: readonly BodyLeaf[];
  /** Separator used to join `leaves` into the text this detection ran over (see detectBodyValues). */
  readonly separator: string;
}

/**
 * Separator for the structural ("all") detection view. A non-whitespace control character keeps
 * pattern detectors leaf-local: no `\s*`-crossing regex can capture an adjacent object key as the
 * "value" of the previous leaf (e.g. `output_config` after a numeric-valued `max_tokens`, whose
 * 64000 emits no leaf), and any candidate that does straddle the boundary carries the character
 * and is rejected by the secret-shape validator. The content view keeps "\n": NLP detector spans
 * are mapped back through mapJoinedOffsets assuming that exact historical join.
 */
const STRUCTURAL_LEAF_BOUNDARY = "\u0000";

interface BodyDetectionPass {
  readonly complete: boolean;
  readonly detections: readonly BodyDetectedValue[];
  /** Detectors that did not run to completion on this pass (fail-open outages or crashes). */
  readonly skipped: readonly string[];
}

/**
 * Security-critical orchestration layer and the built-in {@link RedactionEngine}. Plugins can only
 * add values; the vault does the actual replacement/restore/leak check. That keeps the core
 * invariant testable and plugin-agnostic.
 *
 * Registered secrets load once into a permanent vault shared by every request. Per-request detected
 * PII is isolated in a {@link ProtectionRequestScope} (see {@link beginRequest}): the proxy opens a
 * fresh scope per request so detected values are bounded and never restored across requests. The
 * engine's own redact/restore methods run against a single implicit default scope — the degenerate
 * "one process, one session" case (CLI agents, direct callers, tests).
 */
export class ProtectionEngine implements RedactionEngine {
  private readonly registryFingerprintKey: Buffer;
  private readonly optionRecords: readonly ProtectionRecord[];
  private registryFingerprint = "";
  private readonly plugins: readonly RedactionPlugin[];
  private readonly hasDetectors: boolean;
  private readonly vault: Vault;
  private readonly policy: RegistryPolicy;
  /** Metadata for permanent (registered) values only; detected-value metadata lives on each scope. */
  private readonly metadataByValue = new Map<string, ProtectedValue[]>();
  /** Resolver inputs retain logical registry identities while the vault continues to own flattened surfaces. */
  private readonly permanentClaims: EntityClaim[];
  /** Records active in this process. Deletions and modifications remain active until restart. */
  private readonly activeRegistryRecords = new Map<string, ProtectionRecord>();
  /** Persistent per-key scope state (detected layer + metadata + swept-content hashes), LRU-ordered. */
  private readonly keyedScopes = new Map<string, KeyedScopeState>();
  private defaultRequestScope?: ProtectionRequestScope;
  private readonly store?: VaultStore;
  private readonly vaultWrites: BackgroundVaultWrites;

  /** The trusted plugin set used at launch; kept so a live registry reload enforces the same fence. */
  private readonly trusted: ReadonlySet<FictaPluginBase>;
  /** Current registry-source snapshot; replaced by {@link reloadRegistryValues}. */
  private registrySnapshot: PluginRegistrySnapshot;
  /** This engine's resolved config + warn sink, handed to every plugin call. Stable for its lifetime. */
  private readonly runtime: PluginRuntime;

  /** The resolved config this engine runs with. */
  get config(): EngineConfig {
    return this.runtime.config;
  }

  /** Safe registry-source diagnostics (refreshed by {@link reloadRegistryValues}); never raw values. */
  get registryStatus(): EngineRegistryStatus {
    return {
      fingerprint: this.registryFingerprint,
      discoveries: this.registrySnapshot.discoveries,
      registryPolicy: this.registrySnapshot.registryPolicy,
      policyExcluded: this.registrySnapshot.policyExcluded,
      policyExcludedBySource: this.registrySnapshot.policyExcludedBySource,
    };
  }

  /** Number of values loaded at construction time from exact-registry plugins ("as of launch" — see
   *  {@link size} for the live count after any {@link reloadRegistryValues}). */
  readonly registrySize: number;

  constructor(opts: ProtectionEngineOptions = {}) {
    this.runtime = { config: resolveEngineConfig(opts.config), warn: opts.onWarn ?? noopWarnSink };
    if (!this.runtime.config.surrogate.key && !opts.allowEphemeralKey) throw new MissingSurrogateKeyError();
    // Tokens persisted under a per-process key could never be restored by another process.
    if (opts.vault && !this.runtime.config.surrogate.key) throw new MissingSurrogateKeyError();
    this.store = opts.vault;
    this.vaultWrites = new BackgroundVaultWrites(this.runtime.warn);
    this.plugins = opts.plugins ?? defaultDetectors;
    this.trusted = opts.trusted ?? new Set(this.plugins);
    this.registrySnapshot = loadPluginRegistry(this.plugins, this.trusted, this.runtime);
    // loadPluginRegistry already ran validatePluginBoundaries, so derive this directly rather than
    // calling pluginsHaveDetectors (which would re-validate every plugin).
    this.hasDetectors = this.plugins.some((plugin) => Boolean(plugin.detectText || plugin.detectBodyLeaves));
    this.policy = this.registrySnapshot.registryPolicy;
    // registry.values are already policy-filtered by loadPluginRegistry; caller-supplied opts.values
    // pass through the same enforced exclusions so every ingress into the vault is consistent.
    const admittedOptions = admit(opts.values ?? [], this.policy);
    const values = [...this.registrySnapshot.values, ...admittedOptions];
    for (const value of values) remember(this.metadataByValue, value);
    const optionRecords = literalProtectionRecords(admittedOptions, "registry");
    this.optionRecords = optionRecords;
    this.permanentClaims = entityClaimsFromProtectionRecords([...this.registrySnapshot.records, ...optionRecords]);
    for (const record of this.registrySnapshot.records) this.activeRegistryRecords.set(recordKey(record), record);
    this.registrySize = values.length;
    const { surrogate, restore, redactPaths } = this.runtime.config;
    const key = surrogate.key || ephemeralSurrogateKey();
    this.registryFingerprintKey = createHmac("sha256", key).update("ficta.registry-fingerprint.v1").digest();
    this.updateRegistryFingerprint();
    this.vault = new Vault(
      values,
      entityFamilySurrogateStrategy(surrogateStrategy({ style: surrogate.style, key }), key),
      {
        restoreIntoTools: restore.intoTools,
        restoreProse: restore.prose,
        redactPaths,
      },
    );
    applyRecordBoundaries(this.vault, this.registrySnapshot.records);
  }

  /**
   * Re-run the registry-source plugins and register any NEW values into the shared permanent vault —
   * the live-registry path (a caller publishes → managed registry file → reload endpoint).
   * Values arrive already policy-filtered by {@link loadPluginRegistry} (the same enforced-exclusion
   * seam as launch, under the same trusted set). New values are immediately protected: `size` /
   * `protecting` are live, every subsequent `beginRequest` scope (keyed scopes included) stacks over
   * this vault, and the entity expander reads the shared metadata map per request.
   *
   * DELETIONS ARE INTENTIONALLY NOT PROCESSED: the vault has no delete, and removing a value
   * mid-process would break restore of surrogates already sitting in transcripts. A value removed
   * from the registry file keeps redacting (privacy-favoring over-redaction) until process restart.
   *
   * Callers that want a file edit picked up must bust the source plugin's cache first (see
   * `resetManagedRegistryFilePluginCache`); the stat-based cache key covers ordinary edits.
   */
  reloadRegistryValues(): { added: number; total: number; restartRequired: boolean } {
    const snapshot = loadPluginRegistry(this.plugins, this.trusted, this.runtime);
    const nextByKey = new Map(snapshot.records.map((record) => [recordKey(record), record]));
    let restartRequired = false;
    for (const [key, active] of this.activeRegistryRecords) {
      const next = nextByKey.get(key);
      if (!next || recordFingerprint(next) !== recordFingerprint(active)) restartRequired = true;
    }

    const newRecords = snapshot.records.filter((record) => !this.activeRegistryRecords.has(recordKey(record)));
    const fresh = newRecords.flatMap(protectionRecordSurfaces);
    for (const value of fresh) remember(this.metadataByValue, value);
    const added = this.vault.register(fresh);
    this.permanentClaims.push(...entityClaimsFromProtectionRecords(newRecords));
    for (const record of newRecords) this.activeRegistryRecords.set(recordKey(record), record);
    applyRecordBoundaries(this.vault, [...this.activeRegistryRecords.values()]);
    this.updateRegistryFingerprint();
    this.registrySnapshot = snapshot; // discovery/policyExcluded lines in /__ficta/status reflect the reload
    return { added, total: this.vault.size, restartRequired };
  }

  private updateRegistryFingerprint(): void {
    const records = [...this.activeRegistryRecords.values(), ...this.optionRecords]
      .map((record) => [recordKey(record), recordFingerprint(record)])
      .sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
    this.registryFingerprint = createHmac("sha256", this.registryFingerprintKey)
      .update(JSON.stringify(records))
      .digest("hex");
  }

  get size(): number {
    return this.vault.size;
  }

  /** True when this engine may transform outbound data (has values or a detector is present). */
  get enabled(): boolean {
    return this.size > 0 || this.hasDetectors;
  }

  /**
   * True when protection is actually *configured* — registered values, or a detector reporting
   * itself active via `discover()`. Unlike `enabled` (true whenever a detector is merely present),
   * this is false during pure passthrough (no values, detector disabled), so the banner and request
   * path don't claim to redact when nothing is protected.
   */
  get protecting(): boolean {
    if (this.size > 0) return true;
    const inactive = new Set(["disabled", "not_found", "error"]);
    for (const plugin of this.plugins) {
      if (!plugin.detectText) continue;
      const discoveries = this.registrySnapshot.discoveries.filter((discovery) => discovery.plugin === plugin.name);
      // A detector counts as active unless its own discovery explicitly reports it inactive.
      if (discoveries.length === 0 || discoveries.some((discovery) => !inactive.has(discovery.status))) return true;
    }
    return false;
  }

  /**
   * Open a request-scoped view. Without a `scopeKey` the scope is an in-memory ephemeral layer over
   * the shared permanent vault, discarded when the caller drops it (the CLI/agent default).
   *
   * With a `scopeKey` (e.g. the web app's server-derived `org:thread` pair) the scope's detected
   * layer persists across that key's requests: a value detected on turn 1 stays redacted on turn 3
   * even if the detector misses it there, and detection can skip content it already swept (see
   * {@link ProtectionRequestScope.redactBodyDetailed}). Keys must be derived by a trusted caller —
   * the engine treats the key itself as the isolation boundary, exactly like the per-request case:
   * different keys can never restore each other's values. Keyed state holds raw detected PII in
   * memory beyond a single request, so it is bounded by an idle TTL and an LRU cap; eviction only
   * costs re-detection (deterministic surrogates re-mint identically), never a broken restore of a
   * future request.
   */
  beginRequest(scopeKey?: string): RequestScope {
    if (!scopeKey) {
      return new ProtectionRequestScope(
        this.plugins,
        this.runtime,
        this.policy,
        this.metadataByValue,
        this.permanentClaims,
        this.vault.beginScope(),
        undefined,
        undefined,
        undefined,
        false,
        undefined,
      );
    }
    const state = this.keyedScopeState(scopeKey);
    return new ProtectionRequestScope(
      this.plugins,
      this.runtime,
      this.policy,
      this.metadataByValue,
      this.permanentClaims,
      this.vault.beginScope(state.detected, state.registryDerived, scopeKey),
      state.metadata,
      state.seenLeaves,
      state.tokenOnly,
      true,
      identifierHash(scopeKey),
      undefined,
      state.persistence,
    );
  }

  /**
   * Wait for background vault writes (last-used updates recorded by restores) to finish. Call before
   * closing the vault store. Redaction never leaves a write behind: it awaits its own appends.
   */
  flushVault(): Promise<void> {
    return this.vaultWrites.flush();
  }

  private keyedScopeState(key: string): KeyedScopeState {
    const now = Date.now();
    // Expire idle state before a returning key can refresh its timestamp.
    this.evictKeyedScopes(now);
    const existing = this.keyedScopes.get(key);
    if (existing) this.keyedScopes.delete(key); // re-insert below so map order stays least-recently-used-first
    const state = existing ?? this.newKeyedScopeState(key, now);
    state.lastUsedAt = now;
    this.keyedScopes.set(key, state);
    this.evictKeyedScopes(now);
    return state;
  }

  private newKeyedScopeState(key: string, now: number): KeyedScopeState {
    const state: KeyedScopeState = {
      detected: this.vault.newDetectedLayer(),
      registryDerived: this.vault.newRegistryDerivedLayer(),
      metadata: new Map<string, ProtectedValue[]>(),
      tokenOnly: new Set<string>(),
      seenLeaves: new Set<string>(),
      lastUsedAt: now,
    };
    if (this.store) {
      state.persistence = new KeyedScopePersistence(this.store, key, state, this.vaultWrites, this.runtime.warn);
    }
    return state;
  }

  /** Drop idle keyed scopes and enforce the LRU cap. Map order is LRU because touches re-insert. */
  private evictKeyedScopes(now: number): void {
    for (const [key, state] of this.keyedScopes) {
      const expired = now - state.lastUsedAt > KEYED_SCOPE_IDLE_TTL_MS;
      if (!expired && this.keyedScopes.size <= KEYED_SCOPE_MAX) break;
      this.keyedScopes.delete(key);
    }
  }

  // The engine's own redact/restore surface operates on a single implicit default scope — the
  // degenerate "one process, one session" case (CLI agents, direct callers, tests). The proxy does
  // NOT use these; it opens a fresh scope per request via beginRequest() for isolation.
  private get defaultScope(): ProtectionRequestScope {
    if (!this.defaultRequestScope) {
      this.defaultRequestScope = new ProtectionRequestScope(
        this.plugins,
        this.runtime,
        this.policy,
        this.metadataByValue,
        this.permanentClaims,
        this.vault.beginScope(),
      );
    }
    return this.defaultRequestScope;
  }

  redactBodyDetailed(body: string, ctx: BodyRedactionContext = {}): Promise<BodyRedactionDetails> {
    return this.defaultScope.redactBodyDetailed(body, ctx);
  }

  redactTextDetailed(text: string, ctx: TextRedactionContext = {}): Promise<TextRedactionDetails> {
    return this.defaultScope.redactTextDetailed(text, ctx);
  }

  redactContentDetailed(text: string, ctx: ContentRedactionContext = {}): Promise<ContentRedactionDetails> {
    return this.defaultScope.redactContentDetailed(text, ctx);
  }

  /** Conservative raw-value membership check for deciding whether derived metadata is safe to log. */
  containsProtectedValue(text: string): boolean {
    return this.defaultScope.containsProtectedValue(text);
  }

  restoreText(text: string, opts?: RestoreOptions): string {
    return this.defaultScope.restoreText(text, opts);
  }

  restoreTextDetailed(text: string, opts?: RestoreTextDetailedOptions): RestoreTextDetails {
    return this.defaultScope.restoreTextDetailed(text, opts);
  }

  restoreJson(body: string, wire?: Wire, opts?: RestoreOptions): string {
    return this.defaultScope.restoreJson(body, wire, opts);
  }

  restoreStream(opts?: RestoreOptions): TransformStream<Uint8Array, Uint8Array> {
    return this.defaultScope.restoreStream(opts);
  }

  restoreEventStream(wire: Wire, opts?: RestoreOptions): TransformStream<Uint8Array, Uint8Array> {
    return this.defaultScope.restoreEventStream(wire, opts);
  }
}

/**
 * One request's worth of redaction. Detection performed through it registers into the scope's
 * ephemeral vault layer and a scope-local metadata map, so nothing detected here mutates the shared
 * permanent vault or engine metadata. Restore and the `containsProtectedValue` check consult the
 * detected layer first, then the permanent one. When the scope is dropped at request end its detected
 * PII is garbage-collected and can never be restored into a later request's response.
 */
class ProtectionRequestScope implements RequestScope {
  private registryLinkingCache?: {
    permanentClaimsLength: number;
    registryClaims: EntityClaim[];
    anchorIndex: EntityLinkAnchorIndex;
    activeEntities: ReadonlyMap<string, Entity>;
  };
  /**
   * Memo for {@link safeMetadataField}: label → contains a protected value. Hit metadata repeats the same few
   * labels across thousands of detected values, and each check scans every known value. Cleared at
   * the start of each details build (after that request's registrations), so it never outlives the
   * value set it was computed against.
   */
  private readonly safeFieldMemo = new Map<string, boolean>();

  constructor(
    private readonly plugins: readonly RedactionPlugin[],
    private readonly runtime: PluginRuntime,
    private readonly policy: RegistryPolicy,
    private readonly permanentMetadata: ReadonlyMap<string, ProtectedValue[]>,
    private readonly permanentClaims: readonly EntityClaim[],
    private readonly vault: ScopedVault,
    private readonly detectedMetadata: Map<string, ProtectedValue[]> = new Map(),
    /** Present only for keyed scopes: leaf hashes already swept by every available detector. */
    private readonly seenLeaves?: Set<string>,
    /** Resolver-clipped surfaces retain restore metadata but never become future entity candidates. */
    private readonly tokenOnly = new Set<string>(),
    /** Entity families require the trusted context supplied only by keyed request scopes. */
    private readonly hasTrustedEntityContext = false,
    /** One-way correlation boundary for values-free local ambiguity diagnostics. */
    private readonly protectionContextHash?: string,
    /** Explicit caller selections are re-seeded per request, never retained by a keyed scope. */
    private readonly userProtectedMetadata: Map<string, ProtectedValue[]> = new Map(),
    /** Present for keyed scopes of an engine with a persistent vault store. */
    private readonly persistence?: KeyedScopePersistence,
  ) {}

  async hydrate(opts: { refresh?: boolean } = {}): Promise<void> {
    await this.persistence?.hydrate(opts.refresh);
  }

  async prepareRestore(text: string): Promise<number> {
    if (!this.persistence) return 0;
    await this.persistence.hydrate();
    return this.persistence.hydrateTokens(this.vault.unmappedSurrogatesIn(text));
  }

  registerProtectedValues(values: readonly ProtectedValue[]): void {
    let changed = false;
    for (const candidate of values) {
      const value = candidate.value.trim();
      if (!value) continue;
      const protectedValue: ProtectedValue = {
        name: candidate.name || "USER_SELECTED",
        value,
        source: candidate.source || "user-selected",
        plugin: candidate.plugin,
        kind: candidate.kind ?? "custom",
        confidence: candidate.confidence ?? "exact",
      };
      remember(this.userProtectedMetadata, protectedValue);
      this.vault.registerUserProtectedSurface(protectedValue, true);
      changed = true;
    }
    if (changed) this.registryLinkingCache = undefined;
  }

  async redactBodyDetailed(body: string, ctx: BodyRedactionContext = {}): Promise<BodyRedactionDetails> {
    return this.redactBodyOccurrences(bodyDocument(body), ctx);
  }

  async redactContentDetailed(text: string, ctx: ContentRedactionContext = {}): Promise<ContentRedactionDetails> {
    // A plain string is one raw content leaf: never parsed as JSON (so "42" or `{"a":1}` stay text),
    // and run through the body pipeline so NER detectors see it as content (surface "body").
    const { body, ...details } = await this.redactBodyOccurrences(rawDocument(text), ctx);
    return { ...details, text: body };
  }

  private async redactBodyOccurrences(
    document: BodyDocument,
    ctx: BodyRedactionContext,
  ): Promise<BodyRedactionDetails> {
    const { traceValues, traceOccurrences, ...detectCtx } = ctx;
    await this.persistence?.hydrate();
    const seen = this.seenLeaves;
    const hashes = seen ? document.leaves.map((leaf) => leafHash(leaf.text)) : [];
    const wire = wireOf(ctx.path ?? "");
    const freshLeaves = (seen ? document.leaves.filter((_, i) => !seen.has(hashes[i] ?? "")) : document.leaves).filter(
      (leaf) => !isClientIdentifierLeaf(leaf, wire),
    );
    const freshContentLeaves = freshLeaves.filter((leaf) => leaf.kind !== "key");
    const structuralLeaves = document.leaves.filter((leaf) => !isClientIdentifierLeaf(leaf, wire));
    const detection = await this.detectBodyValues(freshContentLeaves, freshLeaves, structuralLeaves, {
      ...detectCtx,
      surface: "body",
      runtime: this.runtime,
    });

    // Values this scope already holds a token for (from an earlier request, another profile, or the
    // store). They keep that token: destroying one now would remove nothing the vault does not hold.
    const held = new Set(this.detectedMetadata.keys());
    const linking = this.registryLinkingState();
    const { anchorIndex } = linking;
    const retained = this.retainedClaims(linking.registryClaims, linking.activeEntities);
    const registryClaims = retained.registryClaims;
    const detectedByValue = retained.literals;
    for (const { value } of detection.detections) {
      // A value detected under several categories is destroyed if any of them is a destroy category
      // (the irreversible disposition is the one that cannot leak a restorable mapping); otherwise
      // `detection.entityPriority` decides, and only then the later detector.
      const current = detectedByValue.get(value.value);
      if (current && compareCategoryClaims(current, value, this.runtime.config) < 0) continue;
      detectedByValue.set(value.value, value);
    }
    const detectedClaims = linkDetectedEntityClaims(
      anchorIndex,
      claimsFromValues([...detectedByValue.values()], "detected").map((claim) =>
        retained.wordBounded.has(claim.meta.value)
          ? { ...claim, entity: { ...claim.entity, canonicalBoundary: "token" as const } }
          : claim,
      ),
    );
    const detectedClaimByValue = new Map(detectedClaims.map((claim) => [claim.meta.value, claim]));

    const occurrences: Occurrence[] = [];
    for (const { value, leaves: detectedLeaves, separator } of detection.detections) {
      const claim = detectedClaimByValue.get(value.value);
      if (!claim) continue;
      const detectedText = detectedLeaves.map((leaf) => leaf.text).join(separator);
      const detectedTexts = detectedLeaves.map((leaf) => leaf.text);
      const detectedIndices = detectedLeaves.map((leaf) => leaf.index);
      let validSpans = value.spans !== undefined && value.spans.length > 0;
      if (validSpans) {
        for (const span of value.spans ?? []) {
          if (
            !Number.isSafeInteger(span.start) ||
            !Number.isSafeInteger(span.end) ||
            span.start < 0 ||
            span.end <= span.start ||
            span.end > detectedText.length
          ) {
            validSpans = false;
            break;
          }
          occurrences.push(
            ...mapJoinedOffsets(detectedTexts, detectedIndices, {
              start: span.start,
              end: span.end,
              origin: "detector",
              ...claim,
            }),
          );
        }
      }
      if (!validSpans) occurrences.push(...exactDetectorOccurrences(detectedLeaves, value.value, claim));
    }

    const allClaims = [...registryClaims, ...retained.entities, ...detectedClaims];
    if (allClaims.length > MAX_BODY_ENTITIES) throw new RedactionInvariantError("body entity limit exceeded");
    occurrences.push(
      ...expandEntities(
        // Gemini's opaque leaves (envelope ids, thought signatures) are not rewritten at all: a short
        // value found elsewhere can occur in a base64 signature by chance, and an edited signature or
        // id breaks the request. A registered value there still fails the leak gate below.
        document.leaves.map((leaf) => (wire === "gemini" && isGeminiOpaqueLeaf(leaf) ? "" : leaf.text)),
        allClaims,
      ),
    );
    if (occurrences.length > MAX_BODY_OCCURRENCES) {
      throw new RedactionInvariantError("body occurrence limit exceeded");
    }
    const admissible = this.outsideDestroyMarkers(document, occurrences).filter((occurrence) => {
      const leaf = document.leaves[occurrence.leaf];
      return leaf !== undefined && this.vault.isRedactableRange(leaf.text, occurrence.start, occurrence.end);
    });
    const resolved = resolveOccurrences(admissible);
    if (resolved.length > MAX_BODY_OCCURRENCES) {
      throw new RedactionInvariantError("resolved body occurrence limit exceeded");
    }
    const ambiguityDiagnostics = resolvedAmbiguityDiagnostics(admissible, resolved, this.protectionContextHash);

    for (const { value } of detection.detections) {
      // Destroyed values never enter scope metadata: nothing retained could map back to them.
      const chosen = detectedByValue.get(value.value) ?? value;
      if (this.destroyLabelFor(chosen) === undefined) remember(this.detectedMetadata, chosen);
    }
    const replacements = new Map<number, string>();
    const owners = new Map<string, EntityClaim>();
    const destroyedOwners = new Map<string, EntityClaim>();
    const destroyedLeaves = new Set<number>();
    const renderedSurrogates = new Map<string, string>();
    const found = new Set<string>();
    const resolvedTrace: ProtectionTraceOccurrence[] = [];
    const matchSurfaces = new Set(
      resolved.filter((occurrence) => !occurrence.clipped).map((occurrence) => occurrence.surface),
    );
    for (const [leafIndex, claims] of groupResolvedByLeaf(resolved)) {
      const leaf = document.leaves[leafIndex];
      if (!leaf) continue;
      const rewritten = spliceResolvedOccurrences(leaf.text, claims, (occurrence) => {
        const marker = this.destroyMarkerFor(occurrence, held);
        if (marker !== undefined) {
          // Irreversible: no vault registration, no metadata, no surrogate. Only the marker survives.
          if (!destroyedOwners.has(occurrence.surface)) {
            destroyedOwners.set(occurrence.surface, {
              entity: occurrence.entity,
              meta: occurrence.meta,
              mention: occurrence.mention,
            });
          }
          destroyedLeaves.add(occurrence.leaf);
          if (traceOccurrences) {
            resolvedTrace.push({
              ...this.hitFromProtectedValue(occurrence.meta),
              disposition: "destroy",
              leaf: occurrence.leaf,
              start: occurrence.start,
              end: occurrence.end,
              surrogate: marker,
              origin: "detected",
            });
          }
          return marker;
        }
        const surface = {
          ...occurrence.meta,
          value: occurrence.surface,
          wordBounded: occurrenceWordBounded(occurrence),
        };
        const userProtected = this.userProtectedMetadata.has(occurrence.entity.canonical);
        const token =
          this.hasTrustedEntityContext &&
          !userProtected &&
          occurrence.entity.protectionKind === "entity" &&
          occurrence.entity.entityType
            ? this.vault.registerResolvedEntitySurface(
                {
                  ...surface,
                  entityId: occurrence.entity.id,
                  entityType: occurrence.entity.entityType,
                },
                occurrence.mention.resolverAuthority,
                matchSurfaces.has(occurrence.surface),
              )
            : userProtected
              ? this.vault.registerUserProtectedSurface(surface, matchSurfaces.has(occurrence.surface))
              : this.vault.registerResolvedSurface(
                  surface,
                  occurrence.mention.resolverAuthority,
                  matchSurfaces.has(occurrence.surface),
                );
        if (traceOccurrences) {
          resolvedTrace.push({
            ...this.hitFromProtectedValue(occurrence.meta),
            leaf: occurrence.leaf,
            start: occurrence.start,
            end: occurrence.end,
            surrogate: token,
            origin: userProtected
              ? "user"
              : occurrence.mention.resolverAuthority === "registry"
                ? "registry"
                : "detected",
          });
        }
        renderedSurrogates.set(occurrence.surface, token);
        found.add(occurrence.surface);
        const owner = owners.get(occurrence.surface);
        const occurrenceClaim: EntityClaim = {
          entity: occurrence.entity,
          meta: occurrence.meta,
          mention: occurrence.mention,
        };
        if (!owner || occurrence.mention.resolverAuthority === "registry") {
          owners.set(occurrence.surface, occurrenceClaim);
        }
        if (!userProtected) {
          remember(this.detectedMetadata, { ...occurrence.meta, value: occurrence.surface });
          if (matchSurfaces.has(occurrence.surface)) this.tokenOnly.delete(occurrence.surface);
          else this.tokenOnly.add(occurrence.surface);
        }
        return token;
      });
      if (rewritten !== leaf.text) replacements.set(leafIndex, rewritten);
    }

    // A keyed scope skips re-detecting leaves it has swept, relying on retained metadata to re-redact
    // them. Destroyed values are deliberately not retained, so a leaf that held one must be detected
    // again whenever it is re-sent (otherwise the raw value would pass through on the next turn).
    if (seen && detection.complete) {
      document.leaves.forEach((leaf, i) => {
        const hash = hashes[i];
        // An exempted leaf was never scanned, so its text must not count as screened for later leaves.
        if (hash !== undefined && !destroyedLeaves.has(leaf.index) && !isClientIdentifierLeaf(leaf, wire))
          seen.add(hash);
      });
    }

    const redactedBody = renderBodyDocument(document, replacements);
    this.safeFieldMemo.clear(); // every registration for this request is done; hit labels are checked below
    // Opaque Gemini fields (agy's ids, Google's thought signatures) are never rewritten, so the leak
    // gate is their only protection and it scans them without the path exception. One exception: the
    // top-level `project` is the account's Google Cloud project ID, which Google issued or already
    // holds. A registered plain value there (a GOOGLE_CLOUD_PROJECT in the environment) leaks nothing
    // and would block every request, so only a credential-shaped value blocks it. Every other opaque
    // field, and the entity-policy backstop, still sees every registered value.
    const opaqueLeaves = wire === "gemini" ? document.leaves.filter(isGeminiOpaqueLeaf) : [];
    const projectLeaves = opaqueLeaves.filter((leaf) => leaf.path.length === 1 && leaf.path[0] === "project");
    const scannedBody =
      projectLeaves.length === 0
        ? redactedBody
        : renderBodyDocument(
            document,
            new Map([...replacements, ...projectLeaves.map((leaf) => [leaf.index, ""] as const)]),
          );
    const leakValues = this.vault.leakValues(scannedBody);
    const leakValueSet = new Set(leakValues);
    for (const leaf of opaqueLeaves) {
      const isProject = projectLeaves.includes(leaf);
      for (const value of this.vault.leakValues(leaf.text, false)) {
        if (leakValueSet.has(value) || (isProject && !looksLikeCredentialMaterial(value))) continue;
        leakValueSet.add(value);
        leakValues.push(value);
      }
    }
    const leakOwners = entityOwners(allClaims);
    // The string catalog catches exact known surfaces. Re-scan the already-redacted body against
    // logical entity policy as an independent backstop for case/whitespace variants that were not
    // admitted to the catalog because downstream resolution/catalog registration missed them.
    const entityLeaks = entityPolicyLeakOwners(scannedBody, allClaims, this.vault);
    // Opaque fields (except `project`, above) get the backstop without the path exception too: a case
    // variant of an entity inside `/srv/ACME/run` in a sessionId is never rewritten.
    for (const leaf of opaqueLeaves) {
      if (projectLeaves.includes(leaf)) continue;
      for (const [surface, owner] of entityPolicyLeakOwners(JSON.stringify(leaf.text), allClaims, this.vault, false)) {
        preferOwner(entityLeaks, surface, owner);
      }
    }
    for (const [surface, owner] of entityLeaks) {
      if (!leakValueSet.has(surface)) {
        leakValueSet.add(surface);
        leakValues.push(surface);
      }
      preferOwner(leakOwners, surface, owner);
    }
    const destroyedHits = [...destroyedOwners.values()].map((claim) => this.destroyedHit(claim.meta));
    const details: BodyRedactionDetails = {
      body: redactedBody,
      count: new Set([...found, ...destroyedOwners.keys()]).size,
      leaks: leakValues.length,
      hits: [...this.hitsForEntities([...owners.values()]), ...destroyedHits],
      leakHits: this.hitsForOwnedValues(leakValues, leakOwners),
      ambiguousEntityLinks: ambiguityDiagnostics.length,
    };
    if (destroyedOwners.size > 0) details.destroyed = destroyedOwners.size;
    if (detection.skipped.length > 0) details.skippedDetectors = [...detection.skipped];
    if (traceValues) {
      if (found.size > 0) details.traceValues = this.traceValuesForOwnedValues(found, owners, renderedSurrogates);
      if (leakValues.length > 0) details.traceLeakValues = this.traceValuesForOwnedValues(leakValues, leakOwners);
    }
    if (traceOccurrences && resolvedTrace.length > 0) {
      details.traceOccurrences = resolvedTrace.sort((a, b) => a.leaf - b.leaf || a.start - b.start || b.end - a.end);
    }
    if (traceValues && ambiguityDiagnostics.length > 0) {
      details.traceAmbiguousEntityLinks = ambiguityDiagnostics;
    }
    // Save new mappings before the caller can send their tokens anywhere a later process must restore.
    await this.persistence?.persist(found, this.vault.surrogatesIn(redactedBody));
    return details;
  }

  private registryLinkingState(): {
    registryClaims: readonly EntityClaim[];
    anchorIndex: EntityLinkAnchorIndex;
    activeEntities: ReadonlyMap<string, Entity>;
  } {
    const cached = this.registryLinkingCache;
    if (cached && cached.permanentClaimsLength === this.permanentClaims.length) return cached;
    const registryClaims = [...this.permanentClaims, ...claimsFromMetadata(this.userProtectedMetadata, "registry")];
    const refreshed = {
      permanentClaimsLength: this.permanentClaims.length,
      registryClaims,
      anchorIndex: entityLinkAnchorIndex(registryClaims),
      activeEntities: new Map(
        registryClaims
          .filter((claim) => claim.entity.protectionKind === "entity")
          .map((claim) => [claim.entity.id, claim.entity] as const),
      ),
    };
    this.registryLinkingCache = refreshed;
    return refreshed;
  }

  /**
   * Claims for the values this scope already holds (re-applied even where no detector finds them).
   * Each keeps the matching policy it was admitted with: a word-bounded surface stays word-bounded.
   * A surface rendered for a registered entity keeps that entity's linked token: while the entity is
   * still registered its own claim covers the surface, and once it is gone (a mapping hydrated from
   * the store after the entry left the registry) its retained surfaces are regrouped under its id.
   */
  private retainedClaims(
    registryClaims: readonly EntityClaim[],
    activeEntities: ReadonlyMap<string, Entity>,
  ): {
    literals: Map<string, ProtectedValue>;
    wordBounded: Set<string>;
    registryClaims: readonly EntityClaim[];
    entities: EntityClaim[];
  } {
    const literals = new Map<string, ProtectedValue>();
    const wordBounded = new Set<string>();
    const extraForms = new Map<string, EntityForm[]>();
    const removed = new Map<
      string,
      { entityType: "organization" | "person"; surfaces: { meta: ProtectedValue; wordBounded: boolean }[] }
    >();
    for (const [value, metas] of this.detectedMetadata) {
      if (this.tokenOnly.has(value)) continue;
      const meta = metas[0];
      if (!meta) continue;
      const surface = this.vault.retainedSurface(value);
      const owners = new Set(surface.registryEntities.map((mapping) => mapping.entityId));
      const [mapping] = surface.registryEntities;
      if (owners.size === 1 && mapping) {
        const active = activeEntities.get(mapping.entityId);
        if (active) {
          // Still registered: its own claim matches the surface, unless the registry stopped listing
          // it (a form that became ambiguous, say). Then it stays linked in this scope as an extra form.
          if (!claimsSurface(active, value)) {
            const forms = extraForms.get(mapping.entityId) ?? [];
            forms.push({ value, boundary: surface.wordBounded ? "token" : "substring" });
            extraForms.set(mapping.entityId, forms);
          }
          continue;
        }
        const group = removed.get(mapping.entityId) ?? { entityType: mapping.entityType, surfaces: [] };
        group.surfaces.push({ meta: { ...meta, value }, wordBounded: surface.wordBounded });
        removed.set(mapping.entityId, group);
        continue;
      }
      literals.set(value, meta);
      if (surface.wordBounded) wordBounded.add(value);
    }
    const entities: EntityClaim[] = [];
    for (const [id, group] of removed) {
      // The longest surface stands in as canonical; every surface keeps its own boundary.
      const [canonical, ...forms] = group.surfaces.sort(
        (a, b) => b.meta.value.length - a.meta.value.length || a.meta.value.localeCompare(b.meta.value),
      );
      if (!canonical) continue;
      entities.push({
        entity: {
          id,
          protectionKind: "entity",
          provenance: "registry",
          entityType: group.entityType,
          canonical: canonical.meta.value,
          canonicalBoundary: canonical.wordBounded ? "token" : "substring",
          forms: forms.map((form) => ({ value: form.meta.value, boundary: form.wordBounded ? "token" : "substring" })),
        },
        meta: canonical.meta,
        mention: {
          detectionSource: "registry",
          detectionConfidence: "exact",
          linkSource: "explicit_form",
          linkConfidence: "exact",
          resolverAuthority: "registry",
          protectionEligible: true,
        },
      });
    }
    const withExtras =
      extraForms.size === 0
        ? registryClaims
        : registryClaims.map((claim) => {
            const extra = claim.entity.protectionKind === "entity" ? extraForms.get(claim.entity.id) : undefined;
            return extra ? { ...claim, entity: { ...claim.entity, forms: [...claim.entity.forms, ...extra] } } : claim;
          });
    return { literals, wordBounded, registryClaims: withExtras, entities };
  }

  async redactTextDetailed(text: string, ctx: TextRedactionContext = {}): Promise<TextRedactionDetails> {
    // preservePaths defaults true (the query surface keeps real paths like redirect_uri intact); the
    // proxy passes false for headers so a secret inside a slash-path is redacted, not preserved.
    const { surface = "header", preservePaths = true, traceValues, ...rest } = ctx;
    await this.persistence?.hydrate();
    const detection = await this.detectValues(text, { ...rest, surface, runtime: this.runtime });
    const destroy: ProtectedValue[] = [];
    const reversible: ProtectedValue[] = [];
    for (const value of detection.values) {
      // An exact registered or caller-selected value keeps its surrogate (registered wins), and so does
      // a value this scope already holds a token for.
      const registered =
        this.permanentMetadata.has(value.value) ||
        this.userProtectedMetadata.has(value.value) ||
        this.detectedMetadata.has(value.value);
      (!registered && this.destroyLabelFor(value) !== undefined ? destroy : reversible).push(value);
    }
    const destroyedValues = new Set(destroy.map((value) => value.value));
    // The vault keeps the first category it sees for a value, so register in priority order.
    reversible.sort((a, b) => compareCategoryClaims(a, b, this.runtime.config));
    // A registry or caller-selected value already has its token; registering it again here would
    // relabel it `detected` (and persist that relabel in a keyed scope).
    const fresh = reversible.filter(
      (value) => !destroyedValues.has(value.value) && !this.vault.heldWithRegistryAuthority(value.value),
    );
    for (const value of fresh) {
      remember(this.detectedMetadata, value);
      this.vault.register([value]);
    }
    // Destroy first, so a destroyed value is replaced whole even if a shorter reversible value sits
    // inside it; the vault then replaces registered and reversible values in what remains.
    const destroyed = this.destroyInText(text, destroy, preservePaths);
    const redacted = this.vault.redactTextDetailed(destroyed.text, preservePaths);
    this.safeFieldMemo.clear(); // detection registered above; hit labels are checked below
    const leakValues = this.vault.leakValues(redacted.text, preservePaths);
    const details: TextRedactionDetails = {
      text: redacted.text,
      count: redacted.count + destroyed.metas.length,
      leaks: leakValues.length,
      hits: [...this.hitsFor(redacted.values), ...destroyed.metas.map((meta) => this.destroyedHit(meta))],
      leakHits: this.hitsFor(leakValues),
    };
    if (destroyed.metas.length > 0) details.destroyed = destroyed.metas.length;
    const skippedDetectors = [...detection.skipped];
    if (skippedDetectors.length > 0) details.skippedDetectors = skippedDetectors;
    if (traceValues) {
      if (redacted.values.length > 0) details.traceValues = this.traceValuesFor(redacted.values);
      if (leakValues.length > 0) details.traceLeakValues = this.traceValuesFor(leakValues);
    }
    await this.persistence?.persist(
      fresh.map((value) => value.value),
      this.vault.surrogatesIn(redacted.text),
    );
    return details;
  }

  // Upstream text enters restore here (buffered) or in the vault's stream decoders, so model-written
  // restore markers are neutralized at these boundaries only — the vault re-scans its own marked output.
  restoreText(text: string, opts?: RestoreOptions): string {
    this.noteRestoreUse(text);
    return this.vault.restoreText(stripRestoreMarkers(text, opts?.markers), opts);
  }

  restoreTextDetailed(text: string, opts?: RestoreTextDetailedOptions): RestoreTextDetails {
    this.noteRestoreUse(text);
    return this.vault.restoreTextDetailed(stripRestoreMarkers(text, opts?.markers), opts);
  }

  restoreJson(body: string, wire: Wire = "unknown", opts?: RestoreOptions): string {
    this.noteRestoreUse(body);
    return this.vault.restoreJson(
      stripRestoreMarkers(body, opts?.markers, true),
      bufferedRestoreAdapterFor(wire),
      opts,
    );
  }

  restoreStream(opts?: RestoreOptions): TransformStream<Uint8Array, Uint8Array> {
    return this.noteStreamRestoreUse(this.vault.restoreStream(opts));
  }

  restoreEventStream(wire: Wire, opts?: RestoreOptions): TransformStream<Uint8Array, Uint8Array> {
    return this.noteStreamRestoreUse(
      this.vault.restoreEventStream(sseRestoreAdapterFor(wire), bufferedRestoreAdapterFor(wire), opts),
    );
  }

  /** Record the persisted tokens a buffered restore is about to restore as used (last_used_at). */
  private noteRestoreUse(text: string): void {
    if (this.persistence) this.persistence.touchLater(this.vault.surrogatesIn(text));
  }

  /** Streaming twin of {@link noteRestoreUse}: records restored tokens once the stream ends. */
  private noteStreamRestoreUse(
    stream: TransformStream<Uint8Array, Uint8Array>,
  ): TransformStream<Uint8Array, Uint8Array> {
    const persistence = this.persistence;
    if (!persistence) return stream;
    const tokens = (): string[] =>
      this.vault.traceRestoredValues().flatMap((entry) => (entry.surrogate === undefined ? [] : [entry.surrogate]));
    return {
      writable: stream.writable,
      readable: stream.readable.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({ flush: () => persistence.touchLater(tokens()) }),
      ),
    } as TransformStream<Uint8Array, Uint8Array>;
  }

  get restoredCount(): number {
    return this.vault.restoredCount;
  }

  get withheldFromToolsCount(): number {
    return this.vault.withheldFromToolsCount;
  }

  get restoredIntoToolsCount(): number {
    return this.vault.restoredIntoToolsCount;
  }

  get residualSurrogateCount(): number {
    return this.vault.residualSurrogateCount;
  }

  traceRestoreDetails(): RestoreTraceDetails {
    return {
      restored: this.traceEntries(this.vault.traceRestoredValues()),
      withheldFromTools: this.traceEntries(this.vault.traceWithheldValues()),
    };
  }

  /** Membership check over this scope's detected values and the permanent registry. */
  containsProtectedValue(text: string): boolean {
    return this.vault.containsKnownValue(text, false);
  }

  mintedSurrogatesIn(text: string): string[] {
    return this.vault.surrogatesIn(text);
  }

  /** The marker for a detection's category when that category is configured to be destroyed. */
  private destroyLabelFor(value: ProtectedValue): string | undefined {
    return destroyLabel(this.runtime.config.dispositions.destroy, value.name);
  }

  /**
   * The marker for a resolved occurrence, or undefined when it keeps a surrogate. Only plain detector
   * findings are destroyed: a registered value, a caller-selected value, or a detection linked to a
   * registered entity keeps its exact-match surrogate (registered wins). So does a value the scope
   * already `held` a token for before this request, however it was found: the vault keeps it either
   * way, and the same text must not get a token in one run and a marker in the next.
   */
  private destroyMarkerFor(occurrence: ResolvedOccurrence, held: ReadonlySet<string>): string | undefined {
    if (occurrence.mention.resolverAuthority !== "detected" || occurrence.entity.provenance !== "detector") {
      return undefined;
    }
    if (this.userProtectedMetadata.has(occurrence.entity.canonical)) return undefined;
    if (held.has(occurrence.surface) || held.has(occurrence.entity.canonical)) return undefined;
    return this.destroyLabelFor(occurrence.meta);
  }

  private destroyedHit(meta: ProtectedValue): ProtectionHit {
    return { ...this.hitFromProtectedValue(meta), disposition: "destroy" };
  }

  /** UTF-16 ranges of every configured destroy marker already present in `text`. */
  private markerSpans(text: string): Array<readonly [number, number]> {
    const spans: Array<readonly [number, number]> = [];
    const destroy = this.runtime.config.dispositions.destroy;
    for (const label of new Set(Object.values(destroy.labels))) {
      for (let at = text.indexOf(label); at >= 0; at = text.indexOf(label, at + label.length)) {
        spans.push([at, at + label.length]);
      }
    }
    // Under "*" any category can produce a default-shaped marker.
    if (destroy.all) {
      for (const match of text.matchAll(DEFAULT_DESTROY_MARKER_PATTERN)) {
        spans.push([match.index, match.index + match[0].length]);
      }
    }
    return spans;
  }

  /**
   * Keep detector claims off destroy markers already in the text, so redacting redacted output is a
   * no-op whatever a detector makes of a marker. A detected claim that overlaps a marker keeps only
   * its non-whitespace remainder outside the marker (clipped), never the marker itself. Registry
   * claims are untouched: an exact registered value is always replaced wherever it appears.
   */
  private outsideDestroyMarkers(document: BodyDocument, occurrences: readonly Occurrence[]): Occurrence[] {
    if (!destroysAnything(this.runtime.config.dispositions.destroy)) return [...occurrences];
    const spansByLeaf = new Map<number, Array<readonly [number, number]>>();
    const out: Occurrence[] = [];
    for (const occurrence of occurrences) {
      const leaf = document.leaves[occurrence.leaf];
      if (!leaf || occurrence.mention.resolverAuthority !== "detected") {
        out.push(occurrence);
        continue;
      }
      let spans = spansByLeaf.get(occurrence.leaf);
      if (!spans) {
        spans = this.markerSpans(leaf.text);
        spansByLeaf.set(occurrence.leaf, spans);
      }
      const overlapping = spans
        .filter(([start, end]) => start < occurrence.end && end > occurrence.start)
        .sort((a, b) => a[0] - b[0]);
      if (overlapping.length === 0) {
        out.push(occurrence);
        continue;
      }
      let cursor = occurrence.start;
      for (const [start, end] of [...overlapping, [occurrence.end, occurrence.end] as const]) {
        const pieceEnd = Math.min(start, occurrence.end);
        if (pieceEnd > cursor) {
          const raw = leaf.text.slice(cursor, pieceEnd);
          const leading = raw.length - raw.trimStart().length;
          const surface = raw.trim();
          if (surface) {
            out.push({
              ...occurrence,
              start: cursor + leading,
              end: cursor + leading + surface.length,
              surface,
              origin: "clipped",
            });
          }
        }
        cursor = Math.max(cursor, end);
      }
    }
    return out;
  }

  /**
   * Replace each destroy-category value in a header/query string by its marker, longest first, at
   * every occurrence the vault would also replace (outside surrogates, existing markers, and preserved
   * paths). Returns the distinct destroyed values' metadata only; the values are not retained.
   */
  private destroyInText(
    text: string,
    values: readonly ProtectedValue[],
    preservePaths: boolean,
  ): { text: string; metas: ProtectedValue[] } {
    const metas: ProtectedValue[] = [];
    let out = text;
    const ordered = [...new Map(values.map((value) => [value.value, value])).values()].sort(
      (a, b) => b.value.length - a.value.length,
    );
    for (const value of ordered) {
      const marker = this.destroyLabelFor(value);
      if (marker === undefined || !value.value) continue;
      let replaced = false;
      for (let at = out.indexOf(value.value); at >= 0;) {
        const end = at + value.value.length;
        const onMarker = this.markerSpans(out).some(([start, stop]) => start < end && stop > at);
        if (!onMarker && this.vault.isRedactableRange(out, at, end, preservePaths)) {
          out = `${out.slice(0, at)}${marker}${out.slice(end)}`;
          replaced = true;
          at = out.indexOf(value.value, at + marker.length);
        } else {
          at = out.indexOf(value.value, at + 1);
        }
      }
      if (replaced) metas.push(value);
    }
    return { text: out, metas };
  }

  private async detectValues(text: string, ctx: DetectTextContext): Promise<DetectionPass> {
    if (!text) return { complete: true, values: [], skipped: [] };
    const skipped: string[] = [];
    const values: ProtectedValue[] = [];
    for (const plugin of this.plugins) {
      let detected: readonly ProtectedValue[];
      try {
        detected = (await plugin.detectText?.(text, ctx)) ?? [];
      } catch (err) {
        // Detector plugins are best-effort and must not take down the exact-match proxy path. A
        // detector only *signals* a backend outage (DetectorUnavailableError); core owns the policy:
        // resolve the detector's own fail-closed override against the global default and either block
        // (re-raise → server.ts refuses to forward) or skip detection for this request (continue).
        detectorOutage(plugin, err, this.runtime);
        skipped.push(plugin.name);
        continue;
      }
      if (detected.length === 0) continue;
      const candidates = detected.map((value) => ({ ...value, plugin: value.plugin ?? plugin.name }));
      values.push(...admit(candidates, this.policy));
    }
    return { complete: skipped.length === 0, values, skipped };
  }

  private async detectBodyValues(
    contentLeaves: readonly BodyLeaf[],
    allLeaves: readonly BodyLeaf[],
    structuralLeaves: readonly BodyLeaf[],
    ctx: DetectTextContext,
  ): Promise<BodyDetectionPass> {
    const skipped: string[] = [];
    const detections: BodyDetectedValue[] = [];
    for (const plugin of this.plugins) {
      // NLP detectors opt into content-only leaves so protocol/object keys never contaminate spans.
      // Exact structural detectors retain key context (e.g. `api_token` followed by its value), but
      // behind a hard leaf boundary — see STRUCTURAL_LEAF_BOUNDARY. Key→own-value pairing lives in
      // the structural detectBodyLeaves hook, which sees real structure instead of joined text.
      const textLeaves = plugin.bodyDetectionView === "content" ? contentLeaves : allLeaves;
      const separator = plugin.bodyDetectionView === "content" ? "\n" : STRUCTURAL_LEAF_BOUNDARY;
      const text = textLeaves.map((leaf) => leaf.text).join(separator);
      if (!text && !plugin.detectBodyLeaves) continue;
      let textDetected: readonly ProtectedValue[] = [];
      let structuralDetected: readonly ProtectedValue[] = [];
      try {
        if (text) textDetected = (await plugin.detectText?.(text, ctx)) ?? [];
        // Structural detection needs the complete document, including cached keys and values:
        // an unchanged key can acquire a new value, or a known value can move under a secret key.
        if (plugin.detectBodyLeaves) structuralDetected = await plugin.detectBodyLeaves(structuralLeaves, ctx);
      } catch (err) {
        detectorOutage(plugin, err, this.runtime);
        skipped.push(plugin.name);
        continue;
      }
      const record = (detected: readonly ProtectedValue[], leaves: readonly BodyLeaf[], joinedWith: string) => {
        const candidates = detected.map((value) => ({ ...value, plugin: value.plugin ?? plugin.name }));
        for (const value of admit(candidates, this.policy)) detections.push({ value, leaves, separator: joinedWith });
      };
      record(textDetected, textLeaves, separator);
      record(structuralDetected, structuralLeaves, STRUCTURAL_LEAF_BOUNDARY);
    }
    return { complete: skipped.length === 0, detections, skipped };
  }

  /** Stored metadata fallback for header/query redaction and later response restore traces. */
  private storedMetadataFor(raw: string): ProtectedValue | undefined {
    return (
      this.permanentMetadata.get(raw) ??
      this.userProtectedMetadata.get(raw) ??
      this.detectedMetadata.get(raw)
    )?.[0];
  }

  private hitsForEntities(claims: readonly EntityClaim[]): ProtectionHit[] {
    // One entry per distinct redacted surface, even when several surfaces share the same safe label.
    // ProtectionStats groups these entries to produce actual per-label value counts; deduplicating
    // metadata here made three PERSON values look like one.
    return claims.map((claim) => this.hitFromProtectedValue(claim.meta));
  }

  private hitsForOwnedValues(values: readonly string[], owners: ReadonlyMap<string, EntityClaim>): ProtectionHit[] {
    const claims = values.flatMap((value) => {
      const owner = owners.get(value);
      return owner ? [owner] : [];
    });
    const hits = this.hitsForEntities(claims);
    if (hits.length > 0 || values.length === 0) return hits;
    return this.hitsFor(values);
  }

  private traceValuesForOwnedValues(
    values: Iterable<string>,
    owners: ReadonlyMap<string, EntityClaim>,
    renderedSurrogates: ReadonlyMap<string, string> = new Map(),
  ): ProtectionTraceValue[] {
    return this.vault.traceValues(values).map((entry) => {
      const owner = owners.get(entry.value);
      const meta = owner?.meta ?? this.storedMetadataFor(entry.value);
      const hit = meta === undefined ? unknownHit() : this.hitFromProtectedValue(meta);
      const trace: ProtectionTraceValue = { ...hit, value: entry.value, valueSha256: valueHash(entry.value) };
      const rendered = renderedSurrogates.get(entry.value);
      if (rendered !== undefined) trace.surrogate = rendered;
      else if (entry.surrogate !== undefined) trace.surrogate = entry.surrogate;
      if (owner) trace.provenance = owner.mention.resolverAuthority === "detected" ? "detected" : "permanent";
      else if (entry.provenance !== undefined) trace.provenance = entry.provenance;
      return trace;
    });
  }

  private hitsFor(values: readonly string[]): ProtectionHit[] {
    return values.map((raw) => {
      const value = this.storedMetadataFor(raw);
      return value === undefined ? unknownHit() : this.hitFromProtectedValue(value);
    });
  }

  private traceValuesFor(values: Iterable<string>): ProtectionTraceValue[] {
    return this.traceEntries(this.vault.traceValues(values));
  }

  private traceEntries(entries: ReturnType<ScopedVault["traceValues"]>): ProtectionTraceValue[] {
    return entries.map((entry) => {
      const value = this.storedMetadataFor(entry.value);
      const hit = value === undefined ? unknownHit() : this.hitFromProtectedValue(value);
      const trace: ProtectionTraceValue = {
        ...hit,
        value: entry.value,
        valueSha256: valueHash(entry.value),
      };
      if (entry.surrogate !== undefined) trace.surrogate = entry.surrogate;
      if (entry.provenance !== undefined) trace.provenance = entry.provenance;
      return trace;
    });
  }

  private hitFromProtectedValue(value: ProtectedValue): ProtectionHit {
    const hit: ProtectionHit = {
      name: this.safeMetadataField(value.name, "<redacted-name>"),
      source: this.safeMetadataField(value.source, "<redacted-source>"),
    };
    if (value.plugin) hit.plugin = this.safeMetadataField(value.plugin, "<redacted-plugin>");
    if (value.kind) hit.kind = value.kind;
    if (value.confidence) hit.confidence = value.confidence;
    return hit;
  }

  private safeMetadataField(value: string | undefined, fallback: string): string {
    const text = value?.trim();
    if (!text) return fallback;
    let containsProtected = this.safeFieldMemo.get(text);
    if (containsProtected === undefined) {
      containsProtected = this.containsProtectedValue(text);
      this.safeFieldMemo.set(text, containsProtected);
    }
    return containsProtected ? fallback : text;
  }
}

/**
 * The request's top-level `metadata.user_id` when it is exactly Claude Code's telemetry identifier:
 * a JSON object holding only a random 64-hex `device_id`, an `account_uuid`, and a `session_id`. The
 * provider uses it for abuse tracking and the model never sees it, but the probabilistic detectors
 * read the device id as an opaque secret, so nearly every request counted a "protected value" that
 * was only telemetry. Detectors skip that one shape. Anything else in the field (extra keys from
 * CLAUDE_CODE_EXTRA_METADATA, another client's free-form id) is screened as usual, and registered
 * values are replaced there either way, because exact replacement does not depend on detection.
 */
/**
 * Leaves detectors skip: client identifiers the provider reads and the model never sees, and opaque
 * provider data. Registered values are still replaced in them (exact matching covers every leaf); only
 * detection is skipped, so a detector false positive cannot rewrite an id and break the request or make
 * it stand out to the provider.
 */
function isClientIdentifierLeaf(leaf: BodyLeaf, wire: Wire): boolean {
  if (wire === "gemini" && isGeminiOpaqueLeaf(leaf)) return true;
  if (leaf.kind !== "value" || leaf.inJsonText === true || leaf.path.length !== 2) return false;
  if (leaf.path[0] !== "metadata" || leaf.path[1] !== "user_id") return false;
  return isClaudeCodeUserId(leaf.text);
}

/** Gemini Code Assist envelope fields (Antigravity) around `request`: routing and client identifiers. */
const GEMINI_ENVELOPE_FIELDS: ReadonlySet<string> = new Set(["project", "requestId", "requestType", "userAgent"]);

/**
 * Gemini leaves that are not conversation content: the Code Assist envelope's ids, `request.labels`
 * and `request.sessionId`, and every `thoughtSignature` (an opaque blob the provider minted and
 * verifies when it is sent back).
 */
function isGeminiOpaqueLeaf(leaf: BodyLeaf): boolean {
  if (leaf.kind !== "value" || leaf.inJsonText === true) return false;
  const path = leaf.path;
  if (path.length === 1) return typeof path[0] === "string" && GEMINI_ENVELOPE_FIELDS.has(path[0]);
  // Only where the provider puts signatures, `contents[i].parts[j].thoughtSignature` (inside `request`
  // for the envelope). A key of that name anywhere else, such as inside a tool result, is content.
  const parts = path[0] === "request" ? path.slice(1) : path;
  if (
    parts.length === 5 &&
    parts[0] === "contents" &&
    typeof parts[1] === "number" &&
    parts[2] === "parts" &&
    typeof parts[3] === "number" &&
    parts[4] === "thoughtSignature"
  ) {
    return true;
  }
  if (path[0] !== "request") return false;
  return (path.length === 2 && path[1] === "sessionId") || (path.length === 3 && path[1] === "labels");
}

/** A JSON body is read literal by literal from its raw text (see {@link rawJsonBody}). */
function bodyDocument(body: string, opts: { readonly paths?: boolean } = {}): BodyDocument {
  const json = rawJsonBody(body, opts);
  return json ? { body, ...json } : rawDocument(body);
}

/** A non-JSON document: the whole string is a single raw leaf. */
function rawDocument(body: string): BodyDocument {
  const leaves: BodyLeaf[] = [];
  visitBodyLeaves(
    body,
    (leaf) => {
      leaves.push(leaf);
    },
    "raw",
  );
  return { body, leaves, render: (replacements) => replacements.get(0) ?? body };
}

function renderBodyDocument(document: BodyDocument, replacements: ReadonlyMap<number, string>): string {
  return document.render(replacements);
}

function claimsFromMetadata(
  metadata: ReadonlyMap<string, readonly ProtectedValue[]>,
  authority: "registry" | "detected",
): EntityClaim[] {
  const values: ProtectedValue[] = [];
  for (const [value, metas] of metadata) {
    const meta = metas[0];
    if (meta) values.push({ ...meta, value });
  }
  return claimsFromValues(values, authority);
}

function claimsFromValues(values: readonly ProtectedValue[], authority: "registry" | "detected"): EntityClaim[] {
  return entityClaimsFromProtectionRecords(literalProtectionRecords(values, authority));
}

function recordKey(record: ProtectionRecord): string {
  return record.protectionKind === "entity" ? record.entityId : record.protectionId;
}

function recordFingerprint(record: ProtectionRecord): string {
  if (record.protectionKind === "literal") {
    return JSON.stringify({
      protectionKind: record.protectionKind,
      value: record.value,
      semanticType: record.semanticType,
      authority: record.authority,
      confidence: record.confidence,
      meta: record.meta,
    });
  }
  return JSON.stringify({
    protectionKind: record.protectionKind,
    entityType: record.entityType,
    canonical: record.canonical,
    forms: [...record.forms].sort((a, b) => a.formId.localeCompare(b.formId)),
    provenance: record.provenance,
    meta: record.meta,
  });
}

function applyRecordBoundaries(vault: Vault, records: readonly ProtectionRecord[]): void {
  const policies = new Map<string, boolean>();
  for (const record of records) {
    if (record.protectionKind === "literal") {
      if (record.boundary !== "token") policies.set(record.value, false);
      else if (policies.get(record.value) !== false) policies.set(record.value, true);
      continue;
    }
    policies.set(record.canonical.value, false);
    for (const form of record.forms) {
      if (policies.get(form.value) !== false) policies.set(form.value, form.boundary === "token");
    }
  }
  for (const [value, wordBounded] of policies) vault.setWordBounded(value, wordBounded);
}

/** Whether `entity`'s canonical name or one of its forms matches all of `surface` (case-insensitively). */
function claimsSurface(entity: Entity, surface: string): boolean {
  return [entity.canonical, ...entity.forms.map((form) => form.value)].some((value) =>
    expansionSpans(surface, value, { caseInsensitive: true }).some(
      ({ start, end }) => start === 0 && end === surface.length,
    ),
  );
}

function occurrenceWordBounded(occurrence: Occurrence): boolean {
  if (occurrence.entity.protectionKind === "entity" && occurrence.mention.linkSource === "deterministic_alias") {
    return true;
  }
  if (
    expansionSpans(occurrence.surface, occurrence.entity.canonical, { caseInsensitive: true }).some(
      ({ start, end }) => start === 0 && end === occurrence.surface.length,
    )
  ) {
    return occurrence.entity.canonicalBoundary === "token";
  }
  if (occurrence.entity.protectionKind !== "entity") return false;
  let matchedToken = false;
  for (const form of occurrence.entity.forms) {
    const matchesSurface = expansionSpans(occurrence.surface, form.value, { caseInsensitive: true }).some(
      ({ start, end }) => start === 0 && end === occurrence.surface.length,
    );
    if (!matchesSurface) continue;
    if (form.boundary === "substring") return false;
    matchedToken = true;
  }
  return matchedToken;
}

function exactDetectorOccurrences(leaves: readonly BodyLeaf[], value: string, claim: EntityClaim): Occurrence[] {
  const occurrences: Occurrence[] = [];
  for (const leaf of leaves) {
    for (const span of expansionSpans(leaf.text, value)) {
      occurrences.push({ leaf: leaf.index, ...span, origin: "detector", ...claim });
    }
  }
  return occurrences;
}

function groupResolvedByLeaf(resolved: readonly ResolvedOccurrence[]): Map<number, ResolvedOccurrence[]> {
  const grouped = new Map<number, ResolvedOccurrence[]>();
  for (const occurrence of resolved) {
    const claims = grouped.get(occurrence.leaf) ?? [];
    claims.push(occurrence);
    grouped.set(occurrence.leaf, claims);
  }
  return grouped;
}

function entityOwners(claims: readonly EntityClaim[]): Map<string, EntityClaim> {
  const owners = new Map<string, EntityClaim>();
  for (const claim of claims) {
    preferOwner(owners, claim.entity.canonical, claim);
    for (const form of claim.entity.forms) preferOwner(owners, form.value, claim);
  }
  return owners;
}

/** Logical-entity leak scan, deliberately independent of which surfaces the resolver registered. */
function entityPolicyLeakOwners(
  body: string,
  claims: readonly EntityClaim[],
  vault: ScopedVault,
  preservePaths = true,
): Map<string, EntityClaim> {
  const document = bodyDocument(body, { paths: false }); // only leaf texts are needed here
  const owners = new Map<string, EntityClaim>();
  const occurrences = expandEntities(
    document.leaves.map((leaf) => leaf.text),
    claims,
  );
  if (occurrences.length > MAX_BODY_OCCURRENCES) {
    throw new RedactionInvariantError("body leak-gate occurrence limit exceeded");
  }
  for (const occurrence of occurrences) {
    const leaf = document.leaves[occurrence.leaf];
    if (!leaf || !vault.isRedactableRange(leaf.text, occurrence.start, occurrence.end, preservePaths)) continue;
    preferOwner(owners, occurrence.surface, occurrence);
  }
  return owners;
}

function preferOwner(owners: Map<string, EntityClaim>, surface: string, candidate: EntityClaim): void {
  const current = owners.get(surface);
  if (
    !current ||
    (current.mention.resolverAuthority === "detected" && candidate.mention.resolverAuthority === "registry")
  ) {
    owners.set(surface, candidate);
  }
}

/** Content hash for the swept-leaf ledger; hashes are retained, never the leaf text itself. */
function leafHash(leaf: string): string {
  return createHash("sha256").update(leaf).digest("hex");
}

function valueHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function identifierHash(value: string): string {
  return valueHash(value).slice(0, 16);
}

function resolvedAmbiguityDiagnostics(
  admissible: readonly Occurrence[],
  resolved: readonly ResolvedOccurrence[],
  contextHash: string | undefined,
): AmbiguousEntityLinkDiagnostic[] {
  const winning = resolved.filter((occurrence) => occurrence.ambiguousEntityLink !== undefined);
  if (winning.length === 0) return [];
  const seen = new Set<string>();
  const diagnostics: AmbiguousEntityLinkDiagnostic[] = [];
  for (const occurrence of admissible) {
    const ambiguity = occurrence.ambiguousEntityLink;
    if (!ambiguity) continue;
    const key = `${occurrence.entity.id}\0${occurrence.leaf}\0${occurrence.start}\0${occurrence.end}`;
    if (seen.has(key)) continue;
    const survived = winning.some(
      (candidate) =>
        candidate.entity.id === occurrence.entity.id &&
        candidate.leaf === occurrence.leaf &&
        candidate.start < occurrence.end &&
        candidate.end > occurrence.start,
    );
    if (!survived) continue;
    seen.add(key);
    const diagnostic: AmbiguousEntityLinkDiagnostic = {
      code: ambiguity.code,
      linkingRule: ambiguity.linkingRule,
      leaf: occurrence.leaf,
      start: occurrence.start,
      end: occurrence.end,
      candidateCount: ambiguity.candidateEntityIds.length,
      candidateEntityIds: ambiguity.candidateEntityIds.map(identifierHash).sort(),
    };
    if (contextHash) diagnostic.contextHash = contextHash;
    diagnostics.push(diagnostic);
  }
  return diagnostics.sort((a, b) => a.leaf - b.leaf || a.start - b.start || a.end - b.end);
}

/**
 * Resolve a detector throw against the fail-closed policy. Under fail-closed ANY throw blocks the
 * request — a crash is as much "this request was not screened" as a signalled backend outage, and a
 * user who asked for fail-closed must not have it silently downgraded by a bug in the detector. The
 * sanctioned outage signal is re-raised as-is; anything else is wrapped so the proxy's existing
 * blocked-detection response applies. Under fail-open the failure is logged (values-free) and the
 * caller skips the detector for this request.
 */
function detectorOutage(plugin: RedactionPlugin, err: unknown, runtime: PluginRuntime): void {
  const override = plugin.kind === "detector" ? plugin.failClosed?.(runtime) : undefined;
  const unavailable = err instanceof DetectorUnavailableError;
  if (detectorFailClosed(override, runtime.config.detection.failClosed)) {
    if (unavailable) throw err;
    const wrapped = new DetectorUnavailableError(plugin.name, "detector threw");
    wrapped.cause = err;
    throw wrapped;
  }
  if (!unavailable) {
    runtime.warn(
      { plugin: plugin.name, error: err instanceof Error ? err.name : typeof err },
      "detector threw; forwarding this request without its detections (fail-open)",
    );
  }
}

/** Drop named candidates excluded by an enforced (trusted) registry-policy rule. */
function admit(values: readonly ProtectedValue[], policy: RegistryPolicy): ProtectedValue[] {
  return values.filter((value) => !protectedValueExcludedBy(value, policy));
}

function remember(metadata: Map<string, ProtectedValue[]>, value: ProtectedValue): void {
  if (!value.value) return;
  const existing = metadata.get(value.value) ?? [];
  // Detector spans are coordinates in one request's detectText() input. Persisting them into the
  // engine or a keyed scope would make request N's offsets appear to describe request N+1.
  const { spans: _spans, ...persistent } = value;
  existing.push(persistent);
  metadata.set(value.value, existing);
}

function unknownHit(): ProtectionHit {
  return { name: "<unknown>", source: "unknown" };
}
