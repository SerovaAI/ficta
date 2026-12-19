import type { RestoreIntoToolsPolicy } from "./env-flags.js";
import { expansionSpans, flexiblePatternSource } from "./expander.js";
import type { ProtectedValueKind } from "./plugins/types.js";
import { RedactionInvariantError, type RestoreOrigin } from "./redaction-engine.js";
import {
  type EntitySurrogate,
  RESIDUAL_MAX_LENGTH,
  residualSurrogatePattern,
  type SurrogateHint,
  type SurrogateStrategy,
  surrogateStrategy,
  tokenShapedSpans,
} from "./surrogate.js";

/**
 * The vault: redact registered/detected values → surrogates on the way up, restore them on the
 * way back. Surrogates are keyed deterministic within the local proxy process (same value → same
 * token across turns; set FICTA_SURROGATE_KEY for cross-restart stability) and JSON-safe
 * (alphanumeric + underscore, so substituting them never breaks JSON).
 *
 * The vault is intentionally plugin-agnostic. Plugins/engine decide what values enter it; the
 * vault owns the security-critical mechanics: deterministic tokenization, exact replacement,
 * fail-closed leak scanning, and streaming restore.
 */

/** Shared empty skip-set so the common restore path allocates nothing. */
const EMPTY_SKIP: ReadonlySet<string> = new Set();

export interface VaultValue {
  value: string;
  /** Category label (e.g. "person", "us-ssn") — steers typed surrogates. `ProtectedValue` supplies it. */
  name?: string;
  /** Coarse kind — fallback type for typed surrogates when the category is unmapped. */
  kind?: ProtectedValueKind;
  /** Engine-internal matching policy; public ProtectedValue producers never need to set this. */
  wordBounded?: boolean;
}

export interface VaultEntityValue extends VaultValue {
  entityId: string;
  entityType: "organization" | "person";
}

export interface VaultTraceValue {
  value: string;
  surrogate?: string;
  provenance?: LayerProvenance;
}

interface RestoreMarkers {
  start: string;
  origin?: string;
  metadata?: string;
  end: string;
}

interface RestoreOptions {
  /** Replace unknown surrogate-shaped references; known withheld tool arguments are preserved. */
  unknownToken?: string;
  /**
   * Replacement for a mapped surrogate the prose policy withholds (a registry/env secret under
   * `detected`, or any mapped token under `none`). Omit to rehydrate every mapped token as before —
   * withholding only happens when this marker is supplied, so non-proxy callers restore in full.
   */
  withheldToken?: string;
  markers?: RestoreMarkers;
}

interface RestoreTextDetailedOptions extends RestoreOptions {
  unknownToken?: string;
}

interface RestoreTextDetails {
  text: string;
  restoredCount: number;
  unknownCount: number;
}

/**
 * Validate a caller-supplied unknown-token placeholder: a non-empty string that can never itself be
 * read as a surrogate token (so a second restore pass, or a later redaction, never treats it as one).
 * The error message never includes the rejected string.
 */
export function assertUnknownTokenPlaceholder(placeholder: unknown): void {
  if (typeof placeholder !== "string" || placeholder.length === 0 || /ficta_/iu.test(placeholder)) {
    throw new TypeError("restore unknownToken must be a non-empty string that does not contain FICTA_");
  }
}

/** Warning text for a configured surrogate key that looks low-entropy; undefined when fine or unset. */
export function surrogateKeyWarning(key: string | undefined): string | undefined {
  if (!key) return undefined;
  if (Buffer.byteLength(key, "utf8") < 32 || new Set(key).size < 8) {
    return "FICTA_SURROGATE_KEY is set but looks weak; use a high-entropy secret value (>=32 random bytes)";
  }
  return undefined;
}

/**
 * Engine-wide restore/redaction policy a vault applies, from the engine's config. Fixed for the
 * vault's lifetime and shared by every scope opened from it.
 */
export interface VaultPolicy {
  /** Restore-into-tools policy (env `FICTA_RESTORE_INTO_TOOLS`). */
  readonly restoreIntoTools: RestoreIntoToolsPolicy;
  /** Restore-into-prose policy for assistant free text (env `FICTA_RESTORE_PROSE`). */
  readonly restoreProse: RestoreIntoToolsPolicy;
  /** Redact values even inside filesystem-path-like tokens (env `FICTA_REDACT_PATHS`). */
  readonly redactPaths: boolean;
}

export const DEFAULT_VAULT_POLICY: VaultPolicy = {
  restoreIntoTools: "detected",
  restoreProse: "all",
  redactPaths: false,
};

/**
 * A mutable surrogate store: the deterministic value↔surrogate dictionary plus the longest-first
 * value list used for redaction. One store per protection *layer* — the permanent registry
 * (registered secrets, process-lifetime) and each request's ephemeral detected-PII layer are
 * separate stores that share a single {@link SurrogateStrategy}, so the same raw value mints the
 * same surrogate in either layer (deterministic HMAC → cross-turn/cross-layer consistency).
 */
/**
 * Where a layer's values came from, used by the `detected` restore-into-tools policy: `permanent`
 * holds registry secrets (the model only ever saw placeholders for these — keep withholding into
 * tools), `detected` holds values the agent read from local content this request (restoring their
 * placeholders into a tool leaks nothing new — the model already had the raw bytes).
 */
export type LayerProvenance = "permanent" | "detected";

/** One entity-family token a {@link SurrogateTable} minted for a raw value. */
export interface TableEntityMapping {
  readonly entityId: string;
  readonly entityType: "organization" | "person";
  readonly entityTag: string;
  readonly token: string;
}

/** A persisted literal mapping handed to {@link SurrogateTable.hydrate}. */
export interface HydratedLiteral {
  readonly value: string;
  readonly token: string;
  readonly hint: SurrogateHint;
  readonly matchForm: boolean;
  readonly wordBounded: boolean;
}

/** A persisted entity-family mapping handed to {@link SurrogateTable.hydrate}. */
export interface HydratedEntity {
  readonly value: string;
  readonly token: string;
  readonly entityId: string;
  readonly entityType: "organization" | "person";
}

export class SurrogateTable {
  readonly values: string[] = []; // known values, longest first
  /** Bumped whenever a match form is admitted, so views can cache their merged value order. */
  version = 0;
  private readonly matchForms = new Set<string>();
  private readonly wordBoundedForms = new Set<string>();
  readonly toSur = new Map<string, string>();
  readonly toVal = new Map<string, string>();
  private readonly entityToSur = new Map<string, string>();
  private readonly entityTagOwners = new Map<string, string>();
  /** The hint each literal token was minted with, so a persisted mapping can be re-verified. */
  private readonly hints = new Map<string, SurrogateHint>();
  /** Entity-family mappings per raw value, for persisting them (see {@link entityMappings}). */
  private readonly entityByValue = new Map<string, TableEntityMapping[]>();
  /**
   * Raw values whose mapping changed since the last {@link takeChanged}. Only tracked once
   * {@link trackChanges} is called (keyed scopes with a persistent store); undefined otherwise.
   */
  private changed?: Set<string>;

  constructor(
    readonly surrogate: SurrogateStrategy,
    readonly provenance: LayerProvenance = "permanent",
    readonly restoreOrigin: RestoreOrigin = provenance === "detected" ? "detected" : "registry",
  ) {}

  get size(): number {
    return this.values.length;
  }

  /**
   * Ensure a reversible raw-value↔token mapping without admitting the raw value to future matching
   * or leak scans. Entity rendering uses this for clip-produced residuals: they must round-trip, but
   * must not silently become body-wide persistent match candidates in a keyed scope. The table is
   * name-blind: callers with named candidates must enforce registry policy before calling this method.
   */
  ensureToken(item: VaultValue): boolean {
    const value = item.value;
    if (!value || this.toSur.has(value)) return false;
    const hint: SurrogateHint = {};
    if (item.name !== undefined) hint.name = item.name;
    if (item.kind !== undefined) hint.kind = item.kind;
    const surrogate = this.surrogate.mint(value, hint);
    this.toSur.set(value, surrogate);
    this.toVal.set(surrogate, value);
    this.hints.set(value, hint);
    this.changed?.add(value);
    return true;
  }

  ensureEntityToken(item: VaultEntityValue, surrogate: EntitySurrogate): boolean {
    const key = entitySurfaceKey(item.entityId, item.value);
    if (this.entityToSur.has(key)) return false;
    this.entityToSur.set(key, surrogate.token);
    this.entityTagOwners.set(surrogate.entityTag, item.entityId);
    this.toVal.set(surrogate.token, item.value);
    const mappings = this.entityByValue.get(item.value) ?? [];
    mappings.push({
      entityId: item.entityId,
      entityType: item.entityType,
      entityTag: surrogate.entityTag,
      token: surrogate.token,
    });
    this.entityByValue.set(item.value, mappings);
    this.changed?.add(item.value);
    // Keep toSur on the literal token: raw text surfaces and unlinked mentions deliberately stay
    // literal while resolved structured-body occurrences select their composite token via entityToSur.
    return true;
  }

  entityToken(entityId: string, surface: string): string | undefined {
    return this.entityToSur.get(entitySurfaceKey(entityId, surface));
  }

  entityTagOwner(entityTag: string): string | undefined {
    return this.entityTagOwners.get(entityTag);
  }

  /**
   * Ensure a token and admit its raw surface to future matching and leak scans. The table is
   * name-blind: callers with named candidates must enforce registry policy before calling this method.
   */
  addMatchForm(item: VaultValue): boolean {
    const added = this.admitMatchForm(item);
    if (added) this.sortMatchForms();
    return added;
  }

  /**
   * Register additional values, e.g. from request-time detector plugins. The store is name-blind, so
   * it cannot apply registry-policy exclusions itself: that enforcement happens upstream where names
   * are still known — `loadPluginRegistry` for launch values and `ProtectionEngine.admit()` for
   * detector/caller-supplied values. Any new code path that registers named candidates must filter
   * through `admit()` first, or excluded names will silently re-enter protection.
   */
  register(values: ReadonlyArray<VaultValue>): number {
    let added = 0;
    for (const item of values) if (this.admitMatchForm(item)) added++;
    if (added > 0) this.sortMatchForms();
    return added;
  }

  private admitMatchForm(item: VaultValue): boolean {
    const value = item.value;
    if (!value) return false;
    if (this.matchForms.has(value)) {
      if (item.wordBounded === false && this.wordBoundedForms.delete(value)) this.changed?.add(value);
      return false;
    }
    this.ensureToken(item);
    this.matchForms.add(value);
    if (item.wordBounded) this.wordBoundedForms.add(value);
    this.values.push(value);
    this.version++;
    this.changed?.add(value);
    return true;
  }

  setWordBounded(value: string, wordBounded: boolean): void {
    if (!this.matchForms.has(value)) return;
    if (wordBounded) this.wordBoundedForms.add(value);
    else this.wordBoundedForms.delete(value);
    this.changed?.add(value);
  }

  /** Start recording which raw values gain or change a mapping (for an append-only persistent store). */
  trackChanges(): void {
    this.changed ??= new Set();
  }

  /** Raw values changed since the last call, clearing the record. Empty unless {@link trackChanges} ran. */
  takeChanged(): string[] {
    if (!this.changed || this.changed.size === 0) return [];
    const out = [...this.changed];
    this.changed.clear();
    return out;
  }

  /** Re-mark values whose persistence failed, so the next flush retries them. */
  markChanged(values: Iterable<string>): void {
    if (!this.changed) return;
    for (const value of values) this.changed.add(value);
  }

  /** The literal mapping for a raw value, with the hint it was minted under and its matching policy. */
  literalMapping(
    value: string,
  ): { token: string; hint: SurrogateHint; matchForm: boolean; wordBounded: boolean } | undefined {
    const token = this.toSur.get(value);
    if (token === undefined) return undefined;
    return {
      token,
      hint: this.hints.get(value) ?? {},
      matchForm: this.matchForms.has(value),
      wordBounded: this.wordBoundedForms.has(value),
    };
  }

  /** Entity-family mappings minted for a raw value (one per entity it was resolved to). */
  entityMappings(value: string): readonly TableEntityMapping[] {
    return this.entityByValue.get(value) ?? [];
  }

  /**
   * Re-admit persisted mappings in one pass (one sort). Each mapping is re-minted under this table's
   * strategy first: when it reproduces the stored token, the mapping is admitted exactly as if it had
   * been registered here (match form, word-bounded policy, entity-tag ownership). When it does not
   * (the store was written under another surrogate key, style, or protection context) the stored
   * token is kept restore-only and never steers redaction. Hydration is not recorded as a change.
   * Returns how many mappings were restore-only.
   */
  hydrate(
    literals: readonly HydratedLiteral[],
    entities: readonly HydratedEntity[],
    protectionContextId: string | undefined,
  ): number {
    const changed = this.changed;
    this.changed = undefined;
    let restoreOnly = 0;
    let admitted = false;
    try {
      for (const literal of literals) {
        const item: VaultValue = { value: literal.value, wordBounded: literal.wordBounded };
        if (literal.hint.name !== undefined) item.name = literal.hint.name;
        if (literal.hint.kind !== undefined) item.kind = literal.hint.kind;
        const minted = this.toSur.get(literal.value) ?? this.surrogate.mint(literal.value, literal.hint);
        if (minted !== literal.token) {
          if (!this.toVal.has(literal.token)) this.toVal.set(literal.token, literal.value);
          restoreOnly++;
          continue;
        }
        if (literal.matchForm) admitted = this.admitMatchForm(item) || admitted;
        else this.ensureToken(item);
      }
      for (const entity of entities) {
        const minted =
          protectionContextId === undefined
            ? undefined
            : this.surrogate.mintEntity?.({
                protectionContextId,
                entityId: entity.entityId,
                entityType: entity.entityType,
                exactSurface: entity.value,
              });
        const owner = minted ? this.entityTagOwners.get(minted.entityTag) : undefined;
        if (!minted || minted.token !== entity.token || (owner !== undefined && owner !== entity.entityId)) {
          if (!this.toVal.has(entity.token)) this.toVal.set(entity.token, entity.value);
          restoreOnly++;
          continue;
        }
        this.ensureEntityToken(
          { value: entity.value, entityId: entity.entityId, entityType: entity.entityType },
          minted,
        );
      }
    } finally {
      if (admitted) this.sortMatchForms();
      this.changed = changed;
    }
    return restoreOnly;
  }

