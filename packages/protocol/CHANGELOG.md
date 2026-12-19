# @serovaai/ficta-protocol

## 0.13.0

No changes in this release.

## 0.12.2

No changes in this release.

## 0.12.1

No changes in this release.

## 0.12.0

No changes in this release.

## 0.11.0

No changes in this release.

## 0.10.0

### Minor Changes

- [#124](https://github.com/SerovaAI/ficta/pull/124) [`f635717`](https://github.com/SerovaAI/ficta/commit/f63571743455136785c2d41c558cb46f840a73a7) Thanks [@steflsd](https://github.com/steflsd)! - Proxy: gate the per-agent proxy with a per-launch caller token. The CLI mints a random token and bakes it into the launched agent's base URL (`/__ficta_l/<token>/…`); the proxy strips and verifies it before routing — and never forwards it upstream — refusing any provider-bound request that does not carry it (a health probe stays exempt). This stops another process sharing the loopback port from using the proxy to restore a known placeholder to its real value. The launched agent carries the token transparently, so no agent configuration changes. `startProxy` takes a new optional `launchToken`; omit it (as the multi-tenant Gateway proxy does) to keep the prior behavior.

- [#128](https://github.com/SerovaAI/ficta/pull/128) [`c443347`](https://github.com/SerovaAI/ficta/commit/c443347c0ab04a1f77bc6736027d0a80c0dce351) Thanks [@steflsd](https://github.com/steflsd)! - Add `restore_prose` / `FICTA_RESTORE_PROSE`, the restore-into-tools policy's analogue for assistant prose. It defaults to `all` (no behavior change — registered secrets round-trip into the model's reply as before, since prose is ficta's core restore surface). High-assurance deployments can opt into withholding: `detected` keeps locally-read detected content but renders registry/env secrets the model only ever saw as placeholders as `[ficta:withheld]`, and `none` withholds every mapped value from prose. This closes the prose + transcript-echo rehydration path for deployments that choose it, without disabling the default round-trip. Tool-call arguments remain governed separately by `restore_into_tools`.

### Patch Changes

- [#126](https://github.com/SerovaAI/ficta/pull/126) [`ea2935c`](https://github.com/SerovaAI/ficta/commit/ea2935c820b8024cd43185b23fbbed65da5ae25e) Thanks [@steflsd](https://github.com/steflsd)! - Harden the per-launch proxy token and scope its guarantee accurately. Codex receives the token through an env-mapped `x-ficta-launch` header instead of its `base_url` command-line override, so the token value no longer appears in `ps`-visible argv (the proxy accepts the token via that header as well as the base-URL path, and sweeps it before forwarding upstream). The threat model now states plainly that the token stops a process that reaches the loopback port without inspecting the launched agent, not a same-user process that can read the agent's env/argv/config. Adds regression tests: token absent from Codex argv, header-based acceptance, and the token never written to the log directory.

- [#124](https://github.com/SerovaAI/ficta/pull/124) [`f635717`](https://github.com/SerovaAI/ficta/commit/f63571743455136785c2d41c558cb46f840a73a7) Thanks [@steflsd](https://github.com/steflsd)! - Proxy: never rehydrate surrogates in a non-2xx response body. A provider error reflects request fields back (e.g. `model: FICTA_… not found`), so restoring error bodies let any caller who knew a placeholder recover its real value by sending a deliberately-malformed request — no provider auth needed. Error bodies now pass through with the placeholder intact; successful (2xx) round-trips, including on non-standard routes, are unchanged.

- [`16f747e`](https://github.com/SerovaAI/ficta/commit/16f747ea90a4fb6b0394e339b95c62e7a2262aee) Thanks [@steflsd](https://github.com/steflsd)! - Proxy: never edit a caller's string Anthropic `system` prompt when adding the literal-preservation instruction. The prompt now stays verbatim as its own first block, with the instruction in a second block. Previously the instruction was appended to the string, which broke subscription (OAuth) requests that must carry the exact Agent SDK prompt (such as the Claude Code security-review hook): api.anthropic.com answered every retry with a bare `429 rate_limit_error "Error"`.

- [#127](https://github.com/SerovaAI/ficta/pull/127) [`a70e340`](https://github.com/SerovaAI/ficta/commit/a70e34099932cdd2c369f8f4af323f85c4833ff4) Thanks [@steflsd](https://github.com/steflsd)! - Residual-surrogate guard, Phase 2: once the proxy is protecting, a surrogate-shaped token that survives restore in client-visible text (a mutated/invented token, or an unmappable reference from another scope) is replaced with the neutral marker `[ficta:unrestored]` instead of reaching the agent as a raw `FICTA_…` string it might echo into a file. Mapped tokens — including deliberately withheld tool-call placeholders — are untouched, so only genuine debris is rewritten, and the no-cross-request-leak guarantee is unchanged. The marker for the client-requested `x-ficta-unknown-token: replace` preview is unified to the same string.

- [#130](https://github.com/SerovaAI/ficta/pull/130) [`75680de`](https://github.com/SerovaAI/ficta/commit/75680de7b88efbf22abee6c172ea3f1a90655c86) Thanks [@steflsd](https://github.com/steflsd)! - Surface the `restore_prose` policy in the operator-facing read surfaces: `ficta doctor` now reports it (and flags the default `all`, which leaves registry secrets rehydrated into assistant text, mirroring the existing `restore_into_tools=all` warning), and the `/__ficta/config` posture includes `protection.restoreProse`. Read-only visibility only — it is not added to the Gateway admin editable keys; set it via `restore_prose` / `FICTA_RESTORE_PROSE`.

## 0.9.0

### Minor Changes

- [`5cd450f`](https://github.com/SerovaAI/ficta/commit/5cd450f06b3e6e6c57c83df919d0e8d7b559c428) Thanks [@steflsd](https://github.com/steflsd)! - Bring engine policies and roster validation into the proxy, replace unknown Gateway response references before delivery, and persist restoration counts with active-registry fingerprints.

### Patch Changes

- [`2275437`](https://github.com/SerovaAI/ficta/commit/2275437e1e3ea4099316a9fd96fd37e726820866) Thanks [@steflsd](https://github.com/steflsd)! - Make permanent removal of detected categories an opt-in setting editable from the control plane (`destroyCategories`, mapped to `dispositions.destroy.categories`; `"*"` stays TOML/env-only and locks the field), and turn it off in the Gateway reference deployment so detected values are restored by default.

## 0.8.0

No changes in this release.

## 0.7.0

No changes in this release.

## 0.6.0

No changes in this release.

## 0.5.0

### Minor Changes

- [#108](https://github.com/SerovaAI/ficta/pull/108) [`ac2aeb3`](https://github.com/SerovaAI/ficta/commit/ac2aeb37b379070826e814cca59568011bc0a1ef) Thanks [@steflsd](https://github.com/steflsd)! - New package `@serovaai/ficta-engine` (experimental, 0.x): the redaction engine as a standalone library with no runtime dependencies, so other services can redact and restore in-process. It ships the built-in detectors as its default plugin set, adds `redactContentDetailed` for redacting plain strings as message content (every detector runs, including Presidio/OpenMed), and requires an explicit `config.surrogate.key` unless the caller passes `allowEphemeralKey: true`. `@serovaai/ficta` now builds on it and releases with it at the same version; the ficta CLI keeps its ephemeral-key fallback, and the `@serovaai/ficta/plugins` API is unchanged.

## 0.4.0

### Patch Changes

- [`6936247`](https://github.com/SerovaAI/ficta/commit/6936247f99455448eaa5b52737d64c7b72961cef) Thanks [@steflsd](https://github.com/steflsd)! - Fix `codex` failing to start under ficta on Codex 0.156+ (`workspace backend must use an HTTPS origin`): ficta no longer overrides `chatgpt_base_url`, so Codex account/plugin/usage housekeeping goes direct while model turns still route through ficta, and wrapped launches now set `analytics.enabled=false` because Codex analytics events carried registered values.

## 0.3.0

### Patch Changes

- [`ef4f682`](https://github.com/SerovaAI/ficta/commit/ef4f6828037221f3448c0f4088657922f5285424) Thanks [@steflsd](https://github.com/steflsd)! - Preserve exact surrogate literals by default, with an explicit opt-out.

- [`b87273c`](https://github.com/SerovaAI/ficta/commit/b87273cb732351bf0e648091f5e10d91f1847f78) Thanks [@steflsd](https://github.com/steflsd)! - Fix Claude Code sessions stalling on `429 Error · Retrying` once a tool result is redacted. The surrogate-preservation instruction is now appended to an Anthropic `system` prompt instead of prepended: api.anthropic.com rejects Claude Code subscription requests whose first system block is not the client's billing header, and prepending also invalidated the cached system prefix on every redacted turn. Launched agents now inherit only the shell's own `FICTA_*` variables, not ficta's merged runtime settings, so a nested `claude` launch honours `pii.agents = false` instead of treating the inherited `FICTA_PII_ENABLED=1` as an explicit override and requiring the Presidio sidecar.

## 0.2.3

## 0.2.2

## 0.2.1

## 0.2.0

### Minor Changes

- [#60](https://github.com/SerovaAI/ficta/pull/60) [`083e548`](https://github.com/SerovaAI/ficta/commit/083e5488d8a518b1e9e70ed1dd5b7f25221c15d5) Thanks [@steflsd](https://github.com/steflsd)! - Enable context-bound entity-family surrogates for structured entities in trusted keyed request bodies and document their metadata boundary.

- [`2dbfc1a`](https://github.com/SerovaAI/ficta/commit/2dbfc1ac2b91f36d324a9c8c307c3a3e5223e9bd) Thanks [@steflsd](https://github.com/steflsd)! - Add live managed-registry reloads and Markdown-aware PII case coverage.

- [#40](https://github.com/SerovaAI/ficta/pull/40) [`726f504`](https://github.com/SerovaAI/ficta/commit/726f50408683fd05fc178aab6b89b2f189b00111) Thanks [@steflsd](https://github.com/steflsd)! - Enforce strict managed-registry contracts and separate engine, proxy, protocol, and Gateway responsibilities.

- [#58](https://github.com/SerovaAI/ficta/pull/58) [`b6c2cdf`](https://github.com/SerovaAI/ficta/commit/b6c2cdf913237bc3a36f28492feff37e1a06e6c2) Thanks [@steflsd](https://github.com/steflsd)! - Link unique high-confidence organization aliases to registered entity anchors and report values-free ambiguity counts in protection stats and egress proofs.

- [`7c8272c`](https://github.com/SerovaAI/ficta/commit/7c8272cd293c11ab31b4ab1e9633c2cbe44862c6) Thanks [@steflsd](https://github.com/steflsd)! - Standardize validation commands on `check`, replacing the `verify` and `verify:*` scripts.

- [#59](https://github.com/SerovaAI/ficta/pull/59) [`9031dad`](https://github.com/SerovaAI/ficta/commit/9031dad8aebeff406eda86aeca5074d8b8f0a730) Thanks [@steflsd](https://github.com/steflsd)! - Add gated context-bound entity-family surrogate rendering and exact restoration across buffered, streaming, and tool-call transports.

- [#56](https://github.com/SerovaAI/ficta/pull/56) [`e465e5a`](https://github.com/SerovaAI/ficta/commit/e465e5adb883f2ff93a17e0acf3cc7c87ec5f085) Thanks [@steflsd](https://github.com/steflsd)! - Introduce the entity-aware managed registry v1 contract with explicit form boundaries, strict whole-registry validation, and restart-safe live reloads.

- [#79](https://github.com/SerovaAI/ficta/pull/79) [`b96f1b0`](https://github.com/SerovaAI/ficta/commit/b96f1b06cf11453da0e11cece692077d50c80ca8) Thanks [@steflsd](https://github.com/steflsd)! - Country-scoped Presidio registry. The shipped recognizer config (renamed
  `presidio/default_recognizers.za.yaml` → `presidio/default_recognizers.yaml`) is now fully
  country-tagged, and the sidecar's `FICTA_PRESIDIO_SUPPORTED_COUNTRIES` env var (default `za,us,mu`,
  the SA-legal reference profile) decides at load time which country-specific recognizers run;
  locale-agnostic recognizers always load. Notably, the UK NHS recognizer no longer runs on default
  traffic — add `uk` to the country scope for UK-matter deployments. `FICTA_PII_PRESIDIO_ENTITIES`
  is now a pure optional narrowing allowlist: when unset, `/analyze` requests omit the `entities`
  field and the deployment's loaded registry is the detection surface. The proxy also now strips
  every inbound `x-ficta-*` header before forwarding upstream, instead of enumerating known ones.

- [#42](https://github.com/SerovaAI/ficta/pull/42) [`35b2e33`](https://github.com/SerovaAI/ficta/commit/35b2e33f0d7f1cf6fdc1fd6a41a3382df9f8d1df) Thanks [@steflsd](https://github.com/steflsd)! - Add a runtime-admin grant for per-chat raw trace capture and decouple capture from log verbosity.

### Patch Changes

- [#41](https://github.com/SerovaAI/ficta/pull/41) [`1bd5178`](https://github.com/SerovaAI/ficta/commit/1bd517801a7aefcbf265e8f95cd090e50f4fc8fb) Thanks [@steflsd](https://github.com/steflsd)! - Allow attachment-only Gateway drafts to enter protection review or send with the existing generic review instruction.

- [`737e967`](https://github.com/SerovaAI/ficta/commit/737e9678f42b1febb1b20cfb4f9be91a162bbaae) Thanks [@steflsd](https://github.com/steflsd)! - Consolidate CI, secret scanning, and release automation into one gated workflow run.

- [`af9dea2`](https://github.com/SerovaAI/ficta/commit/af9dea2cd48bef947e15e97d7160520805a9f175) Thanks [@steflsd](https://github.com/steflsd)! - Document routing `ficta claude` through a local Anthropic-compatible proxy via `FICTA_ANTHROPIC_UPSTREAM`, so an alt model (e.g. GPT‑5.6 "sol" behind CLIProxyAPI on a ChatGPT subscription) can run with redaction intact. Loopback upstreams need no `FICTA_ALLOW_CUSTOM_UPSTREAM`.

- [`f3cbc49`](https://github.com/SerovaAI/ficta/commit/f3cbc4949d9bc28f622a187e5c251d2b1a1f8cdd) Thanks [@steflsd](https://github.com/steflsd)! - Live protected registry: values published from the gateway admin UI take effect in the running proxy without a restart. New `POST /__ficta/registry/reload` (loopback-gated, request body ignored, counts-only response including `skippedTooShort` for values below `FICTA_REGISTRY_MIN_LEN`), `ProtectionEngine.reloadRegistryValues()` registering new managed-file values into the live vault, and a stat-based cache key for the managed-registry plugin (a rewritten file is actually re-read — also fixes stale registry counts in per-request log metadata and `ficta doctor`). Additions are live; deletions still apply on restart (removing a value mid-process would break restore of surrogates already in transcripts). Protocol gains `FICTA_REGISTRY_RELOAD_PATH`, `RegistryReloadOk/Error`, and `isRegistryReloadOk`.

- [#34](https://github.com/SerovaAI/ficta/pull/34) [`50a49f7`](https://github.com/SerovaAI/ficta/commit/50a49f7be1e9d5457ff22b5f91d83ff9187d3c74) Thanks [@steflsd](https://github.com/steflsd)! - Add a gateway trace-capture header so raw proxy trace/audit capture can be scoped per chat thread.

- [`2d55f15`](https://github.com/SerovaAI/ficta/commit/2d55f15723805a49acbb82c6bce94ad6670cd22f) Thanks [@steflsd](https://github.com/steflsd)! - Add a loopback-only pre-send protection preview with resolver-authored spans and content-bound, single-use tickets for user-selected chat protections.

- [`f195c54`](https://github.com/SerovaAI/ficta/commit/f195c54bb903e069315f071a7c0d4244028065ba) Thanks [@steflsd](https://github.com/steflsd)! - Record fail-closed detector outages across body, query, and header surfaces as explicit values-free blocked-request proof events.

- [`aacf45d`](https://github.com/SerovaAI/ficta/commit/aacf45da59635a71f1bc93eb2eaa798851cfeb21) Thanks [@steflsd](https://github.com/steflsd)! - Keep published documentation focused on shipped behavior and public threat-model boundaries, with private strategy and future-roadmap material maintained separately.

- [`89da819`](https://github.com/SerovaAI/ficta/commit/89da8193c2d0ff8cec4577f171d9ec46a54b1b05) Thanks [@steflsd](https://github.com/steflsd)! - Enforce required-registry readiness on standalone provider traffic and expose the blocking state to Gateway.

- [#66](https://github.com/SerovaAI/ficta/pull/66) [`efe1203`](https://github.com/SerovaAI/ficta/commit/efe120308145ae9e1213fa235bdb407cdd495865) Thanks [@steflsd](https://github.com/steflsd)! - Observe residual surrogate tokens that survive restore. A surrogate-shaped token with no dictionary mapping — mutated, truncated, or invented by the model (e.g. a wildcard entity-family reference like `FICTA_ORG_<entityTag>_*`) — is now counted per response and surfaced as a values-free total in the proxy log (`⚠️ N unrestored surrogate token(s)`), `protection-stats.json`, and the stats summary. Detection covers opaque, typed, and entity-family token shapes plus entity-family prefix fragments, across buffered, streamed, and SSE restore paths. Observe-only: response bytes are unchanged, and restore remains exact-match — unknown tokens are never fuzzily recovered.

- [#47](https://github.com/SerovaAI/ficta/pull/47) [`2f799b0`](https://github.com/SerovaAI/ficta/commit/2f799b08760c6a02532f09a26e4c997908b0f14e) Thanks [@steflsd](https://github.com/steflsd)! - Highlight locally restored response values without requiring sensitive trace capture.

- [`8c09e18`](https://github.com/SerovaAI/ficta/commit/8c09e18ada996917759f630f4a8a85b87d3cbb69) Thanks [@steflsd](https://github.com/steflsd)! - Add values-free, per-thread provider-egress evidence for Gateway chats.

- [`89da819`](https://github.com/SerovaAI/ficta/commit/89da8193c2d0ff8cec4577f171d9ec46a54b1b05) Thanks [@steflsd](https://github.com/steflsd)! - Simplify the documented POC configuration and have setup emit only the canonical multi-backend PII setting.

- [`2dbfc1a`](https://github.com/SerovaAI/ficta/commit/2dbfc1ac2b91f36d324a9c8c307c3a3e5223e9bd) Thanks [@steflsd](https://github.com/steflsd)! - Harden live Protected Registry publication: Gateway now writes private registry files atomically, serializes publish transactions, and verifies a per-generation revision echoed by the proxy together with managed-source health counts. Hosted Gateway deployments are explicitly bound to one WorkOS organization via `FICTA_GATEWAY_ORG_ID`, matching the proxy's process-global permanent registry.

## 0.1.3

### Patch Changes

- [#18](https://github.com/SerovaAI/ficta/pull/18) [`6e5ff5e`](https://github.com/SerovaAI/ficta/commit/6e5ff5e33e56ee7c4a8010d6d1e218caf90b2c6a) Thanks [@steflsd](https://github.com/steflsd)! - Add restore-highlight surrogate metadata for Gateway privacy display toggles and keep streamed marker output from being restored twice.

- [#20](https://github.com/SerovaAI/ficta/pull/20) [`bac69df`](https://github.com/SerovaAI/ficta/commit/bac69df7879228a70a2573b1f436be39f5adc7b8) Thanks [@steflsd](https://github.com/steflsd)! - Add shared proxy/Gateway contracts for scope headers, protection stats, and trace-audit posture.

## 0.1.2

## 0.1.1 - 2026-07-08

Released in lockstep with `@serovaai/ficta` 0.1.1. This package always versions together with `@serovaai/ficta`.

## 0.1.0 - 2026-07-06

Initial release: dependency-free proxy / Gateway control-plane wire contracts, split out of `@serovaai/ficta`.
