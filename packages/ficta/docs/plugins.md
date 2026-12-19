# Plugins and registry-source discovery

ficta separates the privacy-critical core from the places values come from.

The core invariant is:

> Plugins may own source-specific **config/setup metadata**, but at runtime they only **report
> values or detections**. The core engine/vault performs replacement, fail-closed leak checks, and restore.

That lets us add sources like Doppler/1Password or detectors like Gitleaks without letting plugin
code bypass the redaction boundary.

## Terminology

- **Plugin** — the umbrella term for a narrow extension point inside ficta. A plugin must explicitly
  declare a capability boundary; registry hooks are valid only on `kind: "registry-source"` plugins
  that also own their source-specific metadata.
- **Registry-source plugin** — loads exact protected values at launch, such as managed registry
  files, `.env`, process env, Doppler, or a future secret-manager source. This is the strongest
  exact-match layer.
- **Detector plugin** — inspects request text at runtime and reports values to protect. A PII
  integration should be described as a **PII detector plugin**. Detector coverage is best effort and
  secondary to registry-source exact matching.
- **Agent-integration plugin** — teaches ficta how to launch a coding agent through the local proxy,
  such as Claude Code, Codex, Pi, or Antigravity.
- **Registry policy contribution** — optional, safe metadata-only rules declared by the plugin that
  owns a domain. These rules can exclude exact identifiers such as env var names from protection;
  they never contain raw values or arbitrary code. Excluding a name is _un-protection_ — the inverse
  of the normal add-only contract — so core only enforces rules declared by trusted built-in
  plugins, and applies them wherever a named candidate enters protection (registry load and
  request-time detection alike). Rules from untrusted plugins are reported but not enforced.
  Alongside these plugin-declared rules, core synthesizes up to two trusted rules (plugin label
  `user-config`) from the user's own lists — the global `registry.exclude_names` /
  `FICTA_REGISTRY_EXCLUDE_NAMES`, and the current project's list from `~/.ficta/projects.json` /
  `FICTA_REGISTRY_PROJECT_EXCLUDE_NAMES`. The local user is trusted like a built-in. Both are
  prepended to the effective policy (global first) so an overlapping name attributes to the user,
  and `ficta review` is the interactive editor for them (see below). The review only ever toggles one
  of the user's own lists; it never duplicates or overrides a plugin-declared rule or the other list
  (those names are shown but not selectable).
- **Provider adapter** — provider/wire-format routing and restore support. This is core-owned for
  now; new provider support should be discussed before a large PR.
- **Addon** — a future packaging term for optional external code that may contain one or more
  plugins. ficta does not yet have a stable external addon API or automatic third-party plugin
  loading.

## Plugin types

Today a plugin can provide any of these capabilities:

1. **Registry source** — launch-time exact values. This is the exact-match layer: if a value is loaded
   here, ficta exact-matches it and fail-closes if it would reach the model verbatim in a covered
   request surface. A plain-looking value inside a filesystem-path-like token is left in place by
   default so agent paths keep working; a value that looks like credential material is replaced even
   there. Set `FICTA_REDACT_PATHS=1` to redact inside paths too. See the
   [threat model](./threat-model.md) for the exact rule.
2. **Detector** — request-time detections. This is the best-effort layer for unknown/pasted secrets
   or optional PII-like patterns; it is not the primary product promise.
3. **Agent integration** — how to launch a client through the ephemeral ficta proxy (`claude`,
   `codex`, `pi`, later `opencode`, etc.).

The TypeScript shape makes the registry boundary explicit:

```ts
type FictaPlugin = RegistrySourcePlugin | DetectorPlugin | AgentIntegrationPlugin;

interface RegistrySourcePlugin {
  kind: "registry-source";
  name: string;

  // Required: each registry source owns its TOML/env/default metadata and setup UX.
  config: RegistryPluginConfig;
  setup: RegistryPluginSetup;

  // Required: values and safe status only; never print protected values.
  discover(): readonly PluginDiscovery[];
  loadValues(): readonly ProtectedValue[];
}
```

A plugin that defines registry hooks (`loadValues`, `discover`, `config`, or `setup`) without
`kind: "registry-source"` and the required registry metadata fails validation. `ProtectedValue.value`
is the protected literal and must never be logged. `PluginDiscovery` is the safe thing the CLI may
print. Built-in `RegistryPluginConfig` / `RegistryPluginSetup` metadata lets each registry source
own its TOML/env bindings and setup prompts. `AgentIntegration` returns a launch plan; the CLI still
owns shim resolution, proxy lifecycle, and cleanup.

`loadValues()` returns _candidates_, not the final protected set: core (`loadPluginRegistry` /
`ProtectionEngine`) applies trusted registry-policy exclusions and the vault dedupes before anything
is protected. A source's discovery count is therefore a candidate count and can exceed the protected
total — the startup banner reconciles the difference (see "Launch-time discovery UX").

## Launch-time discovery UX

`ficta claude` / `ficta codex` / `ficta pi` starts by building a registry snapshot. To avoid
corrupting full-screen agent TUIs, interactive launches do not print startup diagnostics by default.
When stderr is redirected/piped (scripts, logs), or when you explicitly ask with `--ficta-verbose`,
the compact output is:

```txt
🔒 ficta ready — 47 protected values (48 loaded before dedupe)
   pi → http://127.0.0.1:59717
   sources: Doppler 34, managed registry 12, .env.local 4, process env 10
   secret shapes: on
   pii: off
```

Pass `--ficta-verbose` after the agent command (or set `FICTA_LOG_LEVEL=debug`) to show diagnostics
in an interactive terminal and include the full safe discovery report. Request-time proxy logs are
controlled only by `FICTA_LOG_LEVEL`: wrapped agents default it to `silent`, while explicit
`info`/`debug`/`trace` prints proxy logs to stderr for debugging.