  hasMatchForm(value: string): boolean {
    return this.matchForms.has(value);
  }

  isWordBounded(value: string): boolean {
    return this.wordBoundedForms.has(value);
  }

  private sortMatchForms(): void {
    this.values.sort((a, b) => b.length - a.length);
  }
}

/**
 * Read/redact/restore mechanics over one or more {@link SurrogateTable} layers, consulted in
 * precedence order (first match wins). A permanent {@link Vault} is a view over a single table; a
 * per-request {@link ScopedVault} is a view over `[detected, permanent]`. All the security-critical
 * mechanics (exact replacement, fail-closed leak scanning, streaming restore) live here exactly
 * once, so the CLI single-vault path and the request-scoped proxy path share the same tested code.
 */
export abstract class VaultView {
  /**
   * Distinct raw values this view has restored back into responses. Populated by `restoreText` /
   * `restoreJsonText`, so it spans buffered and streaming restore alike; the proxy reads its size
   * after a response drains to log the symmetric `♻️ restored N value(s)` line. A scope restores only
   * on its one response, so for a request scope this equals that response's restore count.
   */
  readonly restored = new Set<string>();
  private readonly restoredSurrogates = new Map<string, string>();

  protected constructor(
    protected readonly layers: readonly [SurrogateTable, ...SurrogateTable[]],
    protected readonly policy: VaultPolicy,
  ) {}

  /** Effective path preservation: the per-surface choice, unless the engine redacts paths globally. */
  protected preservesPaths(preservePaths: boolean): boolean {
    return preservePaths && !this.policy.redactPaths;
  }

  /** How many distinct values this view has restored into responses so far. */
  get restoredCount(): number {
    return this.restored.size;
  }

  /**
   * Distinct known values ficta *declined* to restore because they appeared inside a tool-call
   * argument fragment (restore-into-tools withholding — see {@link createSseRestoreStream}). A
   * placeholder surrogate is emitted to the tool sink instead of the real secret. Read
   * symmetrically to {@link restoredCount} so the proxy can log what was held back.
   */
  readonly withheldFromTools = new Set<string>();
  private readonly withheldSurrogates = new Map<string, string>();

  /** How many distinct values were withheld from tool-call arguments in this view's responses. */
  get withheldFromToolsCount(): number {
    return this.withheldFromTools.size;
  }

  /**
   * Distinct known values ficta DID splice into a tool-call argument — the complement of
   * {@link withheldFromTools} under the same policy. These are the restores that run one JSON
   * context deeper than the response body, so they are the ones whose escaping can corrupt a tool
   * call; counting them separately is what makes that class of failure visible in a run's metadata
   * instead of only in the bytes the agent received. Populated by both restore paths: the streamed
   * fragment path ({@link restoreToolArgText}) and the buffered/replay path (a restore landing
   * inside a `nestedJsonSpans` region in {@link restoreJsonText}).
   */
  readonly restoredIntoTools = new Set<string>();

  /** How many distinct values were restored into tool-call arguments in this view's responses. */
  get restoredIntoToolsCount(): number {
    return this.restoredIntoTools.size;
  }

  /**
   * Distinct surrogate-shaped tokens that survived restore with no dictionary mapping — the model
   * mutated, truncated, or invented them (e.g. a wildcard family reference like
   * `FICTA_ORG_<entityTag>_*`). Exact-match restore correctly leaves them alone, so each one reached
   * the client as visible token debris. Values-free by construction: the set holds token text only,
   * never a protected value. Observe-and-count only — response bytes are unchanged. Deliberately
   * withheld tool-argument placeholders do NOT land here (they map in the dictionary and are
   * filtered out).
   */
  readonly residualSurrogates = new Set<string>();

  /** How many distinct unmapped surrogate-shaped tokens survived restore in this view's responses. */
  get residualSurrogateCount(): number {
    return this.residualSurrogates.size;
  }

  /**
   * Record unmapped surrogate-shaped tokens in restored output. `acceptEnd` bounds acceptance for
   * streaming callers: a candidate ending after it may still be completed (or reclassified) by text
   * that has not arrived yet, so only matches ending at or before `acceptEnd` are recorded. Buffered
   * callers pass complete text and use the default (accept everything).
   */
  private noteResiduals(text: string, acceptEnd: number = text.length): void {
    if (!text?.includes("FICTA_")) return;
    for (const match of text.matchAll(residualSurrogatePattern())) {
      const token = match[0];
      if (match.index + token.length > acceptEnd) continue;
      if (this.valueFor(token) !== undefined) continue; // known token — withheld or skipped by design
      this.residualSurrogates.add(token);
    }
  }

  /**
   * Streaming residual scan. Holds the last {@link RESIDUAL_MAX_LENGTH} chars back from acceptance so
   * a token still arriving is never misclassified (e.g. an entity tag whose surface tag is in the
   * next chunk would otherwise count as a fragment). The retained window is re-scanned on the next
   * feed; {@link residualSurrogates} is a set of token strings, so overlap re-matches deduplicate.
   */
  protected residualScanner(): { feed(text: string): void; end(): void } {
    const HOLD = RESIDUAL_MAX_LENGTH;
    let pending = "";
    return {
      feed: (text: string): void => {
        if (!text) return;
        pending += text;
        if (pending.length <= HOLD * 2) return;
        this.noteResiduals(pending, pending.length - HOLD);
        // Keep 2×HOLD: deferred candidates end within the last HOLD chars and start at most one
        // token length before that, so no candidate can straddle the cut.
        pending = pending.slice(pending.length - HOLD * 2);
      },
      end: (): void => {
        this.noteResiduals(pending);
        pending = "";
      },
    };
  }

  /** Shared across all layers (a single injected strategy), so any layer's is the strategy. */
  protected get surrogate(): SurrogateStrategy {
    return this.layers[0].surrogate;
  }

  /** Any layer holds a value to redact. */
  private get hasValues(): boolean {
    return this.layers.some((layer) => layer.size > 0);
  }

  /** Any layer holds a surrogate to restore. */
  private get hasSurrogates(): boolean {
    return this.layers.some((layer) => layer.toVal.size > 0);
  }

  /** Merged value order plus the layer versions it was computed from (see {@link orderedValues}). */
  private orderedValuesCache?: { versions: string; values: readonly string[] };

