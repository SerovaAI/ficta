<img src="https://raw.githubusercontent.com/SerovaAI/ficta/main/assets/brand/ficta-lockup-on-light.svg" alt="ficta" width="200">

# @serovaai/ficta

**Your coding agent reads your `.env`. Ficta keeps those keys off the provider's servers.**

[Website](https://ficta.sh)

Local redaction proxy for coding-agent model traffic. `ficta` sits between a supported CLI agent and
the model provider, replaces registered secret values with deterministic placeholders before requests
leave your machine, and restores them locally on the response — so tools keep seeing those protected
values while the provider sees surrogates. Optional request-time detectors add best-effort tokenization
for pasted secret-shaped values and PII; they are a reduction layer, not the exact-match guarantee
registered secrets receive. Structured Gateway entity tokens are described in the
[threat model](./docs/threat-model.md).

For the full pitch, threat model, and what's in/out of scope, see the
[project overview](https://ficta.sh) and
[`docs/threat-model.md`](./docs/threat-model.md). This page is the practical install-and-configure
reference. Ficta Gateway, the self-hosted internal chat UI, uses the same proxy but has a separate
operator guide in the repository's
[`apps/gateway/README.md`](https://github.com/SerovaAI/ficta/tree/main/apps/gateway#readme).

## Install

```sh
npm install -g @serovaai/ficta
# or: pnpm add -g @serovaai/ficta  /  bun install --global @serovaai/ficta
```

## Setup

```sh
ficta setup              # writes ~/.ficta/config.toml; optionally installs shims
ficta doctor claude      # sanity-check registry loading + routing (or: codex / pi / agy)
# restart your shell if setup installed shims
claude                   # now runs through ficta
```

Without shims, launch explicitly: `ficta claude` (or `ficta codex` / `ficta pi` / `ficta agy`). Non-model commands
like `--help` / `--version` pass straight through without starting a proxy. Shim details are in
[`docs/install.md`](./docs/install.md).

## Configuration

`ficta setup` writes **`~/.ficta/config.toml`**. Treat that file as the primary policy interface;
reserve environment variables for secrets, deployment wiring, and deliberate one-off overrides.
Every TOML option still has a `FICTA_*` override for compatibility, and env vars win over the file.
Point at a different file with `FICTA_CONFIG_FILE`.

For an operator-installed Gateway evaluation, start with the POC contract in the Gateway's own
documentation (`apps/gateway/docs/poc-configuration.md` in the repository) instead of copying the
full reference into an environment file.

[`config.toml.example`](./config.toml.example) is the authoritative, fully annotated reference for
every advanced option. The normal POC policy surface is intentionally smaller:

| TOML                          | Env override                        | Default                                                              | What it does                                                                               |
| ----------------------------- | ----------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `registry.require`            | `FICTA_REQUIRE_REGISTRY`            | `false`                                                              | Block provider requests and agent launch until values load without registry-source errors. |
| `registry.managed_file.paths` | `FICTA_REGISTRY_MANAGED_FILE_PATHS` | `.data/protected-registry.json`                                      | Managed registry JSON files for admin-approved business values.                            |
| `secret_shapes.enabled`       | `FICTA_SECRET_SHAPES_ENABLED`       | `true`                                                               | Best-effort request-time detection of known secret shapes for the standalone/web proxy.    |
| `pii.enabled`                 | `FICTA_PII_ENABLED`                 | unconfigured: `false`; after `ficta setup`: prompted, default `true` | Best-effort PII detection for the standalone/web proxy.                                    |
| `pii.backends`                | `FICTA_PII_BACKENDS`                | `regex`                                                              | PII backend set, e.g. `presidio` or `presidio,openmed`.                                    |
| `pii.fail_closed`             | `FICTA_PII_FAIL_CLOSED`             | `false`                                                              | PII-specific detector-outage policy; overrides `detection.fail_closed`.                    |

NLP detection removes internal Markdown formatting with an offset map so detected spans re-anchor to
the exact raw body range.

**Registry sources** — managed registry files, env-file, process-env, and Doppler discovery — have
their own config under `[registry.*]`; see
[`docs/plugins.md`](./docs/plugins.md#configuring-built-in-plugins) for the per-source options
(Doppler `configs` / `project` / `timeout_ms`, etc.).

**Surrogate key.** Tokens are a keyed HMAC of the value, so the same key always yields the same
surrogate. `ficta setup` / `ficta install` (and agent launches) generate a 256-bit key into
`config.toml` when none is configured. To keep the secret out of `config.toml`, point
`surrogate.key_file` (or `FICTA_SURROGATE_KEY_FILE`) at a `0600` file containing 64 hex characters
(`openssl rand -hex 32`); a malformed or group/world-readable file stops the proxy. Precedence:
`FICTA_SURROGATE_KEY` > `FICTA_SURROGATE_KEY_FILE` > `surrogate.key` > `surrogate.key_file`; with
none, the key is random per process and tokens change on restart. Deployments that keep surrogates
across restarts (e.g. persisted chat history) should set `surrogate.require_stable_key = true`
(`FICTA_REQUIRE_STABLE_SURROGATE_KEY=1`) so startup fails instead of minting an ephemeral key;
`ficta doctor` reports which key is active without printing it. Key rotation is not supported:
changing the key changes every surrogate, and tokens issued under the old key cannot be restored.

**Request-time detectors** are intentionally per-surface. The standalone/web proxy follows
`secret_shapes.enabled` and `pii.enabled`. A launched coding agent gets those detectors only when both the
matching `enabled` and `agents` toggles are true, unless you explicitly set `FICTA_SECRET_SHAPES_ENABLED`
or `FICTA_PII_ENABLED` for that single run. Secret detection defaults both toggles to true; PII keeps
its separate opt-in defaults. Existing explicit false settings remain disabled.

**Secret-shape detection** catches newly pasted values that are not already in the registry, such as
common API key prefixes, JWTs, PEM private keys, credential URLs, secret-ish assignments, and
long random-looking bare values. Bare hashes can also match; short or low-entropy secrets can be missed. It is
local and pattern-based; it does not verify credentials and does not replace the stronger exact-match
registry layer.

**Presidio is a first-class supported PII backend.** Select it with `pii.backends = ["presidio"]` /
`FICTA_PII_BACKENDS=presidio`, or combine it with OpenMed using
`pii.backends = ["presidio", "openmed"]`; ficta will call the configured `presidio-analyzer` URL, check
`/health` in `ficta doctor` and the web UI status endpoint, and apply the configured
fail-open/fail-closed detector-outage policy. In a source checkout, `pnpm sidecars` (repo-root
`docker-compose.sidecars.yml`) starts the Gateway document converter plus Presidio
health-gated (`pnpm sidecars:openmed` adds OpenMed), and root `pnpm dev` auto-manages the document converter by default plus the PII
sidecars for the backends selected via `FICTA_PII_BACKENDS`, reusing anything
already running. For coding-agent or installed use, you can
also run the analyzer sidecar explicitly before launching the agent:

```sh
docker build -t ficta-presidio packages/ficta/presidio
docker run --rm -p 5002:3000 \
  -v "$PWD/packages/ficta/presidio/default_recognizers.yaml:/app/ficta-presidio-recognizers.yaml:ro" \
  -v "$PWD/packages/ficta/presidio/nlp_engine.za.yaml:/app/ficta-nlp-engine.yaml:ro" \
  -e RECOGNIZER_REGISTRY_CONF_FILE=/app/ficta-presidio-recognizers.yaml \
  -e NLP_CONF_FILE=/app/ficta-nlp-engine.yaml \
  -e FICTA_PRESIDIO_SUPPORTED_COUNTRIES=za,us,mu \
  ficta-presidio

FICTA_PII_ENABLED=1 \
FICTA_PII_BACKENDS=presidio \
FICTA_PII_PRESIDIO_URL=http://127.0.0.1:5002 \
ficta claude
```

The bundled recognizer config is a **reference profile** tuned for Southern-Africa legal-document
workloads. `FICTA_PRESIDIO_SUPPORTED_COUNTRIES` (default `za,us,mu`, baked into the derived image)
is the deployment scope knob: it decides at load time which country-tagged recognizers run, while
locale-agnostic recognizers always load. Other locales/domains edit that list or supply their own
recognizer YAML (see [`docs/plugins.md`](./docs/plugins.md)).

The derived sidecar keeps Presidio's structured recognizers and replaces raw generic NER output with
a legal-identity recognizer. It admits contextual people and organizations, document-local aliases,
company registration numbers, birth dates, personal addresses, and cue-scoped OCR fields while
leaving contract mechanics visible. The in-process regex detector remains active as a safety floor
for email, US SSN, and Luhn-validated card values even when a network backend is selected.
With the sidecar running, validate the complete detector→resolver→typed-surrogate→restore path using
`pnpm --filter @serovaai/ficta check:presidio`.

For medical workspaces that need both general PII and medical/PHI-style identifiers, run the
upstream OpenMed REST service alongside Presidio (published image
`ghcr.io/maziyarpanahi/openmed`, started by `pnpm sidecars:openmed`, or by `pnpm dev` when the
backend set selects it), and set
`FICTA_PII_BACKENDS=presidio,openmed`. Ficta coordinates both external
analyzers natively, merges
detected values, and applies the same fail-open/fail-closed detector policy. Treat this as
best-effort reduction, not a clinical de-identification guarantee, and use `FICTA_PII_FAIL_CLOSED=1`
for medical workflows that should block when any selected analyzer is unavailable.

See [`docs/plugins.md#built-in-detector-plugin-pii`](./docs/plugins.md#built-in-detector-plugin-pii)
for backend selection, Presidio sidecar setup, and fail-open/fail-closed behavior when a detector
backend is unavailable.
See [`docs/plugins.md#built-in-detector-plugin-secret-shapes`](./docs/plugins.md#built-in-detector-plugin-secret-shapes)
for the request-time secret-shape detector's web/agent surfaces and pattern-based limits.

### One-off overrides

```sh
FICTA_REQUIRE_REGISTRY=1 claude   # require a healthy, non-empty registry before provider traffic
FICTA_REDACT_PATHS=1 claude       # also redact path-like tokens on every surface this run
FICTA_LOG_LEVEL=trace claude      # most verbose structured proxy logs
FICTA_PRESERVE_LITERALS=0 claude  # disable the default prompt that preserves exact surrogate tokens
FICTA_SECRET_SHAPES_ENABLED=1 ficta claude # force secret-shape detection for this agent run
FICTA_PII_ENABLED=1 claude        # force PII detection for this one agent run
FICTA_PII_BACKENDS=presidio FICTA_PII_ENABLED=1 ficta claude # use Presidio for this agent run
FICTA_DISABLE=1 claude            # bypass an installed shim once
ficta disable                     # bypass all shims until `ficta enable`
```

`FICTA_LOG_LEVEL` (`silent` < `error` < `warn` < `info` < `debug` < `trace`; default `info`
standalone, `silent` under a wrapped agent) controls structured log verbosity only. Under wrapped
agents, leave it unset/`silent` to keep TUIs clean; set `info`/`debug`/`trace` only when you
intentionally want proxy logs in the terminal.

Raw request/response capture is a separate, process-local admin control. It defaults off, remains
active until an administrator disables it or the proxy restarts, and still requires an explicit
per-request `x-ficta-trace-capture: 1` selector. Gateway administrators can enable it from Admin settings; a
standalone loopback operator can use `PATCH /__ficta/trace-capture` with `{ "enabled": true }`.

Capture logs live under `~/.ficta/logs` (one dir per agent launch or proxy run). Agent launches and
the standalone proxy prune them at most hourly: dirs idle for 14 days go, then the oldest until the
tree is under 1 GiB, and raw-value trace files go after 24 hours. Dirs still in use are never removed.
Tune it with `[logging] retain_days`, `max_total_bytes`, and `trace_retain_hours` (0 disables a
limit). `ficta logs` shows usage; `ficta logs prune [--traces]` applies the policy now.

`ficta stats` adds up the values-free `stats.json` from every proxy run still under the log root:
protected values kept out of the model, blocked requests, restores, and breakdowns by agent, model,
surface, label, and day. `--since 7d` or `--since 2026-10-01` narrows it by run start date, and
`--json` prints the full rollup. Days come from when each value was protected, and the session count includes sessions that protected nothing. It only covers runs the retention policy has kept; restore counts are per run, so `--since` includes them for any run with activity in range.

`ficta logs audit` replays the traces captured with `FICTA_DEV_TRACE=1` and checks what actually
left: a value a launch protected that still reached the provider, or a registry secret restored into
a tool call. Each launch is checked against its own protected values, and values inside file paths
are counted as preserved. It also lists unreplaced secret-shaped strings for review. The report
shows hashes, lengths, and labels, never values; `--json` gives the same report as JSON, and the
command exits 1 when it finds a leak. Requests without a captured body are counted but not checked.
Plain names inside file paths are listed separately, by hash and label, because redaction keeps them
so paths stay usable. A value that looks like a credential is never kept in a path, so the audit
reports one there as a leak. Raw traces are deleted after 24 hours, so before pruning removes a
session's traces, ficta audits them and saves the values-free report under `~/.ficta/logs/audits/`.
`ficta logs audit --save` saves one now, and every audit ends with a total over the saved reports, so
the evidence outlives the traces.

When a request contains redacted values, Ficta defaults to adding a system/developer instruction that
asks the model to reproduce the exact surrogate literals. Exact reproduction lets Ficta restore the
original values in the response; models can otherwise truncate or editorialize opaque tokens. Set
`FICTA_PRESERVE_LITERALS=0` to disable this prompt modification for a run.

## Commands

```sh
ficta setup        # configure registry sources and optional shims
ficta doctor       # check registry loading and agent routing
ficta install      # install transparent claude/codex/pi/agy shims
ficta uninstall    # remove ficta-owned shims
ficta disable      # globally bypass installed shims without uninstalling
ficta enable       # re-enable installed shims globally
ficta claude       # launch an agent through ficta without shims
```

## Supported agents

| Agent       | Status   | Notes                                                                                                                                                                    |
| ----------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | Verified | Anthropic base-URL routing. Point the anthropic route at a local proxy to run alt models — see [`docs/anthropic-upstream-proxy.md`](./docs/anthropic-upstream-proxy.md). |
| Codex       | Verified | API-key and ChatGPT/OAuth flows — see [`docs/codex-oauth-intercept.md`](./docs/codex-oauth-intercept.md).                                                                |
| Pi          | Verified | Built-in `anthropic`/`openai`/`openai-codex` providers via ephemeral `PI_CODING_AGENT_DIR` + `models.json` base-URL override.                                            |
| Antigravity | Verified | Opt-in (`FICTA_AGY_ENABLED=1`). `agy` on a Google subscription via `CLOUD_CODE_URL` and an embedded server — see [`docs/agy.md`](./docs/agy.md).                         |

Only CLI agents that route **all** model traffic through the proxy are supported. IDE clients such as
Cursor are not — their agentic features bypass a custom base URL. See the
[threat model](./docs/threat-model.md#ide-clients-cursor-etc).

## Documentation

- [`docs/install.md`](./docs/install.md) — ficta shim installation and runtime behavior
- [`docs/threat-model.md`](./docs/threat-model.md) — exact promise, covered surfaces, and non-goals
- [`docs/plugins.md`](./docs/plugins.md) — registry-source, detector, and agent-integration plugins
- [`docs/control-plane.md`](./docs/control-plane.md) — language-neutral frontend integration and conformance contract
- [`docs/plugins.md#built-in-detector-plugin-pii`](./docs/plugins.md#built-in-detector-plugin-pii) — PII detector surfaces, backends, and failure policy
- [`docs/codex-oauth-intercept.md`](./docs/codex-oauth-intercept.md) — Codex ChatGPT/OAuth routing
- [`docs/agy.md`](./docs/agy.md) — Antigravity CLI routing, refusals, and what goes to Google directly
- [`docs/anthropic-upstream-proxy.md`](./docs/anthropic-upstream-proxy.md) — route `ficta claude` through a local Anthropic-compatible proxy to run alt models (e.g. sol via CLIProxyAPI)
- [`docs/benchmarks.md`](./docs/benchmarks.md) — performance notes
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) · [`SECURITY.md`](./SECURITY.md)

## Status

Ficta uses normal semver releases. Core exact-match redaction, restore, and fail-closed behavior is
covered by tests and local agent runs, but run `ficta doctor <agent>` before relying on a CLI setup.
Treat PII detection as best-effort and verify web-chat deployments with fake PII before sensitive use.

## License

MIT — see [`LICENSE`](./LICENSE).