```txt
source details:
  ✓ Doppler CLI (34 values) — loaded current config via `doppler secrets download --no-file --format json`; skipped 4 shorter than 8 chars
      current: 34 loaded
  ✓ managed registry files (12 values) — read 1 file(s)
      .data/protected-registry.json: 12 loaded
  ✓ env files (4 values) — read 1 file(s)
      .env: not found
      .env.local: 4 loaded
  ✓ process env (10 values) — enabled for secret-ish env names; skipped 4 shorter than 8 chars, 3 empty
```

When diagnostics are shown and nothing is loaded, the compact summary says so and the existing
passthrough/strict-mode warning explains what happens next. Run `ficta doctor` when you want the full
source report without launching an agent.

The source report is safe to print: counts + file/source names only, never values. Raw body logs
remain an explicit debugging opt-in only.

## Configuring built-in plugins

Persistent user config lives in `~/.ficta/config.toml` (written by `ficta setup`). Shell
`FICTA_*` environment variables still override the TOML for a single run, but normal plugin/source
configuration should live in TOML:

```toml
[registry]
min_len = 8
require = false

[registry.env_file]
enabled = true
paths = [".env", ".env.local"]

[registry.managed_file]
enabled = true
paths = [".data/protected-registry.json"]

[registry.process_env]
enabled = true
mode = "secret-ish"

[registry.doppler]
enabled = true
configs = "current" # or "all" / ["dev", "staging", "prod"]
project = ""
# command = "doppler"
timeout_ms = 5000

[secret_shapes]
enabled = true # default: detect secret shapes before the model
agents = true # default: also protect coding-agent launches

[pii]
enabled = false # set true to redact emails, SSNs, and card numbers before the model
agents = false
```

Set `FICTA_CONFIG_FILE=/path/to/config.toml` to use a different config file; `ficta setup` writes
to that same path. Set `FICTA_CONFIG_FILE=0` to disable user config loading; setup will then refuse
to run until you unset it or provide a real path.

## Built-in detector plugin: `secret-shapes`

The `secret-shapes` detector catches newly pasted secret-shaped values that were not present in the
launch-time registry. It is local and in-process: no network verification and no sidecar. The detector set includes common API key
prefixes, JWTs, PEM private keys, credential URLs with literal userinfo, Google OAuth access tokens,
AWS access key IDs and secret assignments such as `API_TOKEN=...`, passwords after a label in prose
(`Password: …`, `pwd=…`, and the German `Passwort:` / `Kennwort:`), plus probabilistic detection of
bare opaque values.

Bare opaque detection accepts whole whitespace/quote-delimited values: hexadecimal strings of
40–512 characters containing both letters and digits with entropy of at least 3.3 bits per character, or strings of 32–512 characters
using a base64/base64url-like alphabet with lowercase, uppercase, digits, and entropy of at least
4.5 bits per character. It also recognizes whole JSON text leaves. It does not extract fragments
from paths, URLs, or dotted identifiers. A bare hash can be indistinguishable from a credential
and can be protected too. Short, low-entropy, or differently delimited values may be missed.

This layer is **best effort**. It complements, but does not replace, registry exact matching: a value
loaded from a managed registry file, `.env`, process env, or Doppler gets the stronger
exact-match/fail-closed invariant, while a newly pasted value is protected only if it matches one of
the known shapes.

### Known coverage limits

Most of the shapes above are **value-only** — a vendor-prefixed key (`sk-…`, `ghp_…`, `AKIA…`), a
JWT, a PEM block, or a credential URL is caught wherever it appears, regardless of any surrounding
key. Two patterns instead pair a secret-ish **key** with an adjacent value, and that pairing is
deliberately conservative, so an _opaque_ value (a random blob with no recognizable vendor shape)
can still be missed in these positions if it does not independently match the bare-value checks:

| Shape                                   | Example                                                                       | Why                                                                                                                                                                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Secret-ish word at the start of the key | `token: …`, `secret: …`, `auth: …`                                            | The key pattern requires at least one character before the word. Relaxing this makes every `name: value` line in ordinary source a candidate — measured at +83% detections on a 4,000-file corpus, nearly all of them identifiers and i18n keys. |
| Decoration between separator and value  | `api_token: \|`, `api_token: >`, `- <value>`, `Authorization: Bearer <value>` | The value capture stops at the decoration, so the token that follows is not considered.                                                                                                                                                          |
| No separator at all                     | `deploy --api-token <value>`                                                  | The assignment pattern requires `:` or `=`.                                                                                                                                                                                                      |

Password words are the exception: `password`, `passwd`, `pwd`, `passwort`, and `kennwort` used as a
label (`Password: hunter2`, `Kennwort=…`) are detected even at the start of the key and with short
values. The value must contain a digit or a symbol and must not look like a type, identifier, dotted
code reference, path, template variable, YAML tag, masked value, Ficta surrogate, or `[REDACTED…]`
marker, so already-redacted text stays stable on a second pass.

Values that look like **filesystem paths** are also rejected on purpose, including `path:line`
locators from `grep`/`ripgrep`. Without that, a listing whose previous line ends in a token
containing a secret-ish word (`…/rotateToken`, `useAuth.ts`) would have the next path replaced by a
surrogate, silently removing entries from `git diff --name-only`, `ls`, and grep output that an
agent reads. A path segment that looks like credential material — a long unbroken run mixing letter
cases and digits — still disqualifies the value from path treatment.

Credential URLs whose password is entirely a recognized source-language variable expression (for
example a shell `${DB_PASSWORD}` reference) are also left intact. The source contains a runtime
reference, not the credential itself; replacing that reference with a surrogate would corrupt code
without hiding secret bytes. A URL containing a literal password is still detected.

None of this changes the exact-match promise: a value in the registry is protected regardless of the
shape it appears in. These limits apply only to the best-effort detection layer. If a secret matters,
register it rather than relying on shape detection — see [Threat model](./threat-model.md).

Like PII, it has separate web/standalone and agent-launch posture:

```toml
[secret_shapes]
enabled = true # web / standalone proxy
agents = true # coding-agent launches; set false to opt out
```