  /**
   * Known raw values across all layers, longest first (a longer value redacts before a substring).
   * The merge is cached against the layers' version counters: it is consulted on every redact, leak
   * scan, and metadata-safety check, and re-sorting thousands of detected values per call dominated
   * request latency in hash-heavy keyed scopes.
   */
  private orderedValues(): readonly string[] {
    if (this.layers.length === 1) return this.layers[0].values; // already sorted, no merge needed
    const versions = this.layers.map((layer) => layer.version).join(",");
    if (this.orderedValuesCache?.versions === versions) return this.orderedValuesCache.values;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const layer of this.layers) {
      for (const value of layer.values) {
        if (seen.has(value)) continue;
        seen.add(value);
        out.push(value);
      }
    }
    out.sort((a, b) => b.length - a.length);
    this.orderedValuesCache = { versions, values: out };
    return out;
  }

  /** A value is bounded only when every matching layer that contains it declares that policy. */
  protected isWordBounded(value: string): boolean {
    let found = false;
    for (const layer of this.layers) {
      if (!layer.hasMatchForm(value)) continue;
      found = true;
      if (!layer.isWordBounded(value)) return false;
    }
    return found;
  }

  protected surrogateFor(value: string): string | undefined {
    for (const layer of this.layers) {
      const sur = layer.toSur.get(value);
      if (sur !== undefined) return sur;
    }
    return undefined;
  }

  protected valueFor(surrogate: string): string | undefined {
    for (const layer of this.layers) {
      const value = layer.toVal.get(surrogate);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  /**
   * Token-shaped spans of `text` that a known value may sit inside without counting as present.
   * `all` is every token-shaped span. `strict` is narrower for text this view cannot map: there only
   * the `FICTA_[TYPE_]` label is exempt, so a value written into the opaque tail of a made-up token
   * (a 32-hex secret written as `FICTA_<secret>`) is still redacted and caught by the leak gate.
   */
  protected tokenSpans(text: string): TokenSpans {
    const all = surrogateSpans(text, this.surrogate.pattern);
    if (all.length === 0) return NO_TOKEN_SPANS;
    const strict = all.map(([start, end]): readonly [number, number] => {
      const token = text.slice(start, end);
      return this.valueFor(token) === undefined ? [start, start + token.lastIndexOf("_") + 1] : [start, end];
    });
    return { all, strict };
  }

  /**
   * A layer with `permanent` provenance (registry, registry-derived or caller-selected) already maps
   * `value`. Detection must not re-register such a value on the detected layer: that layer sits ahead
   * of the permanent registry, so the first-match {@link provenanceFor} would call the registry secret
   * `detected` and restore it into tool calls.
   */
  heldWithRegistryAuthority(value: string): boolean {
    return this.layers.some((layer) => layer.provenance === "permanent" && layer.toSur.has(value));
  }

  /**
   * The layer whose provenance governs `surrogate`: the first permanent-provenance layer that maps
   * it, else the first layer that does. Registry authority wins over layer order, so a detected-layer
   * copy of a registry secret (e.g. one hydrated from a store written before detection stopped
   * re-registering them) can never make the secret restorable into tool calls.
   */
  private governingLayer(surrogate: string): SurrogateTable | undefined {
    let first: SurrogateTable | undefined;
    for (const layer of this.layers) {
      if (!layer.toVal.has(surrogate)) continue;
      if (layer.provenance === "permanent") return layer;
      first ??= layer;
    }
    return first;
  }

  /** Provenance of the layer that governs `surrogate` (see {@link governingLayer}). */
  private provenanceFor(surrogate: string): LayerProvenance | undefined {
    return this.governingLayer(surrogate)?.provenance;
  }

  /** UI provenance of the layer that governs `surrogate`, matching the restore policy's view. */
  private restoreOriginFor(surrogate: string): RestoreOrigin | undefined {
    return this.governingLayer(surrogate)?.restoreOrigin;
  }

  /**
   * Surrogate and its layer's provenance for a raw value, in one pass over the layers (first match
   * wins, mirroring redaction order). traceValues needs both; the same layer that holds the surrogate
   * is the one whose provenance applies, so a single walk replaces two full layer scans.
   */
  private surrogateEntryFor(value: string): { surrogate: string; provenance: LayerProvenance } | undefined {
    for (const layer of this.layers) {
      const surrogate = layer.toSur.get(value);
      if (surrogate !== undefined) return { surrogate, provenance: this.provenanceFor(surrogate) ?? layer.provenance };
    }
    return undefined;
  }

  /** Raw value → surrogate/provenance mapping for trace-only audit sidecars. */
  traceValues(values: Iterable<string>): VaultTraceValue[] {
    return this.traceValuesWithSurrogates(values);
  }

  traceRestoredValues(): VaultTraceValue[] {
    return this.traceValuesWithSurrogates(this.restored, this.restoredSurrogates);
  }

  traceWithheldValues(): VaultTraceValue[] {
    return this.traceValuesWithSurrogates(this.withheldFromTools, this.withheldSurrogates);
  }

  private traceValuesWithSurrogates(
    values: Iterable<string>,
    preferred: ReadonlyMap<string, string> = new Map(),
  ): VaultTraceValue[] {
    const out: VaultTraceValue[] = [];
    const seen = new Set<string>();
    for (const value of values) {
      if (!value || seen.has(value)) continue;
      seen.add(value);
      const entry: VaultTraceValue = { value };
      const preferredSurrogate = preferred.get(value);
      const found = preferredSurrogate
        ? { surrogate: preferredSurrogate, provenance: this.provenanceFor(preferredSurrogate) }
        : this.surrogateEntryFor(value);
      if (found) {
        entry.surrogate = found.surrogate;
        if (found.provenance) entry.provenance = found.provenance;
      }
      out.push(entry);
    }
    return out;
  }

  /** Redact known values in a raw string. */
  redactText(text: string, preservePaths = true): { text: string; count: number } {
    const result = this.redactTextDetailed(text, preservePaths);
    return { text: result.text, count: result.count };
  }

  /**
   * Redact known values in a raw string and report which raw values matched. `preservePaths` keeps a
   * value embedded in a filesystem-path-like token untouched (the default, used for the query and
   * body surfaces); the proxy passes false for headers so a secret inside a slash-path is redacted.
   */
  redactTextDetailed(text: string, preservePaths = true): { text: string; count: number; values: string[] } {
    if (!this.hasValues || !text) return { text, count: 0, values: [] };
    const found = new Set<string>();
    return { text: this.replaceKnown(text, found, preservePaths), count: found.size, values: [...found] };
  }

  private replaceKnown(text: string, found: Set<string>, preservePaths = true): string {
    let out = text;
    for (const v of this.orderedValues()) {
      if (!knownValueMayAppear(out, v)) continue;
      const surrogate = this.surrogateFor(v);
      if (surrogate === undefined) continue;
      const replaced = replaceKnownOutsidePaths(
        out,
        v,
        surrogate,
        exemptSpansFor(this.tokenSpans(out), v),
        this.preservesPaths(preservePaths),
        this.isWordBounded(v),
      );
      if (replaced.count === 0) continue;
      found.add(v);
      out = replaced.text;
    }
    return out;
  }

  /**
   * Restore surrogates → real values in a complete text. Scans the result for residual (unmapped)
   * surrogate-shaped tokens, so callers must pass whole texts — the streaming paths use
   * {@link restoreTextExcept} internally plus a hold-back {@link residualScanner} on emitted output,
   * because a chunk tail can end mid-token and must not be classified early.
   */
  restoreText(text: string, opts: RestoreOptions = {}): string {
    const out = this.restoreTextExcept(text, EMPTY_SKIP, opts);
    this.noteResiduals(out);
    return out;
  }

  /**
   * Restore a complete text and report what happened. Mapped tokens restore exactly as
   * {@link restoreText} does. Every other token-shaped string ({@link tokenShapedSpans}: unmapped
   * opaque, typed and entity-family tokens, entity wildcard references and truncated fragments, plus
   * case-changed, shortened, lengthened or whitespace-split tokens) is counted as unknown and, when
   * `unknownToken` is set, replaced by it. Unknown tokens are never mapped to a value. Text inside
   * complete restore markers and destroy markers (`[REDACTED_…]`) is left alone. Counts are per
   * occurrence in this call; the view's residual counter is fed as {@link restoreText} would.
   */
  restoreTextDetailed(text: string, opts: RestoreTextDetailedOptions = {}): RestoreTextDetails {
    const { unknownToken, ...restoreOpts } = opts;
    if (unknownToken !== undefined) assertUnknownTokenPlaceholder(unknownToken);
    if (!text) return { text, restoredCount: 0, unknownCount: 0 };
    const markerSpans = completeRestoreMarkerSpans(text, restoreOpts.markers);
    const mapped: Array<{ start: number; end: number; value: string; surrogate: string }> = [];
    if (this.hasSurrogates) {
      for (const match of text.matchAll(new RegExp(this.surrogate.pattern.source, "g"))) {
        const start = match.index;
        const end = start + match[0].length;
        if (overlapsSpan(markerSpans, start, end)) continue;
        const value = this.valueFor(match[0]);
        if (value !== undefined) mapped.push({ start, end, value, surrogate: match[0] });
      }
    }
    const edits: Array<{ start: number; end: number; value?: string; surrogate?: string }> = [...mapped];
    for (const [start, end] of tokenShapedSpans(text)) {
      if (overlapsSpan(markerSpans, start, end)) continue;
      if (mapped.some((edit) => edit.start < end && start < edit.end)) continue;
      edits.push({ start, end });
    }
    edits.sort((a, b) => a.start - b.start);
    let restored = ""; // unknown tokens left in place: exactly what restoreText returns
    let out = "";
    let cursor = 0;
    let restoredCount = 0;
    let unknownCount = 0;
    for (const edit of edits) {
      const between = text.slice(cursor, edit.start);
      restored += between;
      out += between;
      if (edit.value !== undefined && edit.surrogate !== undefined) {
        this.recordRestored(edit.value, edit.surrogate);
        const origin = this.restoreOriginFor(edit.surrogate);
        const value = markRestoredValue(edit.value, edit.surrogate, origin, restoreOpts.markers);
        restored += value;
        out += value;
        restoredCount++;
      } else {
        const token = text.slice(edit.start, edit.end);
        restored += token;
        out += unknownToken ?? token;
        unknownCount++;
      }
      cursor = edit.end;
    }
    restored += text.slice(cursor);
    out += text.slice(cursor);
    this.noteResiduals(restored);
    return { text: out, restoredCount, unknownCount };
  }

  /**
   * Restore surrogates → real values, but leave any token in `skip` untouched. The SSE restore's
   * per-event deep sweep uses this so a surrogate deliberately withheld from a tool-call argument is
   * not silently re-restored when the whole event object is mapped. See {@link createSseRestoreStream}.
   */
  /** Sanitize before inserting raw values, so token-like text in restored values is never rewritten. */
  private replaceUnknownTokens(
    text: string,
    opts: RestoreOptions,
    json = false,
    nested: ReadonlyArray<readonly [number, number]> = NO_SPANS,
  ): string {
    if (opts.unknownToken === undefined) return text;
    assertUnknownTokenPlaceholder(opts.unknownToken);
    const markers = completeRestoreMarkerSpans(text, opts.markers, { includeJsonEscaped: json });
    const known = [...text.matchAll(new RegExp(this.surrogate.pattern.source, "g"))]
      .filter((match) => this.valueFor(match[0]) !== undefined)
      .map((match) => [match.index, match.index + match[0].length] as const);
    let out = "";
    let cursor = 0;
    for (const [start, end] of tokenShapedSpans(text)) {
      if (overlapsSpan(markers, start, end) || overlapsSpan(known, start, end)) continue;
      this.residualSurrogates.add(text.slice(start, end));
      let replacement = opts.unknownToken;
      if (json) replacement = jsonStringEscape(replacement);
      if (json && overlapsSpan(nested, start, end)) replacement = jsonStringEscape(replacement);
      out += text.slice(cursor, start) + replacement;
      cursor = end;
    }
    return out + text.slice(cursor);
  }

  /**
   * Shared restore with a skip set: surrogates in `skip` are left verbatim, all others restore. The
   * per-event deep sweep uses this so a surrogate deliberately withheld from a tool-call argument is
   * not silently re-restored when the whole event object is mapped. See {@link createSseRestoreStream}.
   */
  private restoreTextExcept(text: string, skip: ReadonlySet<string>, opts: RestoreOptions = {}): string {
    if (opts.withheldToken !== undefined) assertUnknownTokenPlaceholder(opts.withheldToken);
    text = this.replaceUnknownTokens(text, opts);
    if (!this.hasSurrogates || !text) return text;
    const markerSpans = completeRestoreMarkerSpans(text, opts.markers);
    return text.replace(this.surrogate.pattern, (m, index: number) => {
      if (overlapsSpan(markerSpans, index, index + m.length)) return m;
      if (skip.has(m)) return m;
      const value = this.valueFor(m);
      if (value === undefined) return m;
      const origin = this.restoreOriginFor(m);
      // Prose withholding: a registry/env secret the model only ever saw as a placeholder is not
      // rehydrated into free text (closes the prose + transcript-echo leak). Only acts when the
      // caller supplies a withheld marker, so non-proxy restore stays a full round-trip.
      if (opts.withheldToken !== undefined && this.prosePolicyWithholds(origin)) return opts.withheldToken;
      this.recordRestored(value, m);
      return markRestoredValue(value, m, origin, opts.markers);
    });
  }

  /** Whether the prose policy withholds a mapped token of the given restore origin from free text. */
  private prosePolicyWithholds(origin: RestoreOrigin | undefined): boolean {
    switch (this.policy.restoreProse) {
      case "all":
        return false;
      case "none":
        return true;
      default: // "detected": rehydrate content-derived detections, withhold registry/env secrets
        return origin !== "detected";
    }
  }

  /**
   * Restore surrogates inside a (reassembled) tool-call argument fragment under `policy`. `all`
   * restores every mapped token; `none` restores none; `detected` restores detected-layer tokens
   * (content the agent already read locally) and keeps permanent-registry tokens as placeholders.
   * Every token left as a placeholder is added to `withheldSink` — the per-event deep sweep skips
   * those so it cannot re-restore them — and recorded in {@link withheldFromTools} for accounting.
   * Only complete tokens are acted on; a surrogate split across fragments is stitched back together
   * by the caller's `pending` reassembly before it reaches here, so split tokens are counted and
   * withheld/restored as a unit rather than silently passing through raw.
   */
  private restoreToolArgText(
    text: string,
    policy: RestoreIntoToolsPolicy,
    withheldSink: Set<string>,
    encoding: "json" | "raw" = "json",
  ): string {
    if (!this.hasSurrogates || !text) return text;
    return text.replace(this.surrogate.pattern, (m) => {
      const value = this.valueFor(m);
      if (value === undefined) return m; // unmapped placeholder — pass through untouched
      const restoreHere = policy === "all" || (policy === "detected" && this.provenanceFor(m) === "detected");
      if (restoreHere) {
        this.recordRestoredIntoTools(value, m);
        // A tool-argument fragment is JSON text that the client concatenates and parses, and the
        // surrogate always sits inside a string literal there. Splice the value in escaped for that
        // context — as restoreJsonText does for response bodies — or a value containing a newline,
        // `"`, or `\` (a PEM key, a quoted password, any multi-line file content the agent is
        // writing back) produces invalid JSON and the tool call is corrupted. Freeform (`raw`) input
        // is not JSON text, so the value goes in as-is.
        return encoding === "raw" ? value : jsonStringEscape(value);
      }
      withheldSink.add(m);
      this.recordWithheld(value, m);
      return m;
    });
  }

  /**
   * Restore a JSON response body. Surrogates only ever sit inside JSON string literals/keys (they
   * are substituted into strings on the way up), so they are swapped back in place with the restored
   * value escaped for its string context. That keeps the document valid even when a restored value
   * contains `"`, `\`, or a newline (a quoted password, a multi-line PEM key) — a raw `restoreText`
   * would break the literal — while leaving every other byte untouched. A JSON.parse/JSON.stringify
   * round-trip would instead silently round integers > 2^53 and reformat numbers. Falls back to raw
   * text restore for bodies that are not valid JSON.
   *
   * When a wire's {@link BufferedRestoreAdapter} is supplied, tool-call argument regions are subject
   * to the same restore-into-tools withholding as the streaming path under FICTA_RESTORE_INTO_TOOLS:
   * `none` keeps every surrogate a placeholder, `detected` (default) restores content-derived
   * detections but withholds registry secrets, and `all` restores everything. Without an adapter
   * (unknown wire) the blanket restore is kept — there is no shape knowledge to classify tool arguments.
   */
  restoreJson(
    body: string,
    adapter: BufferedRestoreAdapter = NOOP_BUFFERED_RESTORE_ADAPTER,
    opts: RestoreOptions = {},
  ): string {
    if ((!this.hasSurrogates && opts.unknownToken === undefined) || !body) {
      this.noteResiduals(body); // an empty vault still observes token debris in complete bodies
      return body;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return this.restoreText(body, opts);
    }
    return this.restoreJsonBody(body, adapter, parsed, this.toolPolicy(), opts);
  }

  /**
   * Shared implementation of the complete-payload restore, used by the buffered response path and by
   * the full-payload SSE replay events that re-send a finished tool call. It applies the
   * restore-into-tools withholding AND escapes each restored value for the JSON depth of the region
   * it sits in: a value inside a tool-argument region needs one more level than one in an ordinary
   * body string, because the OpenAI wires carry `arguments` as JSON text nested inside a JSON string
   * (Anthropic's `tool_use.input` is a real object, so it stays at one level and is unaffected).
   * Single-escaping there yields a body that parses while its tool arguments do not — the buffered
   * twin of the streamed-fragment corruption fixed in restoreToolArgText.
   */
  private restoreJsonBody(
    body: string,
    adapter: BufferedRestoreAdapter,
    parsed: unknown,
    policy: RestoreIntoToolsPolicy,
    opts: RestoreOptions = {},
  ): string {
    const regions = adapter.toolArgumentTexts(parsed);
    const rawRegions = adapter.rawToolTexts?.(parsed) ?? [];
    return this.restoreJsonText(
      body,
      this.collectWithheldToolTokens(rawRegions.length > 0 ? [...regions, ...rawRegions] : regions, policy),
      opts,
      nestedJsonStringSpans(body, regions, this.surrogate),
    );
  }

  /** The engine's restore-into-tools policy (shared with the streaming path). */
  private toolPolicy(): RestoreIntoToolsPolicy {
    return this.policy.restoreIntoTools;
  }

  /**
   * Surrogate tokens inside the tool-call argument regions of a parsed payload that the
   * restore-into-tools `policy` keeps as placeholders — the buffered/replay analogue of
   * {@link restoreToolArgText}. `all` withholds nothing (empty set → blanket restore); `none`
   * withholds every mapped token; `detected` withholds only permanent-registry tokens, letting
   * detected-layer tokens restore. Each withheld token is recorded in {@link withheldFromTools} so
   * the count spans buffered and streaming restore alike.
   */
  private collectWithheldToolTokens(regions: readonly string[], policy: RestoreIntoToolsPolicy): ReadonlySet<string> {
    if (policy === "all") return EMPTY_SKIP;
    let withheld: Set<string> | undefined;
    for (const region of regions) {
      for (const token of region.match(this.surrogate.pattern) ?? []) {
        if (policy === "detected" && this.provenanceFor(token) === "detected") continue; // will be restored
        const value = this.valueFor(token);
        if (value === undefined) continue;
        withheld ??= new Set();
        withheld.add(token);
        this.recordWithheld(value, token);
      }
    }
    return withheld ?? EMPTY_SKIP;
  }

  /**
   * In-place surrogate restore for JSON text, escaping each value for its string context. Tokens in
   * `skip` are left untouched — the buffered withhold path passes the tool-argument tokens here so
   * the body-wide restore cannot undo the withholding (mirror of {@link restoreTextExcept}).
   *
   * `nestedJsonSpans` names regions of `text` that are themselves JSON text inside a JSON string
   * (tool-call arguments on the OpenAI wires). A value restored there is two string contexts deep,
   * so it is escaped twice: once for the nested document the client parses out of the field, once
   * for the field's own literal. See {@link restoreJsonBody}.
   */
  restoreJsonText(
    text: string,
    skip: ReadonlySet<string> = EMPTY_SKIP,
    opts: RestoreOptions = {},
    nestedJsonSpans: ReadonlyArray<readonly [number, number]> = NO_SPANS,
  ): string {
    if (opts.unknownToken !== undefined) assertUnknownTokenPlaceholder(opts.unknownToken);
    const markerSpans = completeRestoreMarkerSpans(text, opts.markers, { includeJsonEscaped: true });
    const edits: Array<{ start: number; end: number; replacement: string }> = [];
    for (const match of text.matchAll(new RegExp(this.surrogate.pattern.source, "g"))) {
      const m = match[0],
        index = match.index;
      if (overlapsSpan(markerSpans, index, index + m.length) || skip.has(m)) continue;
      const value = this.valueFor(m);
      if (value === undefined) continue;
      const nested = overlapsSpan(nestedJsonSpans, index, index + m.length);
      const origin = this.restoreOriginFor(m);
      // Prose withholding for the content surface only — a nested span is a tool-call argument,
      // which the restore-into-tools policy (via `skip`) already governs. See restoreTextExcept.
      if (!nested && opts.withheldToken !== undefined && this.prosePolicyWithholds(origin)) {
        edits.push({ start: index, end: index + m.length, replacement: jsonStringEscape(opts.withheldToken) });
        continue;
      }
      if (nested) this.recordRestoredIntoTools(value, m);
      else this.recordRestored(value, m);
      const escaped = jsonStringEscape(markRestoredValue(value, m, origin, opts.markers));
      edits.push({ start: index, end: index + m.length, replacement: nested ? jsonStringEscape(escaped) : escaped });
    }
    if (opts.unknownToken !== undefined) {
      for (const [start, end] of tokenShapedSpans(text)) {
        if (overlapsSpan(markerSpans, start, end) || edits.some((edit) => edit.start < end && start < edit.end))
          continue;
        const token = text.slice(start, end);
        if (this.valueFor(token) !== undefined) continue;
        this.residualSurrogates.add(token);
        const escaped = jsonStringEscape(opts.unknownToken);
        edits.push({
          start,
          end,
          replacement: overlapsSpan(nestedJsonSpans, start, end) ? jsonStringEscape(escaped) : escaped,
        });
      }
    }
    edits.sort((a, b) => a.start - b.start);
    let out = "",
      cursor = 0;
    for (const edit of edits) {
      out += text.slice(cursor, edit.start) + edit.replacement;
      cursor = edit.end;
    }
    out += text.slice(cursor);
    this.noteResiduals(out); // callers pass complete JSON payloads (whole bodies / whole SSE records)
    return out;
  }

  /**
   * Fail-closed gate: how many registered/detected values are still present in an
   * already-redacted outbound body/text. Must be 0 before we forward. JSON redaction
   * intentionally only mutates strings/keys so primitive numbers keep their type; the raw
   * body backstop catches numeric-looking values that survived that semantic pass.
   */
  leakCount(body: string, preservePaths = true): number {
    return this.leakValues(body, preservePaths).length;
  }

  /**
   * Raw registered/detected values that still survive in already-redacted outbound text/body.
   * `preservePaths` must match the redaction pass for this surface so the fail-closed gate stays
   * consistent with it — a path-embedded value the engine chose to redact (header/body) is also
   * scanned for here, while the query surface keeps its path-preservation.
   */
  leakValues(body: string, preservePaths = true): string[] {
    if (!this.hasValues || !body) return [];
    const paths = this.preservesPaths(preservePaths);
    const strings: string[] = [];
    let masked: string | undefined;
    try {
      // Every string literal as written, so a value hidden behind a duplicate key is still scanned,
      // plus the literals inside JSON-text values (tool-call arguments), decoded once more so a value
      // escaped twice there is found too.
      const literals = jsonLiterals(body, false, false);
      if (!literals) throw new SyntaxError("not JSON");
      for (const literal of literals) {
        strings.push(literal.text);
        if (literal.kind !== "value" || literal.key === undefined || !JSON_TEXT_KEYS.has(literal.key)) continue;
        for (const inner of jsonTextLiterals(literal.text, false) ?? []) strings.push(inner.text);
      }
      masked = maskJsonStringLiterals(body);
    } catch {
      // Non-JSON: the whole raw body is scanned for any known value below.
    }
    // A minted token is opaque HMAC output, so a value "found" inside one is not a leak — most
    // notably a detected value like "FICTA" (the model narrating tokens) matches every token's
    // prefix, including its own replacement, and would otherwise block every follow-up turn. Text
    // that is only token-shaped is exempt just for its label (see tokenSpans).
    const stringSpans = strings.map((s) => this.tokenSpans(s));
    const bodySpans = masked === undefined ? this.tokenSpans(body) : NO_TOKEN_SPANS;
    const leaked: string[] = [];
    for (const v of this.orderedValues()) {
      const wordBounded = this.isWordBounded(v);
      const stringLeak = strings.some((s, i) =>
        containsKnownOutsidePaths(s, v, exemptSpansFor(stringSpans[i] ?? NO_TOKEN_SPANS, v), paths, wordBounded),
      );
      // For valid JSON, string contents are masked out, so the backstop scans only primitives and
      // matches a value as a complete token — never as a substring of a longer number (so a
      // registered `12345678` is not flagged inside an unrelated `99912345678`).
      const primitiveLeak =
        masked === undefined
          ? containsKnownOutsidePaths(body, v, exemptSpansFor(bodySpans, v), paths, wordBounded)
          : containsKnownPrimitive(masked, v);
      if (stringLeak || primitiveLeak) leaked.push(v);
    }
    return leaked;
  }

  /** True when text contains any known raw value, using the same matcher as redaction/leak gates. */
  containsKnownValue(text: string, preservePaths = true): boolean {
    if (!this.hasValues || !text) return false;
    const spans = this.tokenSpans(text);
    return this.orderedValues().some((value) =>
      containsKnownOutsidePaths(
        text,
        value,
        exemptSpansFor(spans, value),
        this.preservesPaths(preservePaths),
        this.isWordBounded(value),
      ),
    );
  }

  /**
   * Distinct minted surrogate tokens present in `text` that this view can map back to a value — i.e. the
   * exact allow-list the model may reference. Filtered by {@link valueFor} so a stray FICTA_-shaped token
   * that isn't a real surrogate is never advertised as one. Used to build the preserve-literals prompt.
   */
  surrogatesIn(text: string): string[] {
    if (!this.hasSurrogates || !text) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    const re = new RegExp(this.surrogate.pattern.source, "g");
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      const token = m[0];
      if (seen.has(token)) continue;
      seen.add(token);
      if (this.valueFor(token) !== undefined) out.push(token);
    }
    return out;
  }

  /**
   * Distinct surrogate-shaped tokens in `text` (under this view's strategy) that no layer maps yet.
   * A keyed scope with a persistent store looks these up there before a restore.
   */
  unmappedSurrogatesIn(text: string): string[] {
    if (!text) return [];
    const out = new Set<string>();
    for (const match of text.matchAll(new RegExp(this.surrogate.pattern.source, "g"))) {
      if (this.valueFor(match[0]) === undefined) out.add(match[0]);
    }
    return [...out];
  }

  protected assertEntitySurrogateAvailable(item: VaultEntityValue, surrogate: EntitySurrogate): void {
    for (const layer of this.layers) {
      const owner = layer.entityTagOwner(surrogate.entityTag);
      if (owner !== undefined && owner !== item.entityId) {
        throw new RedactionInvariantError("entity-family entity-tag collision");
      }
    }
    const existingValue = this.valueFor(surrogate.token);
    if (existingValue !== undefined && existingValue !== item.value) {
      throw new RedactionInvariantError("entity-family complete-token collision");
    }
  }

  private recordRestored(value: string, surrogate: string): void {
    this.restored.add(value);
    this.restoredSurrogates.set(value, surrogate);
  }

  private recordWithheld(value: string, surrogate: string): void {
    this.withheldFromTools.add(value);
    this.withheldSurrogates.set(value, surrogate);
  }

  private recordRestoredIntoTools(value: string, surrogate: string): void {
    this.recordRestored(value, surrogate);
    this.restoredIntoTools.add(value);
  }

  /**
   * A TransformStream that restores surrogates in a streamed response. Holds back a short tail
   * each chunk so a surrogate split across chunk boundaries is never emitted half-restored.
   */
  restoreStream(opts: RestoreOptions = {}): TransformStream<Uint8Array, Uint8Array> {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    if (opts.unknownToken !== undefined) assertUnknownTokenPlaceholder(opts.unknownToken);
    const HOLD = this.surrogate.maxLength - 1; // max partial surrogate; a full token is maxLength chars
    let buf = "";
    // Residuals are scanned on the EMITTED output, not the working buffer: the buffer tail can end
    // mid-token, and an incomplete token must not be classified until its right context has arrived.
    const residuals = this.residualScanner();
    const sanitizer = createRestoreMarkerSanitizer(opts.markers, false);
    const decode = (chunk?: Uint8Array): string => {
      const text = chunk ? decoder.decode(chunk, { stream: true }) : decoder.decode();
      if (!sanitizer) return text;
      return chunk ? sanitizer.feed(text) : sanitizer.feed(text) + sanitizer.end();
    };
    return new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, controller) => {
        // Restore complete surrogates in the full buffer; only a partial token can remain at the tail.
        if (opts.unknownToken !== undefined) {
          const { emit, hold } = splitForPotentialSurrogate(buf + decode(chunk), this.surrogate, true);
          const restored = this.restoreTextExcept(emit, EMPTY_SKIP, opts);
          residuals.feed(restored);
          if (restored) controller.enqueue(encoder.encode(restored));
          buf = hold;
          return;
        }
        buf = this.restoreTextExcept(buf + decode(chunk), EMPTY_SKIP, opts);
        if (buf.length > HOLD) {
          const emitted = buf.slice(0, buf.length - HOLD);
          residuals.feed(emitted);
          controller.enqueue(encoder.encode(emitted));
          buf = buf.slice(buf.length - HOLD);
        }
      },
      flush: (controller) => {
        buf = this.restoreTextExcept(buf + decode(), EMPTY_SKIP, opts);
        residuals.feed(buf);
        residuals.end();
        if (buf) controller.enqueue(encoder.encode(buf));
      },
    });
  }

  /**
   * SSE restore for provider streams that carry text/tool-call arguments as JSON string fragments.
   * A surrogate can be split across adjacent SSE events even when the raw bytes are not adjacent;
   * the provider-specific `adapter` (see wire-restore.ts) names which semantic fragments to buffer
   * until they can be restored. The vault owns only the generic, provider-agnostic SSE mechanics.
   */
  restoreEventStream(
    adapter: SseRestoreAdapter,
    buffered: BufferedRestoreAdapter = NOOP_BUFFERED_RESTORE_ADAPTER,
    opts: RestoreOptions = {},
  ): TransformStream<Uint8Array, Uint8Array> {
    // Restore-into-tools policy (default `detected`): surrogates the model placed inside a tool-call
    // argument are handled by provenance. A registry secret restored there would hand the real value
    // to whatever the agent executes (a `curl`, a file write) — and the model only ever saw its
    // placeholder — so those stay withheld; a detected-layer value (content the agent already read
    // locally) restores, since withholding it only corrupts files without denying the model anything
    // it lacked. `all` restores everything, `none` withholds everything. The `buffered` adapter
    // extends the same policy to full-payload replay events (deltas already withheld must not be
    // restored when the provider re-sends the completed tool call).
    const policy = this.policy.restoreIntoTools;
    // Highlight markers (the trace-demo hint that drives a caller UI's show/hide toggle) belong on
    // human-facing assistant output — the `kind: "text"` streamed fragments the UI renders and their
    // sibling fields (e.g. `reasoning_content`) in the SAME event. They must NOT land on events that
    // merely echo the request back: `response.created` / `response.in_progress` carry the request
    // `instructions` (surrogates the model never generated), and highlighting those decorates a field
    // the UI never surfaces. The split is by path in restoreSseRecord: the fragment path restores with
    // markers (`displayText` + the marker-aware `restoreExcept`), the no-fragment metadata/replay path
    // restores plainly (`plainText` + `restoreJsonExcept`). `[DONE]` and flushed tails use `plainText`.
    // Non-scanning restores: SSE fragment reassembly calls these on pending-tail + fragment text
    // whose end can be mid-token, so residual observation happens on the encoded OUTPUT instead
    // (every emitted byte funnels through the stream's single encode point).
    if (opts.unknownToken !== undefined) assertUnknownTokenPlaceholder(opts.unknownToken);
    const plainOpts = { unknownToken: opts.unknownToken };
    const plainText = (text: string) => this.restoreTextExcept(text, EMPTY_SKIP, plainOpts);
    const displayText = opts.markers ? (text: string) => this.restoreTextExcept(text, EMPTY_SKIP, opts) : plainText;
    return createSseRestoreStream(
      plainText,
      adapter,
      this.surrogate,
      {
        withhold: policy !== "all",
        // Fragment-path deep sweep over sibling fields: marker-aware so it decorates a genuinely
        // restored sibling and skips surrogates already wrapped by the fragment loop's markers.
        restoreExcept: (text, skip) => this.restoreTextExcept(text, skip, opts),
        // No-fragment metadata/replay path (the request-echo events): plain, so `instructions` and
        // other non-output fields are restored without highlight decoration.
        restoreReplayJson: (text, data) => this.restoreJsonBody(text, buffered, data, policy, plainOpts),
        restoreToolArg: (text, withheldSink, encoding) =>
          this.restoreToolArgText(this.replaceUnknownTokens(text, plainOpts, true), policy, withheldSink, encoding),
      },
      displayText,
      this.residualScanner(),
      opts.unknownToken !== undefined,
      createRestoreMarkerSanitizer(opts.markers, true),
    );
  }
}

/**
 * The permanent vault: registered/launch-time values (registered secrets), loaded once and shared
 * across every request. Behaviour is identical to the pre-scope single vault — this is what keeps
 * the CLI paradigm (protect codex/pi/claude from leaking registered secrets) working unchanged.
 * Request-time detected PII must NOT be registered here; open a {@link ScopedVault} via
 * {@link beginScope} so detected values live and die with a single request.
 */
export class Vault extends VaultView {
  private readonly permanent: SurrogateTable;

  constructor(
    values: ReadonlyArray<VaultValue> = [],
    surrogate: SurrogateStrategy = surrogateStrategy(),
    policy: VaultPolicy = DEFAULT_VAULT_POLICY,
  ) {
    const permanent = new SurrogateTable(surrogate, "permanent");
    permanent.register(values);
    super([permanent], policy);
    this.permanent = permanent;
  }

  get size(): number {
    return this.permanent.size;
  }

  /** Register additional permanent values (launch-time registry ingress only). See {@link SurrogateTable.register}. */
  register(values: ReadonlyArray<VaultValue>): number {
    return this.permanent.register(values);
  }

  /** Apply structured registry matching policy after the flattened values enter the permanent table. */
  setWordBounded(value: string, wordBounded: boolean): void {
    this.permanent.setWordBounded(value, wordBounded);
  }