Secret detection defaults on for both surfaces, including unconfigured launches. Both toggles must
be true for coding-agent detection. Existing explicit false settings remain respected; upgrading
does not remove previous opt-outs. Set both settings above to true to enable it in an existing
configuration. For one agent run, an explicit shell `FICTA_SECRET_SHAPES_ENABLED=1` or `0` wins over
TOML. All detection remains best effort and does not verify whether credentials are live.

## Built-in detector plugin: `pii`

Unlike the registry sources below — which load _exact_ secrets to protect — the PII plugin is a
**detector**: it inspects request text at runtime and redacts PII before the model hop, restoring it
in the response. Detection is a _concept_ backed by a registry of pluggable **backends**, of which
one or more can run at a time: the in-process `regex` backend (emails, US SSNs, Luhn-validated
cards) is the always-available default, an out-of-process Microsoft Presidio sidecar (`presidio`)
covers general/rule-based PII, and an external OpenMed analyzer service (`openmed`) covers learned
medical/PHI-style spans. Backend selection is config-driven (see [Choosing backends](#choosing-backends)
below). Coverage is best-effort, not a guarantee; see [`threat-model.md`](./threat-model.md).

**Two surfaces, and their defaults differ on purpose.** PII posture is scoped to _where the request
came from_, because tokenizing an email inside code you're editing is rarely what you want, while
redacting it in a web-chat message usually is:

- **Web / standalone proxy** — governed by `[pii] enabled` (`FICTA_PII_ENABLED`). An unconfigured
  proxy is **off** (`envDefaults: { FICTA_PII_ENABLED: "0" }`) — a raw `ficta` run has PII detection disabled. After `ficta setup` it is **on**: the wizard's first PII prompt defaults to
  **yes** and persists `[pii] enabled = true`, because for the web UI, PII detection is a first-class
  part of the gateway.
- **Launched coding agents** (`ficta claude|codex|pi`) — **off by default even when `[pii] enabled`
  is on.** Re-enable them explicitly with `[pii] agents = true` (`FICTA_PII_AGENTS`). The setup
  wizard asks this as a second, default-**no** prompt (only when the proxy toggle is on, since
  `agents` is a no-op without `enabled`).

The persisted policy lives in TOML:

```toml
[pii]
enabled = true # web / standalone proxy
agents = true # coding-agent launches; off unless set to true
```

### Identity protection boundary

The shipped Presidio sidecar protects structured identity/contact/account values plus
context-qualified people, organizations, company registration numbers, birth dates, and personal
addresses. Organization aliases require an organization accepted in the same document; cue-scoped
OCR spacing is handled without globally registering a bare company-name stem.

It deliberately keeps amounts, rates, percentages, contract durations, notice and cure periods,
court names, jurisdictions, nationality labels, and ordinary business dates visible.
Those terms often carry the reasoning the model needs and are not identifying without attribution.
Use the exact registry or Gateway's pre-send selection for commercially confidential values such as
deal amounts, project codes, or clauses.

This behavior belongs to the reference Presidio deployment, not a Ficta engine profile. If you point
Ficta at another Presidio-compatible analyzer, that analyzer owns its recognizers and candidate
policy; Ficta applies its configured entity allowlist, minimum-length safeguard, and tokenization but
does not reinterpret raw PERSON/ORGANIZATION results.

**Precedence for a coding-agent launch**, highest first: (1) an explicit shell `FICTA_PII_ENABLED`
wins either way — the "flip it for a single run" escape hatch (`FICTA_PII_ENABLED=1 ficta claude`
turns it on for that run; `=0` forces it off); (2) otherwise PII is on for the agent iff **both**
`[pii] enabled` and `[pii] agents` are true. So `enabled = false` is a single kill switch across both
surfaces, and `agents = true` alone does nothing.

Mechanically, the `ficta <agent>` launcher resolves this to a single effective `FICTA_PII_ENABLED`
before the proxy loads, so the engine, the startup banner's `pii:` line, and `ficta doctor` all read
one flag. The standalone proxy (`startProxy()` on `FICTA_PORT`, which the web UI calls) reads `[pii]
enabled` directly and ignores `[pii] agents`.

### Choosing backends

PII detection can run multiple backends, selected by name via `FICTA_PII_BACKENDS` ↔ `[pii] backends`.
The deprecated single-backend setting, `FICTA_PII_BACKEND` ↔ `[pii] backend`, remains readable when
`backends` is unset so existing installations keep working; new setup and examples use only the
list form. Enabling PII never silently reaches for a sidecar — you opt into networked
backends explicitly:

```toml
[pii]
enabled = true
backends = ["presidio", "openmed"] # or ["regex"], ["presidio"], etc.
```

Equivalently `FICTA_PII_BACKENDS=presidio,openmed`. `ficta setup` prompts for the backend set and
URLs for selected sidecars. Unknown names are skipped and reported by `ficta doctor` and the startup
banner; if all configured names are unknown, Ficta falls back to `regex`.

Ficta always runs its local structured regex recognizer, then calls each selected network recognizer,
deduplicates exact matches, and resolves substring overlaps by confidence, medical specificity, then longer value. For
medical workflows, prefer `["presidio", "openmed"]`: Presidio remains stronger for deterministic and
custom general PII, while OpenMed adds medical/PHI-style learned detection.

### The `presidio` backend

ficta calls [`presidio-analyzer`](https://microsoft.github.io/presidio/) at the configured URL. Two
managed ways to run it build `packages/ficta/presidio/Dockerfile` and mount
`packages/ficta/presidio/default_recognizers.yaml` plus `nlp_engine.za.yaml`. The image is pinned to
a known Presidio base and registers `FictaSpacyIdentityRecognizer`: raw spaCy NER remains internal to
Presidio, while contextual admission, international registration numbers, aliases, transaction-table
organizations, and cue-scoped OCR fields are returned as final candidates. Single-word names are
admitted only next to a person cue (an honorific, a family relation, a task owner, an attendee list);
name fields in pasted JSON records and CSV exports, CIPC registration numbers, and numbered street
addresses are recognized without NER. General date recognition is disabled; birth-date recognition
is context-bound. The registry retains structured recognizers such as South African IDs and phones,
document identifiers, and Mauritius phones.

A valid South African ID number ends in a Luhn check digit, so Presidio's card recognizer also
accepts it, at the same score. When `ZA_ID_NUMBER` validated exactly the same span, the sidecar drops
the `CREDIT_CARD` result, so the ID is reported as an ID whatever order the recognizers ran in. A
Luhn-valid 13-digit number that is not a valid ID (an impossible date, for example) is still a card.
Ficta then prefers the sidecar's classification over its own regex-floor `credit-card` match for the
same value.

One-time codes (`ONE_TIME_CODE`) are 4–8 digit runs admitted only next to an OTP label in English or
German: `verification code 7731`, `Your one-time PIN: 55120931`, `Ihr Code lautet 4821`,
`TAN: 482913`, or a trailing label such as `7731 is your verification code`. The label is part of the
pattern rather than a Presidio context word, because Presidio's context enhancer matches context
words as substrings (`tan` inside "Standard") and only looks before a match. A bare "code" counts only
in OTP phrasing (`your code`, `Code lautet`, a sentence-opening `Code:`), so statute and postal numbers
such as `Civil Procedure Code 1908` or `postal code 2196` stay visible.

- **`pnpm sidecars`** (repo root, ↔ `docker-compose.sidecars.yml`) starts the shared sidecar stack
  detached with health-gated `--wait` and `--build`: the Gateway document converter plus Presidio
  (compose profiles `gateway` + `engine`). The opt-in OpenMed backend has its own profile — start it
  with `pnpm sidecars:openmed` when the backend set selects it. `pnpm sidecars:down` stops all
  profiles. This is the way to run them outside the dev wrapper — a server, a teammate's machine, a
  POC box. After pulling recognizer code or Presidio configuration changes, rerun `pnpm sidecars` so
  the local `ficta-presidio:dev` image is rebuilt and the analyzer is recreated; a plain Compose
  `up` can reuse the stale local image.
- **`pnpm sidecars:check`** compares Presidio's pinned base digest with the latest stable upstream release tag and the
  converter's recorded Python base with its registry tag (falling back to the local base cache
  for older images). Add `--openmed` to include OpenMed.
  It requires Docker/Buildx and registry access; an available update or an error fails it.
  **`pnpm check`** starts with this image check in advisory mode: an available update still fails
  it locally (in CI it is only a warning annotation), and Docker/registry failures warn without
  failing the checks. It never updates or restarts
  sidecars; ordinary lint/test failures still fail. **`pnpm check:with-sidecars`** is an alias.
- **`pnpm sidecars:update`** upgrades the Presidio version tag and digest after a successful build.
  It skips builds when recorded source/build inputs and base digests match, uses Docker caching for
  changed images, and lets Compose reuse unchanged containers while applying configuration changes.
  Older images without input metadata need one cached build. Use `--force` for uncached builds,
  refreshed converter dependencies, and forced container recreation. Health checks gate completion.
  Add `--openmed` to upgrade the default OpenMed tag/digest and recreate it too; explicit
  `OPENMED_IMAGE` overrides are pulled as configured.
  Stop `pnpm dev` first if it owns the ports. Review the changed pin, run detector regressions, and
  add a changeset before committing. Fixed Pandoc, optional GLiNER/torch, and model versions remain
  unchanged; checks cover image digests, not those dependencies or running-container versions.
- **Root `pnpm dev`** auto-manages the sidecars for whichever backends `FICTA_PII_BACKENDS`
  selects (force per-sidecar with `FICTA_PII_PRESIDIO_MANAGED` /
  `FICTA_PII_OPENMED_MANAGED`). It reuses anything already healthy at the configured URL — including
  compose-started containers — and tears down only what it started.

ficta calls `POST {url}/analyze` for each request **body** (header/query surfaces stay regex-based,
to avoid one request fanning out into many sidecar calls). To run the container by hand instead:

```sh
docker build -t ficta-presidio packages/ficta/presidio
docker run -d --name presidio-analyzer -p 5002:3000 \
  -v "$PWD/packages/ficta/presidio/default_recognizers.yaml:/app/ficta-presidio-recognizers.yaml:ro" \
  -v "$PWD/packages/ficta/presidio/nlp_engine.za.yaml:/app/ficta-nlp-engine.yaml:ro" \
  -e RECOGNIZER_REGISTRY_CONF_FILE=/app/ficta-presidio-recognizers.yaml \
  -e NLP_CONF_FILE=/app/ficta-nlp-engine.yaml \
  ficta-presidio
curl http://127.0.0.1:5002/health   # {"status":"..."} once ready
```

After changing or deploying the recognizer/NLP configuration, run the fully synthetic legal-identity
regression against the live sidecar. It verifies people, organizations and aliases, IDs, contact details and
international registrations while asserting that amounts, rates, dates, jurisdictions and timing
terms remain model-visible, with zero known survivors and exact restoration:

```sh
pnpm --filter @serovaai/ficta check:presidio
```

Config (`[pii.presidio]` ↔ `FICTA_PII_PRESIDIO_*`):

| TOML key          | env                                  | default                 | meaning                                  |
| ----------------- | ------------------------------------ | ----------------------- | ---------------------------------------- |
| `url`             | `FICTA_PII_PRESIDIO_URL`             | `http://127.0.0.1:5002` | analyzer base URL                        |
| `language`        | `FICTA_PII_PRESIDIO_LANGUAGE`        | `en`                    | analyzer language                        |
| `score_threshold` | `FICTA_PII_PRESIDIO_SCORE_THRESHOLD` | `0.5`                   | drop spans below this score              |
| `entities`        | `FICTA_PII_PRESIDIO_ENTITIES`        | _(default baseline)_    | entity allowlist (replaces the baseline) |
| `timeout_ms`      | `FICTA_PII_PRESIDIO_TIMEOUT_MS`      | `1500`                  | total detection budget per request       |

(The fail-open/fail-closed behavior when Presidio is unreachable is `[pii] fail_closed`, covered in
[Failure policy](#failure-policy--core-enforced-global-default--per-detector-override) below.)

**The shipped defaults are a reference profile, not a neutral universal.** The bundled Presidio
deployment (`presidio/default_recognizers.yaml`, `presidio/nlp_engine.za.yaml`) is tuned for
Southern-Africa legal-document workloads. Its registry is fully country-tagged, and the
`FICTA_PRESIDIO_SUPPORTED_COUNTRIES` env var on the sidecar (default `za,us,mu` — the SA-legal
reference profile) decides at load time which country-specific recognizers run; locale-agnostic
recognizers (email, credit card, document IDs, the identity NER recognizer) always load. Country
scope is deliberately load-time and per-deployment — recognizers like UK_PASSPORT are unsound
outside their home jurisdiction, and there is no per-request widening. Deployments with a different
locale or domain edit the country list, mount their own recognizer YAML into the sidecar, or point
Ficta at any Presidio-compatible analyzer they operate (see the note above — the analyzer owns its
recognizers).

A detected value replaces **every** eligible occurrence of that string in the body. Leaving
`entities` / `FICTA_PII_PRESIDIO_ENTITIES` unset (the default) omits the `entities` field from
`/analyze`: the sidecar runs exactly the recognizers its registry loaded under the deployment's
country scope, which _is_ the intended detection surface — there is deliberately no TypeScript-side
mirror of the registry to keep in sync. A non-empty list narrows detection to exactly those types
(sent to the analyzer and re-applied client-side) — e.g.
`entities = ["PERSON", "PHONE_NUMBER", "LOCATION", "EMAIL_ADDRESS"]` for coding-agent traffic.
**Hazard:** the identity recognizer emits its NER entities (`PERSON`, `ORGANIZATION`, `DATE_TIME`,
`LOCATION`, `COMPANY_REGISTRATION`) only when the request omits `entities` or lists them — a
partial allowlist naming structured types but not the NER names silently disables all NER coverage.
Configure the complete set you intend, or leave it unset. Values shorter than 4 chars are dropped
regardless, to avoid shredding normal prose.

GLiNER is an evaluation option inside the same Presidio image, not a Ficta backend or default. In a
source checkout, build with `--build-arg INSTALL_GLINER=1`, run it with
`FICTA_PRESIDIO_NER=gliner`, and compare analyzer URLs using
`pnpm --filter @serovaai/ficta bench:pii-ner -- --spacy-url=... --gliner-url=...`. The
checked-in legal corpus recommends GLiNER only when it improves both identity recall and legal-text
precision by at least two percentage points; the current corpus keeps spaCy.

GLiNER spans scoring at least `FICTA_PRESIDIO_GLINER_TRUST_SCORE` (default `0.7`) skip the
name-shape checks written for spaCy, so lowercase names, lone first names and organisations without a
company designator survive. They still pass the court, role-word and field-label vetoes. Only the
identity entities are sent to the model as labels; structured types stay with the pattern
recognizers. GLiNER is several times slower than spaCy on CPU (seconds for a multi-kilobyte
request), so raise `FICTA_PII_PRESIDIO_TIMEOUT_MS` (and the analyzer's gunicorn worker timeout for
very large requests) when you run it.

**Known limitation:** the GLiNER mode uses Presidio's character chunker, which keeps a long unbroken
string (for example a large base64 blob) as one chunk. The model then processes it in a single pass
and can exhaust the sidecar's memory. Treat this mode as evaluation only; do not expose it to
untrusted input.

### The `openmed` backend

For medical workspaces, run the upstream [OpenMed](https://github.com/maziyarpanahi/openmed) REST
service **alongside** Presidio — unmodified, the same operational model as Presidio — and select it
as the `openmed` backend. It speaks OpenMed's own strict API: Ficta calls `POST {url}/pii/extract` for each request **body**
(header/query surfaces stay regex-based) and probes `GET /health`. Detection only — Ficta owns
tokenize/restore; OpenMed's de-identification endpoints are not used.

Upstream publishes a multi-arch service image at `ghcr.io/maziyarpanahi/openmed` (amd64 + arm64,
cosign-signed), pulled automatically like the Presidio image — `pnpm sidecars:openmed` runs it via
`docker-compose.sidecars.yml` (its own compose profile, since most setups don't select it), and
root `pnpm dev` auto-manages it when the backend set includes `openmed` (force with `FICTA_PII_OPENMED_MANAGED`; pin a tag or substitute a locally
built patched image via `FICTA_PII_OPENMED_IMAGE`). The HuggingFace cache lives in the
`openmed-hf-cache` Docker volume, so only the first start on a machine pulls the image and downloads
the model (startup budget `FICTA_PII_OPENMED_STARTUP_TIMEOUT_MS`, default 300000).

To run the container by hand instead (serves on 8080):

```sh
docker run --rm -p 5004:8080 \
  -e OPENMED_SERVICE_PRELOAD_MODELS=OpenMed/OpenMed-PII-SuperClinical-Small-44M-v1 \
  -e OPENMED_SERVICE_KEEP_ALIVE=10m \
  -e OPENMED_TORCH_ATTENTION_BACKEND=eager \
  -v openmed-hf-cache:/root/.cache/huggingface \
  ghcr.io/maziyarpanahi/openmed:v2.5.0@sha256:1847d2454f88ef9db234eada2ef6308950a13f5ed8d108caabc13281e84d707b
curl http://127.0.0.1:5004/health   # ok once ready
```

(`OPENMED_TORCH_ATTENTION_BACKEND=eager` is required for the default DeBERTa-based PII models on the
CPU image — its transformers/torch combination rejects the SDPA attention path for that architecture.)

Then point Ficta at it:

```sh
FICTA_PII_ENABLED=1 \
FICTA_PII_BACKENDS=presidio,openmed \
ficta claude
```

Config (`[pii.openmed]` ↔ `FICTA_PII_OPENMED_*`):

| TOML key          | env                                 | default                 | meaning                                        |
| ----------------- | ----------------------------------- | ----------------------- | ---------------------------------------------- |
| `url`             | `FICTA_PII_OPENMED_URL`             | `http://127.0.0.1:5004` | service base URL                               |
| `model`           | `FICTA_PII_OPENMED_MODEL`           | _(server default)_      | model repo id sent as `model_name`             |
| `lang`            | `FICTA_PII_OPENMED_LANG`            | `en`                    | PII language                                   |
| `score_threshold` | `FICTA_PII_OPENMED_SCORE_THRESHOLD` | `0.5`                   | drop entities below this confidence            |
| `entities`        | `FICTA_PII_OPENMED_ENTITIES`        | _(all)_                 | canonical-label allowlist, applied client-side |
| `timeout_ms`      | `FICTA_PII_OPENMED_TIMEOUT_MS`      | `2500`                  | total detection budget per request             |

Transformer inference is slower than Presidio's rule engine — preload the model
(`OPENMED_SERVICE_PRELOAD_MODELS`) so a cold start doesn't consume the request budget. OpenMed
detections merge with the other backends' results and win overlap ties (medical specificity). The
same caveat applies: best-effort PII/PHI reduction, not a HIPAA
de-identification guarantee.

### Failure policy — core-enforced, global default + per-detector override

When a selected backend cannot run — e.g. a sidecar is down or slow past `timeout_ms` — the detector
records the outage and applies the configured failure policy. In fail-open mode, the failed backend is
skipped while reachable selected backends still run. In fail-closed mode, the request is blocked.

The decision resolves **per-detector override, else global default**:

| Setting                                                   | Scope              | Default                      | Effect when a detector backend is unreachable                   |
| --------------------------------------------------------- | ------------------ | ---------------------------- | --------------------------------------------------------------- |
| `[detection] fail_closed` / `FICTA_FAIL_CLOSED_DETECTION` | all detectors      | `false`                      | global default: fail-open (skip) unless a detector overrides    |
| `[pii] fail_closed` / `FICTA_PII_FAIL_CLOSED`             | the `pii` detector | _(unset → defers to global)_ | override: `true` blocks, `false` forces fail-open, unset defers |

- **Fail-open** — skip the failed backend for that request (one-time warning) and forward with any
  other reachable backend detections. Best-effort; PII covered only by the failed backend may reach
  the model unredacted while it is down.
- **Fail-closed** — block the request with a `503 ficta_blocked` response; nothing reaches the model
  until every selected backend is reachable.

Best-effort deployments keep the defaults; compliance deployments that must never send unscreened data
set `[pii] fail_closed = true` (or the global `[detection] fail_closed = true`) and run the sidecar
under a supervisor. `ficta setup` prompts for the per-PII override when a sidecar backend (Presidio or OpenMed) is selected.

This is **core-enforced**: a detector plugin exposes its `failClosed()` config but never blocks the
request itself — the engine resolves the policy and the transport returns the 503. It is also
**independent of the global `FICTA_FAIL_CLOSED`**, which blocks only when a _registered exact secret_
would leak (a different condition, default on) — unaffected by a detector's availability. `ficta
doctor` probes `/health` and, when `presidio` is selected but unreachable, warns whether requests are
being skipped or blocked given the resolved policy.

## Built-in registry source: `doppler-cli`

The Doppler CLI plugin runs before the agent launches and attempts to load exact values with:

```sh
doppler secrets download --no-file --format json --no-fallback --silent
```

Default TOML:

```toml
[registry.doppler]
enabled = true
configs = "current"
```

Disable it with:

```toml
[registry.doppler]
enabled = false
```

By default only Doppler's active config for the current repo/scope is loaded. To cover agents that
may call other configs, set:

```toml
[registry.doppler]
configs = ["dev", "staging", "prod"]
# or:
# configs = "all"
project = "my-project" # optional explicit project
```

Enabling this source makes Doppler available opportunistically; it does not require every launch
directory to belong to a Doppler project. Before listing configs or downloading secrets, ficta asks
the CLI for the directory's locally resolved project/config metadata. If the required scope is
absent, the source reports `not_found` and makes no Doppler API or secrets request. To opt in, run
`doppler setup` in that directory, provide explicit `registry.doppler` settings, or use Doppler's
`DOPPLER_PROJECT` / `DOPPLER_CONFIG` / scoped `DOPPLER_TOKEN` environment routing.

The command output is parsed in memory, filtered by `registry.min_len`, and never printed.
Discovery output contains only counts/status/config names. The startup timeout defaults to 5 seconds
and can be changed with `registry.doppler.timeout_ms`.

`registry.doppler.command` / `FICTA_REGISTRY_DOPPLER_COMMAND` is trusted local config: ficta
executes that command directly (without a shell), refuses project-local or world-writable resolved
commands, and passes a minimal Doppler/HOME/proxy environment so the real Doppler CLI can
authenticate. Only point it at a trusted executable you control; do not accept this setting from
untrusted project files or shell snippets.

This is the source that protects values if the agent later runs `doppler ...`: the secrets are
already registered before the model session starts. Loading `all` configs is explicit so a dev
session does not silently pull prod secrets into RAM unless you ask for that coverage.

The Doppler plugin also declares a registry-policy exclusion for Doppler-owned metadata env names:
`DOPPLER_CONFIG`, `DOPPLER_ENVIRONMENT`, and `DOPPLER_PROJECT`. Because Doppler is a trusted built-in,
core enforces that exclusion wherever a candidate by one of those names would enter protection, so
the process-env source will not surrogate local routing/config labels. The exclusion is a precise
negative override on top of the secret-ish heuristic — those names still match the heuristic, they
are just dropped afterward. Credential variables such as `DOPPLER_TOKEN` are not on the exclusion
list and remain protected by the normal `TOKEN` heuristic.

The known-env plugin declares a second trusted exclusion, `well-known-config-env-names`, for env vars
whose values are runtime mode, locale, region, or log settings: `NODE_ENV`, `RAILS_ENV`, `APP_ENV`
and the other framework environment names, `AWS_REGION`, `AWS_DEFAULT_REGION`, `LOG_LEVEL`,
`RUST_LOG`, `LANG`, `LC_ALL`, `TZ`, and terminal color settings. Their values are ordinary words
such as `development` or `eu-central-1`, so protecting them would replace every ordinary mention of
that word. Like the Doppler rule, it matches by name and applies to every source, including whole
Doppler configs.

## Built-in registry source: `managed-registry-file`

This plugin loads admin-approved literal values and registered entities from JSON files. It is separate from
`known-env-values`: env sources protect runtime/config material such as API keys and database URLs,
while managed registry files protect domain values such as client names, matter IDs, patient IDs,
account numbers, project names, and aliases. Managed entities retain one durable identity plus explicit
form boundaries inside the engine; every surface still uses the same vault, fail-closed leak checks, and
restore path as literal registry values.

On trusted keyed request bodies, an `entity` entry renders as a context-bound `FICTA_ORG_…_…` or
`FICTA_PERSON_…_…` family. Its canonical and explicit forms share an entity tag, and exact restoration
uses a separate surface tag. A uniquely anchored, high-confidence detected organization alias may
join that family but keeps detector authority and confidence. Probabilistic, conflicting, or ambiguous
aliases and detector-only entities stay on literal tokens. The `opaque`/`typed` surrogate setting
continues to control literal entries and unstructured env, process-env, and Doppler values independently.

Default TOML:

```toml
[registry.managed_file]
enabled = true
paths = [".data/protected-registry.json"]
```

Add extra files, point at Gateway's exported file, or disable the source:

```toml
[registry.managed_file]
enabled = true
paths = ["/absolute/path/from/gateway/protected-registry.json"]

# or:
# enabled = false
```

Canonical file shape:

```json
{
  "schema": "ficta.managed-registry.v1",
  "revision": "8fe0f1e0-4e6c-4627-afcb-4628993ad0af",
  "generatedBy": "ficta-gateway",
  "generatedAt": "2026-07-10T10:00:00.000Z",
  "entries": [
    {
      "id": "entry-1",
      "protectionKind": "entity",
      "entityType": "organization",
      "canonicalValue": "Northstar Biologics (Pty) Ltd",
      "forms": [{ "value": "Northstar", "kind": "short_name", "boundary": "token" }]
    },
    {
      "id": "entry-2",
      "protectionKind": "literal",
      "value": "ZA-12345",
      "semanticType": "account"
    }
  ]
}
```

Validation covers the complete configured file set before any record is admitted: IDs must be unique,
and a case/whitespace-normalized entity form cannot belong to two entities. Entity canonicals always
match as substrings. Every additional form declares `substring` or Unicode-aware `token` boundaries
explicitly, so managed entries do not use `registry.min_len` to infer or discard forms. Gateway-local
workflow fields such as matter scope and review role are not exported.

`revision` is a required non-sensitive generation identifier. Gateway changes it on every atomic
publication and sends it to `POST /__ficta/registry/reload`, allowing the proxy to acknowledge that
exact file generation rather than treating an ambiguous `added: 0` as success. A reload admits only
wholly new IDs. Edits, form changes, and removals leave the previous protection active and return
`restartRequired: true`; an invalid reload retains the previous snapshot. Discovery and reload output
report only file paths, statuses, and counts.

## Built-in registry source: `known-env-values`

This plugin exposes two discovered sources:

### Env files

Default TOML:

```toml
[registry.env_file]
enabled = true
paths = [".env", ".env.local"]
```

Add extra files, or disable the source:

```toml
[registry.env_file]
enabled = true
paths = [".env", ".env.production", "config/secrets.env"]

# or:
# enabled = false
```

### Process env

By default, the wrapper loads process-env values whose names look secret-ish. This protects common
agent behavior like running `env` or printing tool output that includes inherited API keys. Disable
it only if the extra exact-match values cause unacceptable false positives:

```toml
[registry.process_env]
enabled = true
mode = "secret-ish" # or "all"

# or:
# enabled = false
```

Secret-ish names are matched by a conservative name filter such as `KEY`, `TOKEN`, `SECRET`,
`PASSWORD`, `JWT`, `DATABASE`, `OPENAI`, `ANTHROPIC`, `AWS`, `GITHUB`, `DOPPLER`, and similar.
Trusted provider-owned metadata exclusions from registry-policy contributions are then applied as a
negative override, dropping precise non-secret names the heuristic matched. Proxy-internal values
that child agents do not need, such as `FICTA_SURROGATE_KEY`, are not passed to the child agent
process.

### Reviewing what gets redacted (`ficta review`)

The default posture is to redact every discovered value; deciding what _not_ to redact is a
per-name opt-out, not a length heuristic. `ficta review` (also offered as a step in `ficta setup`)
loads the registry and shows the discovered names — grouped by source, never the values. Each name is
pre-selected as "protect" _unless_ a heuristic classifier flags it as likely non-secret, in which
case it starts unchecked with a reason hint (e.g. "probably not a secret — looks like a URL (no
credentials)"). The classifier reads the discovered value(s) once, in memory only, to decide — a
credential-shaped or high-entropy value is always kept protected (so `DATABASE_URL` with an embedded
password stays checked), while credential-free URLs, filesystem/socket paths, booleans/enums, and
well-known config names (`AWS_PROFILE`, `LOG_LEVEL`, `*_PROMPT_*`, …) default to unchecked. The
verdict is a fixed label; no value text is ever stored on a candidate, rendered, or hinted. This only
changes the prompt's _default_ selection — nothing is persisted until you submit, which is your
confirmation; cancelling reports that the suggested exclusions were not saved.

Exclusions are per project by default, because the names on offer come from the current project's
`.env` files, Doppler config, and shell. `ficta review` writes the list for the current project —
the nearest ancestor directory holding `.git`, else the working directory — to
`~/.ficta/projects.json` (0600, beside `config.toml`), and agent launches from anywhere inside that
project load it as `FICTA_REGISTRY_PROJECT_EXCLUDE_NAMES`. `ficta review --global` edits
`registry.exclude_names` / `FICTA_REGISTRY_EXCLUDE_NAMES` in `config.toml` instead, which applies to
every project. The two lists add together; each review shows the other list's names as fixed. The
project list is deliberately stored in the user's home directory and never read from a file inside
the repository, so a cloned or checked-in repository cannot un-protect anything. Re-selecting a
previously-excluded name removes it from the list being edited. Excluded names
are enforced at both the registry-load and request-time-detection seams and are listed in the
startup banner and `ficta doctor`. The older `registry.min_len` filter still applies to unstructured
env/Doppler registry candidates as a silent default of 8 (short values overmatch normal text), but is
no longer a setup prompt. Managed entity forms instead carry an explicit boundary policy.

## Optional detector plugins

Detector plugins run during request redaction. They are useful for high-confidence unknown secrets
or PII-like values, but they are best-effort and should not be the headline claim:

```ts
const emailDetector: FictaPlugin = {
  name: "email-detector",
  kind: "detector",
  detectText(text) {
    return [...new Set(text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [])].map((value) => ({
      name: "EMAIL",
      value,
      source: "email-detector",
      kind: "pii",
      confidence: "high",
    }));
  },
};
```

A detector's settings come from the engine that calls it, not from the process environment: every
`detectText`/`detectBodyLeaves` context, and `discover()`/`failClosed()`, receive a `runtime` with
that engine's resolved `EngineConfig` and warn sink. The ficta proxy builds that config from env and
`config.toml` once at startup, so two engines in one process can run with different settings.

Detector output enters the same vault as registry values, but the protection claim is different:

- registry exact values: **covered by the exact-match fail-closed invariant in covered request surfaces**
- detector values: **best effort, depending on detector coverage/precision**

## Built-in agent integrations

The `builtin-agent-integrations` plugin currently provides:

- `claude` — launches the real Claude Code executable with `ANTHROPIC_BASE_URL=<ficta>`,
  `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1` and `DISABLE_ERROR_REPORTING=1` (each unless already
  set; see
  [Claude Code first-party mode](./threat-model.md#claude-code-first-party-mode)). Its
  `preflight` refuses `claude remote-control` and warns on `--remote-control`/`--rc`: Claude Code
  starts the remote-control bridge only when `ANTHROPIC_BASE_URL` is unset or its host is exactly
  `api.anthropic.com`, so under ficta the flag is a silent no-op (see
  [Remote control](./threat-model.md#remote-control-is-out-of-scope)).
- `codex` — launches the real Codex executable with temporary `-c` provider overrides; detects
  ChatGPT/OAuth auth and adds `requires_openai_auth` when needed, and sets `analytics.enabled=false`
  because Codex housekeeping (including analytics) no longer routes through ficta.
- `pi` — launches Pi with `PI_CODING_AGENT_DIR` pointed at an ephemeral agent dir that symlinks the
  user's real `auth.json`/`settings.json`/`trust.json`/sessions and swaps in a generated `models.json`
  whose `providers` override the base URLs of the built-in `anthropic` (`<ficta>`), `openai`
  (`<ficta>/v1`), and `openai-codex` (`<ficta>/backend-api`) providers. A `models.json` provider base
  URL is the only override Pi reliably honors — its extension `registerProvider({ baseUrl })` patches
  model copies after load and never reaches the request layer. User-defined providers are preserved
  untouched; since they point at their own upstreams, ficta cannot route them.
- `agy` — opt-in (`optIn`: left out of shims, help, and launches until `FICTA_AGY_ENABLED` is on);
  launches the Antigravity CLI with `CLOUD_CODE_URL` set to the proxy and `--no-server`
  (except for `agy acp`, which embeds its server already), so its Code Assist traffic is routed to
  `FICTA_CLOUDCODE_UPSTREAM`. Its `preflight` refuses invocations that use the shared server or
  remote agents. See [agy.md](./agy.md).

Shim installation is derived from the registered agent integrations, not a hardcoded command list.

## Safety rules for plugins

- Never log or print `ProtectedValue.value`.
- `discover()` output must be safe metadata only.
- Keep secret-manager calls launch-time; request-time plugins should be local and fast.
- Use timeouts for external CLI integrations.
- The request path should only add values/detections; the core remains responsible for redaction,
  leak counting, and restore.

External/community plugins should be explicit opt-in later. Built-ins are trusted and loaded by
default.

### Managed entity ambiguity and registry fingerprints

Managed people and organization entries share the engine roster's validation rules. A canonical
name claimed by another entry, or a literal conflicting with an entity surface, rejects the load.
An alias shared by multiple entities, across all configured files, is linked to none of them but
stays registered: it is matched exactly, as a whole word, with its own unlinked token, so it never
falls back to best-effort detection. Error messages name the files involved, never entry ids or
values.
Reload reports `ambiguousForms` and a keyed `fingerprint` of the records actually active in the
process. Additions apply live; changes and removals still require restart. The fingerprint reflects
the retained records until that restart and is included in scoped egress proofs.

Proxy operators can configure `detection.entity_priority` and `dispositions.destroy.categories`
with optional `[dispositions.destroy.labels]` overrides. Their environment equivalents are
`FICTA_ENTITY_PRIORITY` and `FICTA_DESTROY_CATEGORIES` (comma-separated), and `FICTA_DESTROY_LABELS`
(a JSON object of marker strings). Defaults preserve all detected values reversibly. Destroy
changes disposition after detection, not detection coverage; registered values always restore.