  /**
   * Open a per-request scope: an ephemeral detected-PII layer stacked over this permanent vault,
   * sharing its {@link SurrogateStrategy}. Detected values register into the scope only and are
   * discarded when the scope is dropped, so they neither grow the permanent vault nor leak across
   * requests. Restore/leak/redact in the scope consult detected-then-permanent.
   *
   * Pass `detected` and `registryDerived` to stack existing persistent (e.g. per-thread) layers
   * instead of fresh ones: the view itself stays per-request (its `restored` accounting is fresh)
   * while both value↔surrogate dictionaries are shared across the scope key's requests.
   */
  beginScope(detected?: SurrogateTable, registryDerived?: SurrogateTable, protectionContextId?: string): ScopedVault {
    return new ScopedVault(this.permanent, detected, registryDerived, protectionContextId, this.policy);
  }

  /** A detached detected-PII layer sharing this vault's strategy, for persistent keyed scopes. */
  newDetectedLayer(): SurrogateTable {
    return new SurrogateTable(this.permanent.surrogate, "detected");
  }

  /** A detached registry-derived layer for persistent keyed scopes, with permanent provenance. */
  newRegistryDerivedLayer(): SurrogateTable {
    return new SurrogateTable(this.permanent.surrogate, "permanent");
  }
}

/**
 * A request-scoped vault: an ephemeral detected-value layer over the shared permanent vault. Created
 * per request via {@link Vault.beginScope}; detection registers into the detected layer, and the
 * whole scope (with its detected surrogates) is garbage-collected when the request handler returns.
 * This bounds memory and — because the detected `toVal` is private to the scope — prevents one
 * request's PII from being restored into another request's response.
 */
export class ScopedVault extends VaultView {
  private readonly detected: SurrogateTable;
  private readonly registryDerived: SurrogateTable;
  private readonly userProtected: SurrogateTable;

  constructor(
    permanent: SurrogateTable,
    detected: SurrogateTable = new SurrogateTable(permanent.surrogate, "detected"),
    registryDerived: SurrogateTable = new SurrogateTable(permanent.surrogate, "permanent"),
    private readonly protectionContextId?: string,
    policy: VaultPolicy = DEFAULT_VAULT_POLICY,
  ) {
    const userProtected = new SurrogateTable(permanent.surrogate, "permanent", "user");
    // Registry-derived forms (e.g. the caps twin of a registered secret found in a request body)
    // live in a separate layer because they ARE the registry secret in another casing. The layer is
    // request-owned by default and may be shared by a keyed scope; either way its `permanent`
    // provenance makes the `detected` restore-into-tools policy withhold variants exactly like the
    // canonical form. Ordered before `detected` so registry authority wins a duplicate (first match).
    super([userProtected, registryDerived, detected, permanent], policy); // all share one strategy → same surrogates
    this.detected = detected;
    this.registryDerived = registryDerived;
    this.userProtected = userProtected;
  }

  /** Register request-detected values into the ephemeral layer only (never the permanent vault). */
  register(values: ReadonlyArray<VaultValue>): number {
    return this.detected.register(values);
  }

  /**
   * How a value this scope already maps should be matched again: at word boundaries only (as it
   * was admitted), and under which registered entities it was rendered (so it keeps its linked
   * entity token rather than falling back to a literal one).
   */
  retainedSurface(value: string): {
    readonly wordBounded: boolean;
    readonly registryEntities: readonly TableEntityMapping[];
  } {
    return { wordBounded: this.isWordBounded(value), registryEntities: this.registryDerived.entityMappings(value) };
  }

  /**
   * Register an explicit caller-selected value in a request-local permanent-provenance layer. A caller
   * re-seeds this layer from its own durable state on every request, so removing a selection takes
   * effect immediately without mutating the process registry or a persistent keyed detector layer.
   */
  registerUserProtectedSurface(value: VaultValue, addMatchForm: boolean): string {
    if (addMatchForm) this.userProtected.addMatchForm(value);
    else this.userProtected.ensureToken(value);
    const token = this.userProtected.toSur.get(value.value);
    if (token === undefined) throw new Error("user-protected surface did not mint a surrogate");
    return token;
  }

  /**
   * Register one resolver-owned surface in its authority layer and return its deterministic token.
   * Clipped residuals request dictionary-only admission so they cannot pollute future body-wide scans.
   */
  registerResolvedSurface(value: VaultValue, authority: "registry" | "detected", addMatchForm: boolean): string {
    const layer = authority === "registry" ? this.registryDerived : this.detected;
    if (addMatchForm) layer.addMatchForm(value);
    else layer.ensureToken(value);
    const token = layer.toSur.get(value.value);
    if (token === undefined) throw new Error("resolved surface did not mint a surrogate");
    return token;
  }

  /** Register one exact entity surface under its context-bounded composite identity. */
  registerResolvedEntitySurface(
    value: VaultEntityValue,
    authority: "registry" | "detected",
    addMatchForm: boolean,
  ): string {
    const mintEntity = this.surrogate.mintEntity;
    if (!mintEntity || !this.protectionContextId) {
      throw new RedactionInvariantError("entity-family rendering requires a trusted protection context");
    }
    const surrogate = mintEntity({
      protectionContextId: this.protectionContextId,
      entityId: value.entityId,
      entityType: value.entityType,
      exactSurface: value.value,
    });
    this.assertEntitySurrogateAvailable(value, surrogate);
    const layer = authority === "registry" ? this.registryDerived : this.detected;
    const existing = layer.entityToken(value.entityId, value.value);
    if (existing !== undefined && existing !== surrogate.token) {
      throw new RedactionInvariantError("entity-family context changed for a retained mapping");
    }
    if (addMatchForm) layer.addMatchForm(value);
    else layer.ensureToken(value);
    layer.ensureEntityToken(value, surrogate);
    return existing ?? surrogate.token;
  }

  /** Whether a resolver claim is outside existing surrogate tokens and preserved filesystem paths. */
  isRedactableRange(text: string, start: number, end: number, preservePaths = true): boolean {
    if (overlapsSpan(exemptSpansFor(this.tokenSpans(text), text.slice(start, end)), start, end)) return false;
    return !isInsidePathLikeToken(text, start, end, text.slice(start, end), this.preservesPaths(preservePaths));
  }

  /** Count of ephemeral values detected in this request (the permanent layer is excluded). */
  get detectedSize(): number {
    return this.detected.size;
  }
}

interface SseField {
  raw: string;
  name?: string;
  value?: string;
}

interface SseRecord {
  fields: SseField[];
  data?: string;
  eventName?: string;
}

interface PendingSseFragment {
  value: string;
  restore?: (text: string) => string;
  eventName?: string;
  flushData: (value: string) => Record<string, unknown>;
}

export interface StreamingTextFragment extends PendingSseFragment {
  /**
   * Whether this fragment carries human-facing assistant text (`"text"`) or the arguments of a
   * tool/function call (`"tool"`). Tool fragments are the exfil-sensitive channel: a restored
   * surrogate here is executed by the agent. The wire adapters classify each fragment; the restore
   * loop uses it to decide whether to withhold restoration. See {@link ToolRestorePolicy}.
   */
  kind: "text" | "tool";
  /**
   * How a tool fragment's text is read by the client: `json` (default) is JSON text the client
   * concatenates and parses (function-call arguments), so a restored value is escaped for that
   * nested string context; `raw` is freeform input used as-is (a Codex `apply_patch` body), so a
   * restored value is spliced in unescaped. Withholding is identical for both.
   */
  encoding?: "json" | "raw";
  /**
   * The provider sends no more text under this key (Gemini puts `finishReason` in the same event as
   * the last text). Nothing is held back as a possible surrogate prefix: a held tail could only be
   * flushed after the event that finished the block, where a client may no longer read it.
   */
  final?: boolean;
  key: string;
  setValue: (value: string) => void;
}

/**
 * Provider-specific knowledge the generic SSE restore needs: which fields in a parsed event are
 * incremental text fragments to accumulate/restore, and which events signal a logical end (so any
 * held partial surrogate can be flushed). Implemented per wire in wire-restore.ts.
 */
export interface SseRestoreAdapter {
  fragments(data: unknown, eventName?: string): StreamingTextFragment[];
  stopPrefixes(data: unknown): string[];
}

/**
 * Provider-specific knowledge for complete (non-delta) payloads: the raw text regions that carry
 * tool-call arguments, so restore-into-tools withholding covers the buffered response path and
 * full-payload SSE replay events (e.g. openai-responses `response.completed`) — not just streamed
 * deltas. Regions are scanned for surrogate tokens, never rewritten. Implemented per wire in
 * wire-restore.ts.
 */
export interface BufferedRestoreAdapter {
  /** Tool-call arguments carried as JSON text inside a JSON string (restored values escaped twice). */
  toolArgumentTexts(body: unknown): string[];
  /**
   * Tool input that is not JSON text — freeform input (`apply_patch`) or a structured command — so it
   * is withheld under the same policy but restored values keep ordinary single escaping.
   */
  rawToolTexts?(body: unknown): string[];
}

/** No shape knowledge: nothing is classified as a tool argument, so the blanket restore is kept. */
export const NOOP_BUFFERED_RESTORE_ADAPTER: BufferedRestoreAdapter = { toolArgumentTexts: () => [] };

/**
 * Restore-into-tools policy for the SSE restore. When `withhold` is true, surrogates that appear in
 * a tool-call argument fragment are resolved by `restoreToolArg`, which restores the tokens the
 * policy permits (all, or detected-layer only) and leaves the rest as placeholders so a placeholder
 * reaches the executed tool, never the real secret. Crucially the tool path takes the SAME
 * cross-fragment reassembly as text: `restoreToolArg` runs on the reassembled `pending`+fragment
 * text, so a surrogate split across several `input_json_delta` chunks is stitched back to a whole
 * token before the per-token decision — the split-token bug that let placeholder pieces pass through
 * verbatim (and never counted) onto disk. Each token it withholds is added to `withheldSink` so the
 * per-event deep sweep (`restoreExcept`) cannot re-restore it, and counted for caller-facing stats.
 */
interface ToolRestorePolicy {
  withhold: boolean;
  restoreExcept: (text: string, skip: ReadonlySet<string>) => string;
  /**
   * Complete (non-delta) event payload restore: applies the same tool-argument withholding as the
   * fragment path and escapes restored values for the JSON depth they sit at, so a replayed tool
   * call is neither un-withheld nor corrupted (see {@link VaultView.restoreJsonBody}). Runs under
   * every policy — `all` withholds nothing but still needs the nested-context escaping.
   */
  restoreReplayJson: (text: string, data: unknown) => string;
  /** Restore a reassembled tool-argument fragment per policy; withheld tokens go to `withheldSink`. */
  restoreToolArg: (text: string, withheldSink: Set<string>, encoding: "json" | "raw") => string;
}

function createSseRestoreStream(
  restoreText: (text: string) => string,
  adapter: SseRestoreAdapter,
  surrogate: SurrogateStrategy,
  tool: ToolRestorePolicy,
  /** Restore used for human-facing `kind: "text"` fragments only. Defaults to the plain `restoreText`;
   *  the highlight-marker variant is threaded here so decoration never lands on non-text fields. */
  restoreDisplayText: (text: string) => string = restoreText,
  /** Residual-surrogate observer fed every emitted byte (tokens never split across emitted records:
   *  fragment reassembly stitches them before emission), finalized when the stream flushes. */
  residuals?: { feed(text: string): void; end(): void },
  guardUnknown = false,
  /** Removes model-written restore markers from raw upstream text before any record is restored. */
  sanitizer?: RestoreMarkerSanitizer,
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const pending = new Map<string, PendingSseFragment>();
  let buf = "";

  const encode = (text: string, controller: TransformStreamDefaultController<Uint8Array>): void => {
    if (!text) return;
    residuals?.feed(text);
    controller.enqueue(encoder.encode(text));
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const text = decoder.decode(chunk, { stream: true });
      buf += sanitizer ? sanitizer.feed(text) : text;
      for (;;) {
        const boundary = findSseRecordBoundary(buf);
        if (!boundary) break;
        const record = buf.slice(0, boundary.index + boundary.length);
        buf = buf.slice(boundary.index + boundary.length);
        encode(
          restoreSseRecord(record, pending, restoreText, adapter, surrogate, tool, restoreDisplayText, guardUnknown),
          controller,
        );
      }
    },
    flush(controller) {
      const text = decoder.decode();
      buf += sanitizer ? sanitizer.feed(text) + sanitizer.end() : text;
      if (buf) {
        encode(
          restoreSseRecord(buf, pending, restoreText, adapter, surrogate, tool, restoreDisplayText, guardUnknown),
          controller,
        );
      }
      encode(flushPendingSseFragments(pending, restoreText), controller);
      residuals?.end();
    },
  });
}

function restoreSseRecord(
  record: string,
  pending: Map<string, PendingSseFragment>,
  restoreText: (text: string) => string,
  adapter: SseRestoreAdapter,
  surrogate: SurrogateStrategy,
  tool: ToolRestorePolicy,
  restoreDisplayText: (text: string) => string,
  guardUnknown = false,
): string {
  const parsed = parseSseRecord(record);
  if (parsed.data?.trim() === "[DONE]") {
    return flushPendingSseFragments(pending, restoreText) + restoreText(record);
  }

  let data: unknown;
  if (parsed.data !== undefined) {
    try {
      data = JSON.parse(parsed.data);
    } catch {
      // A malformed event ends any reassembly: held pieces must not be joined to a later event's.
      return flushPendingSseFragments(pending, restoreText) + restoreSseRecordLines(record, restoreText);
    }
  }

  let prefix = "";
  for (const stopPrefix of adapter.stopPrefixes(data)) {
    prefix += flushPendingSseFragments(pending, restoreText, stopPrefix);
  }

  const fragments = adapter.fragments(data, parsed.eventName);
  if (fragments.length === 0) {
    // No incremental fragments to reassemble. If the event body parsed as JSON, restore surrogates
    // inside its `data:` payload in place (escaping each restored value for the depth of the string
    // context it sits in) so numbers and formatting survive untouched; otherwise fall back to a raw
    // text restore. Replay
    // events (e.g. openai-responses `response.completed` / `output_item.done`) re-send COMPLETE
    // tool-call arguments here, so the same withhold policy that held back every delta must hold
    // back the replay too — otherwise the final event would hand the sink the real secret anyway.
    if (data === undefined) return prefix + restoreSseRecordLines(record, restoreText);
    return prefix + renderSseRecordRawData(parsed, tool.restoreReplayJson(parsed.data ?? "", data));
  }

  // Tokens withheld from tool-call arguments in this event; the deep sweep below must not restore
  // them either (a single delta can carry a whole surrogate, not just a split fragment).
  const withheld = tool.withhold ? new Set<string>() : undefined;
  const emitted: string[] = [];
  for (const fragment of fragments) {
    // Tool fragments take the SAME pending-reassembly as text: a surrogate split across several
    // `input_json_delta` chunks is stitched back to a whole token here, then `restoreToolArg`
    // makes the per-token restore/withhold decision on the complete token. Under withhold this is
    // the fix for split-token pass-through — a partial fragment can no longer slip a placeholder
    // piece through unrestored and uncounted.
    //
    // Tool fragments route here under EVERY policy, `all` included: their content is nested JSON
    // that the client concatenates and parses, so a restored value has to be escaped for that
    // context regardless of whether anything is being withheld. The blanket restore would splice it
    // in raw and a value carrying a newline, `"`, or `\` would corrupt the tool call. `withheld`
    // stays undefined under `all`, so the deep sweep below keeps its existing behaviour.
    const toolSink = withheld ?? new Set<string>();
    const restore =
      fragment.kind === "tool"
        ? (text: string) => tool.restoreToolArg(text, toolSink, fragment.encoding ?? "json")
        : fragment.kind === "text"
          ? restoreDisplayText
          : restoreText;
    const combined = (pending.get(fragment.key)?.value ?? "") + fragment.value;
    const split = guardUnknown && !fragment.final ? splitForPotentialSurrogate(combined, surrogate, true) : undefined;
    const restored = restore(split ? split.emit : combined);
    const { emit, hold } = fragment.final
      ? { emit: restored, hold: "" }
      : split
        ? { emit: restored, hold: split.hold }
        : splitForPotentialSurrogate(restored, surrogate);
    if (hold)
      pending.set(fragment.key, {
        value: hold,
        eventName: fragment.eventName,
        flushData: fragment.flushData,
        restore: guardUnknown ? restore : undefined,
      });
    else pending.delete(fragment.key);
    emitted.push(emit);
    // Exclude already-restored fragments from the sibling sweep. Restored values can themselves
    // contain token-shaped literals, which must not be restored or sanitized a second time.
    fragment.setValue("");
  }

  // Fragment fields are temporarily empty (any partial-surrogate tail lives in `pending`), so a
  // deep restore over the parsed record only touches sibling fields the adapter does not name
  // (e.g. an OpenAI delta's reasoning_content/refusal). Those siblings are still assistant output, so
  // this fragment-path sweep restores WITH markers (`restoreExcept`/`displayText` are marker-aware:
  // they decorate a genuinely restored sibling and skip surrogates already wrapped by the fragment
  // loop above). JSON serialization re-escapes them. The deep sweep also skips withheld tokens
  // repeated in sibling fields so it cannot undo the withholding.
  const deepRestore =
    withheld && withheld.size > 0 ? (text: string) => tool.restoreExcept(text, withheld) : restoreDisplayText;
  const restoredData = mapStrings(data, deepRestore);
  for (const [index, fragment] of adapter.fragments(restoredData, parsed.eventName).entries()) {
    fragment.setValue(emitted[index] ?? "");
  }
  return prefix + renderSseJsonRecord(parsed, restoredData);
}

/**
 * Restore an SSE record that is not JSON, line by line, without breaking its framing. A restored
 * value with a line break in a `data:` line is split over several `data:` lines, which the client
 * joins back with `\n`. Any other line is restored only when the result stays on one line.
 */
function restoreSseRecordLines(record: string, restoreText: (text: string) => string): string {
  const eol = record.includes("\r\n") ? "\r\n" : "\n";
  return record.replace(/^([^\r\n]*)/gm, (line: string) => {
    if (!line) return line;
    const data = /^data:( ?)/.exec(line);
    if (data) {
      const restored = restoreText(line.slice(data[0].length));
      return restored
        .split(/\r\n|\r|\n/)
        .map((part) => `data:${data[1]}${part}`)
        .join(eol);
    }
    const restored = restoreText(line);
    return /[\r\n]/.test(restored) ? line : restored;
  });
}

function flushPendingSseFragments(
  pending: Map<string, PendingSseFragment>,
  restoreText: (text: string) => string,
  keyPrefix = "",
): string {
  let out = "";
  for (const [key, fragment] of pending) {
    if (keyPrefix && !key.startsWith(keyPrefix)) continue;
    const value = (fragment.restore ?? restoreText)(fragment.value);
    if (value) out += renderSseDataEvent(fragment.eventName, fragment.flushData(value));
    pending.delete(key);
  }
  return out;
}

function splitForPotentialSurrogate(
  text: string,
  surrogate: SurrogateStrategy,
  guardUnknown = false,
): { emit: string; hold: string } {
  if (guardUnknown) {
    // Wait for right context even after a full token: the next delta may mutate its suffix or
    // complete a whitespace-split reference. Bound the retained tail for adversarial output.
    const tail = text.slice(-160);
    const candidate = tail.match(/(?<![0-9A-Za-z_])ficta_[0-9A-Za-z_*]*(?:\s[0-9A-Fa-f]*)?$/iu);
    if (candidate) {
      const at = text.length - tail.length + (candidate.index ?? 0);
      return { emit: text.slice(0, at), hold: text.slice(at) };
    }
    for (let length = 5; length > 0; length--) {
      if ("ficta_".startsWith(text.slice(-length).toLowerCase()))
        return { emit: text.slice(0, -length), hold: text.slice(-length) };
    }
  }
  const max = Math.min(surrogate.maxLength - 1, text.length);
  for (let length = max; length > 0; length -= 1) {
    const suffix = text.slice(text.length - length);
    if (surrogate.isPotentialPrefix(suffix)) {
      return { emit: text.slice(0, text.length - length), hold: suffix };
    }
  }
  return { emit: text, hold: "" };
}

function findSseRecordBoundary(text: string): { index: number; length: number } | undefined {
  const candidates = [
    { index: text.indexOf("\r\n\r\n"), length: 4 },
    { index: text.indexOf("\n\n"), length: 2 },
    { index: text.indexOf("\r\r"), length: 2 },
  ].filter((candidate) => candidate.index !== -1);
  return candidates.sort((a, b) => a.index - b.index)[0];
}

function parseSseRecord(record: string): SseRecord {
  const body = record.replace(/(?:\r\n\r\n|\n\n|\r\r)$/, "");
  const lines = body ? body.split(/\r\n|\n|\r/) : [];
  const fields = lines.map(parseSseField);
  const data = fields
    .filter((field) => field.name === "data")
    .map((field) => field.value ?? "")
    .join("\n");
  let eventName: string | undefined;
  for (const field of fields) if (field.name === "event") eventName = field.value;
  return { fields, data: data || undefined, eventName };
}

function parseSseField(line: string): SseField {
  if (line.startsWith(":")) return { raw: line };
  const colon = line.indexOf(":");
  if (colon === -1) return { raw: line, name: line, value: "" };
  const name = line.slice(0, colon);
  const rawValue = line.slice(colon + 1);
  const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;
  return { raw: line, name, value };
}

function renderSseJsonRecord(record: SseRecord, data: unknown): string {
  return renderSseRecordRawData(record, JSON.stringify(data));
}

/** Re-render an SSE record, replacing its `data:` field(s) with already-serialized JSON text. */
function renderSseRecordRawData(record: SseRecord, dataText: string): string {
  const lines = record.fields.filter((field) => field.name !== "data").map((field) => field.raw);
  lines.push(`data: ${dataText}`);
  return `${lines.join("\n")}\n\n`;
}

function renderSseDataEvent(eventName: string | undefined, data: unknown): string {
  const lines = eventName ? [`event: ${eventName}`] : [];
  lines.push(`data: ${JSON.stringify(data)}`);
  return `${lines.join("\n")}\n\n`;
}

/**
 * Spans of already-minted surrogate tokens in `text`. A value occurrence overlapping one must be
 * left alone on both sides of the fail-closed gate: rewriting inside a token corrupts it (breaking
 * restore of the token it belongs to), and matching inside one is a false leak — the token is
 * opaque HMAC output whose characters say nothing about the value's presence. The canonical
 * offender is a detected value that is itself a token substring (e.g. Presidio tagging the word
 * "FICTA" in a transcript where the model discussed its own tokens): replacing it re-introduces
 * the value inside its own surrogate, which un-guarded leak scanning then flags on every turn.
 */
interface TokenSpans {
  readonly all: ReadonlyArray<readonly [number, number]>;
  readonly strict: ReadonlyArray<readonly [number, number]>;
}

/**
 * Shorter values keep the whole-token exemption even in unmapped tokens: a few hex or base32
 * characters turn up by chance in any opaque tail, and the leak gate fails closed on a match.
 */
const MIN_VALUE_IN_UNMAPPED_TOKEN = 8;

/** The exempt spans that apply to `value` (see {@link VaultView.tokenSpans}). */
function exemptSpansFor(spans: TokenSpans, value: string): ReadonlyArray<readonly [number, number]> {
  return value.length < MIN_VALUE_IN_UNMAPPED_TOKEN ? spans.all : spans.strict;
}

function surrogateSpans(text: string, pattern: RegExp): ReadonlyArray<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = [];
  const re = new RegExp(pattern.source, "g");
  for (let m = re.exec(text); m !== null; m = re.exec(text)) spans.push([m.index, m.index + m[0].length]);
  return spans.length === 0 ? NO_SPANS : spans;
}

function entitySurfaceKey(entityId: string, surface: string): string {
  return JSON.stringify([entityId, surface]);
}

const NO_SPANS: ReadonlyArray<readonly [number, number]> = [];
const NO_TOKEN_SPANS: TokenSpans = { all: NO_SPANS, strict: NO_SPANS };

/**
 * Spans of `text` (in text order) whose contents are one of `regions` — the tool-argument strings a
 * {@link BufferedRestoreAdapter} named in the parsed payload. Locating them in the raw text is what
 * lets the restore escape by position instead of by token: the same surrogate can appear both inside
 * a tool argument and in ordinary assistant text in one body, and each occurrence needs the escaping
 * of the context it actually sits in.
 *
 * The scan walks string literals and compares each DECODED literal against the region set, so it
 * matches whatever escaping the provider emitted rather than assuming JSON.stringify's. Literals
 * carrying no surrogate are skipped without decoding, and a payload whose regions carry no surrogate
 * costs nothing. Two byte-identical literals where only one is a tool argument would both be marked;
 * that over-escapes a value into a visible `\n` rather than producing invalid JSON, so the ambiguity
 * fails in the safe direction.
 */
function nestedJsonStringSpans(
  text: string,
  regions: readonly string[],
  surrogate: SurrogateStrategy,
): ReadonlyArray<readonly [number, number]> {
  if (regions.length === 0) return NO_SPANS;
  const wanted = new Set<string>();
  for (const region of regions)
    if (region.match(surrogate.pattern) || tokenShapedSpans(region).length > 0) wanted.add(region);
  if (wanted.size === 0) return NO_SPANS;

  const spans: Array<readonly [number, number]> = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (text[cursor] !== '"') {
      cursor += 1;
      continue;
    }
    const open = cursor;
    cursor += 1;
    while (cursor < text.length && text[cursor] !== '"') cursor += text[cursor] === "\\" ? 2 : 1;
    if (cursor >= text.length) break; // unterminated literal: malformed payload, nothing more to mark
    const close = cursor;
    cursor += 1;
    const literal = text.slice(open, close + 1);
    if (!literal.match(surrogate.pattern) && tokenShapedSpans(literal).length === 0) continue; // no surrogate inside: escaping depth is moot
    let decoded: unknown;
    try {
      decoded = JSON.parse(literal);
    } catch {
      continue;
    }
    if (typeof decoded === "string" && wanted.has(decoded)) spans.push([open + 1, close]);
  }
  return spans.length === 0 ? NO_SPANS : spans;
}

/** Whether [start, end) overlaps any of the (ordered) excluded spans. */
function overlapsSpan(spans: ReadonlyArray<readonly [number, number]>, start: number, end: number): boolean {
  for (const [s, e] of spans) {
    if (s >= end) return false; // spans are in text order; nothing further can overlap
    if (e > start) return true;
  }
  return false;
}

function replaceKnownOutsidePaths(
  text: string,
  needle: string,
  replacement: string,
  excludedSpans: ReadonlyArray<readonly [number, number]> = NO_SPANS,
  preservePaths = true,
  wordBounded = false,
): { text: string; count: number } {
  if (!needle) return { text, count: 0 };

  let out = "";
  let cursor = 0;
  let count = 0;
  const matches = knownValueMatches(text, needle, wordBounded);

  for (const { index, end } of matches) {
    if (overlapsSpan(excludedSpans, index, end) || isInsidePathLikeToken(text, index, end, needle, preservePaths)) {
      out += text.slice(cursor, end);
    } else {
      out += text.slice(cursor, index) + replacement;
      count++;
    }
    cursor = end;
  }

  if (count === 0) return { text, count: 0 };
  return { text: out + text.slice(cursor), count };
}

/**
 * Backstop leak check for a registered value that survives the string-only redaction pass as a bare
 * JSON primitive (e.g. a number). `maskJsonStringLiterals` has already blanked every string's
 * contents, so only primitives + structure remain; match `needle` as a complete token, never as a
 * substring of a longer number (a registered `12345678` must not register inside `99912345678`).
 */
function containsKnownPrimitive(masked: string, needle: string): boolean {
  if (!needle) return false;
  let cursor = 0;
  for (;;) {
    const index = masked.indexOf(needle, cursor);
    if (index === -1) return false;
    if (!isTokenContinuation(masked[index - 1]) && !isTokenContinuation(masked[index + needle.length])) return true;
    cursor = index + 1;
  }
}

function isTokenContinuation(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_.+-]/.test(ch);
}

function jsonStringEscape(value: string): string {
  // JSON.stringify yields a fully-escaped, quoted string literal; drop the surrounding quotes to get
  // content safe to substitute inside an existing JSON string.
  const json = JSON.stringify(value);
  return json.slice(1, -1);
}

/** Streaming marker sanitizer: `feed` may hold back a tail that could still complete an escape. */
interface RestoreMarkerSanitizer {
  feed(text: string): string;
  end(): string;
}

const NEUTRALIZED = "\uFFFD";

/**
 * Restore markers are the proxy's own claims ("this value was restored, from this origin"). Restore
 * deliberately skips text inside a complete marker pair (it re-scans its own output), so a marker the
 * upstream model wrote would both forge a highlight and shield a residual placeholder from the
 * unknown-token guard. Before any restore pass sees upstream text, replace every occurrence of each
 * delimiter's lead character (a control character for the protocol markers) with U+FFFD — raw, and in
 * `json` mode also as a `\uXXXX` escape in any hex case. No delimiter can start without its lead, and
 * replacement never shortens the text, so nothing can be reassembled; one linear pass, no re-scan.
 * Returns undefined when no markers are requested (nothing to protect).
 */
function createRestoreMarkerSanitizer(
  markers: RestoreMarkers | undefined,
  json: boolean,
): RestoreMarkerSanitizer | undefined {
  if (!markers) return undefined;
  const leads = new Set<number>();
  for (const delimiter of [markers.start, markers.origin, markers.metadata, markers.end]) {
    const lead = delimiter?.codePointAt(0);
    if (lead !== undefined) leads.add(lead);
  }
  if (leads.size === 0) return undefined;
  const raw = new RegExp(`[${[...leads].map((cp) => `\\u{${cp.toString(16)}}`).join("")}]`, "gu");
  // An escape counts only after an even run of backslashes (`\\u001e` is a literal backslash + text).
  const escaped = /(?<!\\)((?:\\\\)*)\\u([0-9a-fA-F]{4})/g;
  const neutralize = (text: string): string => {
    const out = text.replace(raw, NEUTRALIZED);
    if (!json) return out;
    return out.replace(escaped, (match, run: string, hex: string) =>
      leads.has(Number.parseInt(hex, 16)) ? `${run}\\ufffd` : match,
    );
  };
  let held = "";
  return {
    feed(text) {
      const clean = neutralize(held + text);
      const keep = json ? partialJsonEscapeTail(clean) : 0;
      held = clean.slice(clean.length - keep);
      return clean.slice(0, clean.length - keep);
    },
    end() {
      const rest = held;
      held = "";
      return rest;
    },
  };
}

/**
 * Length of a trailing backslash run plus an incomplete `\uXXX` escape, held so an escape split across
 * stream chunks (and the parity of the backslashes before it) is judged whole. Linear scan from the end.
 */
function partialJsonEscapeTail(text: string): number {
  const end = text.length;
  let at = end;
  while (at > 0 && end - at < 3 && /[0-9a-fA-F]/.test(text[at - 1]!)) at--;
  if (at > 0 && text[at - 1] === "u") at--;
  else at = end;
  let run = at;
  while (run > 0 && text[run - 1] === "\\") run--;
  return run === at ? 0 : end - run;
}

/** One-shot form of {@link createRestoreMarkerSanitizer} for a complete upstream body. */
export function stripRestoreMarkers(text: string, markers: RestoreMarkers | undefined, json = false): string {
  const sanitizer = createRestoreMarkerSanitizer(markers, json);
  return sanitizer ? sanitizer.feed(text) + sanitizer.end() : text;
}

function markRestoredValue(
  value: string,
  surrogate: string,
  origin: RestoreOrigin | undefined,
  markers: RestoreMarkers | undefined,
): string {
  if (!markers) return value;
  if (!markers.metadata) return `${markers.start}${value}${markers.end}`;
  const originMetadata = markers.origin && origin ? `${markers.origin}${origin}` : "";
  return `${markers.start}${surrogate}${originMetadata}${markers.metadata}${value}${markers.end}`;
}

function completeRestoreMarkerSpans(
  text: string,
  markers: RestoreMarkers | undefined,
  opts: { includeJsonEscaped?: boolean } = {},
): ReadonlyArray<readonly [number, number]> {
  if (!markers || !text) return NO_SPANS;
  const spans = markerSpansForDelimiters(text, markers.start, markers.end);
  if (!opts.includeJsonEscaped) return spans.length === 0 ? NO_SPANS : spans;

  const escapedStart = jsonStringEscape(markers.start);
  const escapedEnd = jsonStringEscape(markers.end);
  if (escapedStart === markers.start && escapedEnd === markers.end) return spans.length === 0 ? NO_SPANS : spans;

  const escapedSpans = markerSpansForDelimiters(text, escapedStart, escapedEnd);
  if (spans.length === 0) return escapedSpans.length === 0 ? NO_SPANS : escapedSpans;
  if (escapedSpans.length === 0) return spans;
  return [...spans, ...escapedSpans].sort((a, b) => a[0] - b[0]);
}

function markerSpansForDelimiters(
  text: string,
  startMarker: string,
  endMarker: string,
): Array<readonly [number, number]> {
  if (!startMarker || !endMarker) return [];
  const spans: Array<readonly [number, number]> = [];
  let cursor = 0;
  for (;;) {
    const start = text.indexOf(startMarker, cursor);
    if (start === -1) return spans;
    const end = text.indexOf(endMarker, start + startMarker.length);
    if (end === -1) return spans;
    const spanEnd = end + endMarker.length;
    spans.push([start, spanEnd]);
    cursor = spanEnd;
  }
}

function containsKnownOutsidePaths(
  text: string,
  needle: string,
  excludedSpans: ReadonlyArray<readonly [number, number]> = NO_SPANS,
  preservePaths = true,
  wordBounded = false,
): boolean {
  if (!needle) return false;
  for (const { index, end } of knownValueMatches(text, needle, wordBounded)) {
    if (!overlapsSpan(excludedSpans, index, end) && !isInsidePathLikeToken(text, index, end, needle, preservePaths))
      return true;
  }
  return false;
}

function knownValueMayAppear(text: string, value: string): boolean {
  if (text.includes(value)) return true;
  return hasWhitespace(value) && flexibleWhitespacePattern(value).test(text);
}

function knownValueMatches(text: string, value: string, wordBounded = false): Array<{ index: number; end: number }> {
  if (wordBounded) {
    return expansionSpans(text, value, { wordBounded: true }).map(({ start: index, end }) => ({ index, end }));
  }
  if (!hasWhitespace(value)) {
    const matches: Array<{ index: number; end: number }> = [];
    let cursor = 0;
    for (;;) {
      const index = text.indexOf(value, cursor);
      if (index === -1) return matches;
      const end = index + value.length;
      matches.push({ index, end });
      cursor = end;
    }
  }

  const matches: Array<{ index: number; end: number }> = [];
  const re = flexibleWhitespacePattern(value);
  for (let match = re.exec(text); match !== null; match = re.exec(text)) {
    matches.push({ index: match.index, end: match.index + match[0].length });
  }
  return matches;
}

function hasWhitespace(value: string): boolean {
  return /\s/.test(value);
}

// The same value's flexible pattern is compiled repeatedly in one redact pass (the knownValueMayAppear
// guard, then knownValueMatches) and on every leak scan, so cache it per value. The regexes are global
// (stateful lastIndex), so callers get it reset on lookup; a size cap bounds memory as new detected
// values accumulate over the process lifetime.
const FLEXIBLE_PATTERN_CACHE_LIMIT = 2048;
const flexiblePatternCache = new Map<string, RegExp>();

function flexibleWhitespacePattern(value: string): RegExp {
  let pattern = flexiblePatternCache.get(value);
  if (pattern === undefined) {
    pattern = new RegExp(flexiblePatternSource(value), "g");
    if (flexiblePatternCache.size >= FLEXIBLE_PATTERN_CACHE_LIMIT) {
      const oldest = flexiblePatternCache.keys().next().value; // Map preserves insertion order
      if (oldest !== undefined) flexiblePatternCache.delete(oldest);
    }
    flexiblePatternCache.set(value, pattern);
  }
  pattern.lastIndex = 0; // shared global regex: reset state before each .test()/.exec()
  return pattern;
}

/**
 * Distinct surface substrings of `text` that match `value` under the same whitespace-flexible rules the
 * vault uses for redaction, optionally case-insensitively.
 * Returned forms are the literal text as it appears — so a caller can register each casing it finds and
 * have redaction match and round-trip it. Used by the PII plugin to cover an entity detected in one
 * casing that also appears in another (e.g. a title-case name that recurs ALL-CAPS in a heading), which
 * the case-sensitive matcher would otherwise leak.
 */
export function flexibleOccurrences(
  text: string,
  value: string,
  opts: { caseInsensitive?: boolean; wordBounded?: boolean } = {},
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const span of expansionSpans(text, value, opts)) {
    if (!seen.has(span.surface)) {
      seen.add(span.surface);
      out.push(span.surface);
    }
  }
  return out;
}

function isInsidePathLikeToken(
  text: string,
  start: number,
  end: number,
  needle?: string,
  preservePaths = true,
): boolean {
  // preservePaths is the effective policy: the per-surface choice (the proxy passes false for headers
  // so a registered value embedded in a slash-path there is still redacted) combined by the vault with
  // the engine's global redactPaths override (see VaultView.preservesPaths).
  if (!preservePaths) return false;

  const [tokenStart, tokenEnd] = tokenBounds(text, start, end);
  const token = text.slice(tokenStart, tokenEnd);
  const pathKind = pathLikeKind(token);
  const shellPathArg = isShellPathArgument(text, tokenStart);
  if (!pathKind && !shellPathArg) return false;

  // A value that looks like credential material is never left in place, whatever surrounds it. Path
  // preservation exists so plain names (a region, a profile, a project dir) keep cwd paths usable; a
  // random token next to a `/` is not that. Without this, `<sha>..origin/main`, `host/v1/<key>`, and
  // `fatal: bad revision '<value>..origin/main'` all carried a known protected value out raw.
  if (needle !== undefined && looksLikeCredentialMaterial(needle)) return false;
  if (needle === undefined || canPreservePathSegmentOccurrence(needle)) return true;
  if (shellPathArg) return true;
  if (pathKind === "explicit" && !isAssignmentValue(text, tokenStart)) return true;
  return false;
}

/**
 * Credential-looking values: known token prefixes, long hex, or a long mixed-case-and-digit run with
 * high character entropy. Deliberately the same bar the opaque-secret detector uses, so a value it
 * detects is never then preserved inside a path. Plain words, slugs (`eu-central-1-prod`), UUIDs, and
 * short ids stay preservable.
 */
export function looksLikeCredentialMaterial(value: string): boolean {
  if (
    /(^|[^A-Za-z0-9])(sk-|sk_live_|ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|xox[abprs]-|AKIA[A-Z0-9]{12}|eyJ[A-Za-z0-9_-]{10,})/.test(
      value,
    )
  ) {
    return true;
  }
  let longest = "";
  for (const run of value.split(/[^A-Za-z0-9+/_=-]+/)) if (run.length > longest.length) longest = run;
  if (longest.length < 20) return false;
  const counts = new Map<string, number>();
  for (const char of longest) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / longest.length;
    entropy -= p * Math.log2(p);
  }
  const hex = /[0-9a-f]{32,}/i.exec(longest)?.[0];
  if (hex && /[a-f]/i.test(hex) && /\d/.test(hex)) return true;
  const threshold = Math.min(4.5, 0.85 * Math.log2(longest.length));
  return /[a-z]/.test(longest) && /[A-Z]/.test(longest) && /\d/.test(longest) && entropy >= threshold;
}

function canPreservePathSegmentOccurrence(needle: string): boolean {
  // Path preservation always applies to simple path-segment-like values (for example an AWS region
  // or profile name) embedded in paths. More complex values containing '/', '\\', quotes,
  // whitespace, or control characters are only preserved in stronger path contexts below.
  return /^[A-Za-z0-9_.:@+=-]+$/.test(needle);
}

function tokenBounds(text: string, start: number, end: number): [number, number] {
  let left = start;
  while (left > 0 && !isTokenBoundary(text[left - 1] ?? "")) left--;

  let right = end;
  while (right < text.length && !isTokenBoundary(text[right] ?? "")) right++;

  return [left, right];
}

function isTokenBoundary(ch: string): boolean {
  return ch === "" || /\s/.test(ch) || "=\"'`<>(){}[],;|&".includes(ch);
}

type PathLikeKind = "explicit" | "relative";

function pathLikeKind(token: string): PathLikeKind | undefined {
  const value = trimPathPunctuation(token);
  if (!value) return undefined;

  const scheme = value.match(/[A-Za-z][A-Za-z0-9+.-]*:\/\//);
  if (scheme) return value.slice(scheme.index).toLowerCase().startsWith("file://") ? "explicit" : undefined;

  if (/^(?:\/|~\/|\.\/|\.\.\/)/.test(value)) return "explicit";
  if (/^[A-Za-z]:[\\/]/.test(value)) return "explicit";
  if (value.includes("/") || hasPathBackslash(value)) return "relative";
  return undefined;
}

/**
 * Whether a token has a backslash that can separate path segments. Text that is itself serialized
 * JSON (a transcript an agent embeds in a request, such as Claude Code's auto-mode classifier input)
 * carries escapes like `\n`, `\t`, and `\"` as literal backslashes; counting those as Windows path
 * separators made `<value>\nNext line` a "path" and left a registered value in it unreplaced. Escape
 * sequences and a stray leading or trailing backslash are ignored; `matters\<name>\brief` still counts.
 */
function hasPathBackslash(value: string): boolean {
  return value
    .replace(/\\u[0-9a-fA-F]{4}|\\[nrtbf"'\\/]/g, "")
    .replace(/^\\+|\\+$/g, "")
    .includes("\\");
}

function isAssignmentValue(text: string, tokenStart: number): boolean {
  return tokenStart > 0 && text[tokenStart - 1] === "=";
}

function isShellPathArgument(text: string, tokenStart: number): boolean {
  const segment = text.slice(lastShellSeparatorIndex(text, tokenStart) + 1, tokenStart).replace(/["'`]+$/g, "");

  // Bare directory names are path-like when they are the path operand of common directory-changing
  // forms. This prevents cwd/project names such as "eu-central-1-prod" from becoming unusable
  // `cd FICTA_...` commands, while still redacting ordinary env assignments like
  // `AWS_PROFILE=eu-central-1-prod`.
  if (/(^|[\s(])(?:cd|pushd)\s+$/.test(segment)) return true;
  if (/(^|[\s(])git\s+-C\s+$/.test(segment)) return true;
  if (/(^|[\s(])make\s+-C\s+$/.test(segment)) return true;
  if (/(^|[\s(])terraform\s+-chdir(?:=|\s+)$/.test(segment)) return true;
  if (/(^|\s)(?:--cwd|--workdir|--directory)\s+$/.test(segment)) return true;
  return false;
}

/** Index of the last shell command separator before `end`, or -1. Scans backwards so the cost is the
 *  current line, not the whole leaf — this runs once per candidate match in large tool results. */
function lastShellSeparatorIndex(text: string, end: number): number {
  for (let i = end - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === "\n" || ch === ";" || ch === "|" || ch === "&") return i;
  }
  return -1;
}

function trimPathPunctuation(value: string): string {
  return value.replace(/^[=:]+/, "").replace(/[.:]+$/, "");
}

function mapStrings(value: unknown, fn: (s: string) => string): unknown {
  return visitBodyLeaves(value, (leaf) => fn(leaf.text));
}

function maskJsonStringLiterals(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;

  for (const ch of text) {
    if (!inString) {
      out += ch;
      if (ch === '"') inString = true;
      continue;
    }

    if (escaped) {
      out += " ";
      escaped = false;
      continue;
    }

    if (ch === "\\") {
      out += " ";
      escaped = true;
      continue;
    }

    if (ch === '"') {
      out += ch;
      inString = false;
      continue;
    }

    out += " ";
  }

  return out;
}

export type BodyLeafKind = "key" | "value" | "raw";
export type BodyLeafPath = readonly (string | number)[];

export interface BodyLeaf {
  readonly index: number;
  readonly kind: BodyLeafKind;
  readonly path: BodyLeafPath;
  readonly text: string;
  /** A string literal inside a JSON-text value (see {@link JSON_TEXT_KEYS}). */
  readonly inJsonText?: true;
}

export type BodyLeafVisitor = (leaf: BodyLeaf) => string | undefined;

/**
 * Visit and optionally rewrite every JSON string leaf through one structural traversal. Object keys
 * are visited immediately before their values; arrays retain index order. The returned structure is
 * suitable for JSON.stringify and preserves all non-string primitives unchanged.
 */
export function visitBodyLeaves(value: unknown, visit: BodyLeafVisitor, rootKind: "value" | "raw" = "value"): unknown {
  let index = 0;
  const walk = (current: unknown, path: BodyLeafPath): unknown => {
    if (typeof current === "string") {
      const replacement = visit({ index: index++, kind: path.length === 0 ? rootKind : "value", path, text: current });
      return replacement ?? current;
    }
    if (Array.isArray(current)) return current.map((entry, i) => walk(entry, [...path, i]));
    if (current && typeof current === "object") {
      const out: Record<string, unknown> = Object.create(null);
      for (const [key, entry] of Object.entries(current)) {
        const entryPath = [...path, key];
        const replacement = visit({ index: index++, kind: "key", path: entryPath, text: key });
        out[replacement ?? key] = walk(entry, entryPath);
      }
      return out;
    }
    return current;
  };
  return walk(value, []);
}

/**
 * Object keys whose string value is itself JSON text: OpenAI chat `tool_calls[].function.arguments`
 * and Responses `function_call.arguments`. A value inside one is JSON-escaped a second time, so a
 * registered value containing `"`, `\`, or a newline never matches the once-decoded leaf. The body
 * scan visits the literals inside such JSON text as leaves of their own.
 */
export const JSON_TEXT_KEYS: ReadonlySet<string> = new Set(["arguments"]);

/** The leaves of a JSON body read from its raw text, and a renderer that splices rewrites back. */
export interface RawJsonBody {
  readonly leaves: readonly BodyLeaf[];
  /** `body` with each rewritten leaf spliced in place; every other byte is the original. */
  render(replacements: ReadonlyMap<number, string>): string;
}

interface RawLeafSlot {
  readonly literal: JsonLiteral;
  /** Leaf index of this literal, or of each literal inside it when it holds expanded JSON text. */
  readonly index?: number;
  readonly inner?: { readonly text: string; readonly slots: readonly RawLeafSlot[] };
}

/**
 * Read a JSON body literal by literal from its raw text, or undefined when `body` is not JSON.
 *
 * Redaction scans these leaves and renders by splicing replacements into the original text, so what
 * is forwarded is exactly what was scanned. A parse-then-reserialize round trip breaks that twice:
 * with duplicate keys `JSON.parse` keeps only the last value while the original bytes still carry
 * the first (which a provider's parser may be the one to keep), and `JSON.stringify` rounds integers
 * above 2^53. Strings under {@link JSON_TEXT_KEYS} that hold a JSON object or array are expanded into
 * their own string and number literals.
 */
export function rawJsonBody(body: string, opts: { readonly paths?: boolean } = {}): RawJsonBody | undefined {
  const paths = opts.paths ?? true;
  const literals = jsonLiterals(body, false, paths);
  if (!literals) return undefined;
  const leaves: BodyLeaf[] = [];
  // Literals inside JSON text get the outer path as a prefix, so key/value pairing still works there.
  const slotsFor = (items: readonly JsonLiteral[], outer?: BodyLeafPath): RawLeafSlot[] =>
    items.map((literal) => {
      const nested =
        outer === undefined && literal.kind === "value" && literal.key !== undefined && JSON_TEXT_KEYS.has(literal.key)
          ? jsonTextLiterals(literal.text, paths)
          : undefined;
      if (nested) return { literal, inner: { text: literal.text, slots: slotsFor(nested, literal.path) } };
      const index = leaves.length;
      const path = outer === undefined || !paths ? literal.path : [...outer, ...literal.path];
      const kind = path.length === 0 ? "value" : literal.kind;
      leaves.push(
        outer === undefined
          ? { index, kind, path, text: literal.text }
          : { index, kind, path, text: literal.text, inJsonText: true },
      );
      return { literal, index };
    });
  const slots = slotsFor(literals);
  const splice = (text: string, items: readonly RawLeafSlot[], replacements: ReadonlyMap<number, string>): string => {
    let out = "";
    let cursor = 0;
    for (const slot of items) {
      const replaced = slot.inner
        ? splice(slot.inner.text, slot.inner.slots, replacements)
        : slot.index === undefined
          ? undefined
          : replacements.get(slot.index);
      const original = slot.inner ? slot.inner.text : slot.literal.text;
      if (replaced === undefined || replaced === original) continue;
      const source = text.slice(slot.literal.start, slot.literal.end);
      out += `${text.slice(cursor, slot.literal.start)}${encodeLike(source, replaced)}`;
      cursor = slot.literal.end;
    }
    return cursor === 0 ? text : out + text.slice(cursor);
  };
  return { leaves, render: (replacements) => (replacements.size === 0 ? body : splice(body, slots, replacements)) };
}

/**
 * JSON-encode a rewritten string the way its original literal was written. Go's encoder (agy, among
 * others) writes `<`, `>`, `&` as `\u003c`, `\u003e`, `\u0026`; a literal written that way keeps
 * those escapes, so only the redacted span differs from what the client sent.
 */
function encodeLike(source: string, value: string): string {
  const encoded = JSON.stringify(value);
  if (!/\\u00(?:3[cCeE]|26)/.test(source)) return encoded;
  return encoded
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

interface JsonLiteral {
  /** Offset of the opening quote (or first digit). */
  readonly start: number;
  /** Offset just past the closing quote (or last digit). */
  readonly end: number;
  readonly kind: "key" | "value";
  /** The decoded string, or a number's source text. */
  readonly text: string;
  readonly path: BodyLeafPath;
  /** For a value directly in an object, its key. */
  readonly key?: string;
}

/** The literals inside JSON text, or undefined unless it is a JSON object or array. */
function jsonTextLiterals(text: string, paths = true): JsonLiteral[] | undefined {
  const first = text.trimStart()[0];
  return first === "{" || first === "[" ? jsonLiterals(text, true, paths) : undefined;
}

function precededByOddBackslashes(text: string, index: number): boolean {
  let count = 0;
  for (let i = index - 1; text.charCodeAt(i) === 92; i--) count += 1;
  return count % 2 === 1;
}

/** `0-9 + - . e E`: the characters after a JSON number's first one. */
function isNumberChar(code: number): boolean {
  return (code >= 48 && code <= 57) || code === 43 || code === 45 || code === 46 || code === 69 || code === 101;
}

const NO_PATH: BodyLeafPath = [];

type JsonFrame = { array: true; index: number } | { array: false; key?: string; keyNext: boolean };

/**
 * Every string literal of `text` in document order (and number literals when `numbers`), with its
 * position, path, and whether it is a key, or undefined when `text` is not valid JSON. Duplicate keys
 * and their values are all reported, unlike a parse. Numbers matter inside JSON text, where a
 * detector used to see them as part of one string (a card number written as a JSON number).
 */
function jsonLiterals(text: string, numbers: boolean, paths = true): JsonLiteral[] | undefined {
  try {
    JSON.parse(text);
  } catch {
    return undefined;
  }
  // `text` is valid JSON, so the structure below is well formed: every `"` outside a literal opens
  // one, escapes are complete, and every `-` or digit outside a literal starts a number.
  const literals: JsonLiteral[] = [];
  const frames: JsonFrame[] = [];
  const path = (): BodyLeafPath => {
    if (!paths) return NO_PATH;
    const out: (string | number)[] = [];
    for (const frame of frames) {
      if (frame.array) out.push(frame.index);
      else if (frame.key !== undefined) out.push(frame.key);
    }
    return out;
  };
  const valueKey = (): string | undefined => {
    const top = frames.at(-1);
    return top && !top.array ? top.key : undefined;
  };
  // Jump between structural characters; string contents are skipped with indexOf.
  const structural = /["{}[\],:\-0-9]/g;
  // The next backslash at or after the scan position, advanced monotonically so the escape check
  // costs O(n) overall rather than a search to the next backslash per literal.
  let backslash = text.indexOf("\\");
  for (let match = structural.exec(text); match !== null; match = structural.exec(text)) {
    const ch = match[0];
    const at = match.index;
    const top = frames.at(-1);
    if (ch === "{" || ch === "[") {
      frames.push(ch === "[" ? { array: true, index: 0 } : { array: false, keyNext: true });
    } else if (ch === "}" || ch === "]") {
      frames.pop();
    } else if (ch === ",") {
      if (top?.array) top.index += 1;
      else if (top) top.keyNext = true;
    } else if (ch === ":") {
      if (top && !top.array) top.keyNext = false;
    } else if (ch === '"') {
      let close = text.indexOf('"', at + 1);
      while (precededByOddBackslashes(text, close)) close = text.indexOf('"', close + 1);
      if (backslash !== -1 && backslash < at) backslash = text.indexOf("\\", at);
      const decoded =
        backslash !== -1 && backslash < close
          ? (JSON.parse(text.slice(at, close + 1)) as string)
          : text.slice(at + 1, close);
      structural.lastIndex = close + 1;
      if (top && !top.array && top.keyNext) {
        top.key = decoded;
        literals.push({ start: at, end: close + 1, kind: "key", text: decoded, path: path() });
      } else {
        literals.push({ start: at, end: close + 1, kind: "value", text: decoded, path: path(), key: valueKey() });
      }
    } else {
      let end = at + 1;
      while (end < text.length && isNumberChar(text.charCodeAt(end))) end += 1;
      structural.lastIndex = end;
      if (numbers) {
        literals.push({ start: at, end, kind: "value", text: text.slice(at, end), path: path(), key: valueKey() });
      }
    }
  }
  return literals;
}
