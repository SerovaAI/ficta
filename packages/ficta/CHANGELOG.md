# Changelog

## 0.13.0

### Minor Changes

- [#175](https://github.com/SerovaAI/ficta/pull/175) [`c8b2253`](https://github.com/SerovaAI/ficta/commit/c8b225327b7a47845d6ea4019b99fac0fff90296) Thanks [@steflsd](https://github.com/steflsd)! - Add the Antigravity CLI (`agy`) as an opt-in agent on a Google subscription (`FICTA_AGY_ENABLED=1` or `[agents] agy = true`; until then no `agy` shim is installed). `ficta agy` routes agy's Code Assist traffic through ficta via `CLOUD_CODE_URL` with `--no-server`, refuses invocations ficta cannot route (`--server`, `agentview`, `--remote-agent`, `remote-control start`), and forwards to `daily-cloudcode-pa.googleapis.com` (`FICTA_CLOUDCODE_UPSTREAM`). The engine gains a `gemini` wire: requests keep the Code Assist envelope and thought signatures untouched, the preservation instruction is appended as a system part without re-encoding the request, and streamed text, thoughts and function-call arguments are restored. The config posture reports the new `cloudcode` upstream.

### Patch Changes

- [#178](https://github.com/SerovaAI/ficta/pull/178) [`9a41188`](https://github.com/SerovaAI/ficta/commit/9a41188001113b2e1eead19fe8af7306861ec2dc) Thanks [@steflsd](https://github.com/steflsd)! - Forward agent requests with only the agent's own headers. Ficta no longer adds the `accept`, `accept-language` and `sec-fetch-mode` headers that Node's `fetch` inserted, and keeps the agent's own `accept-encoding` (limited to codings Ficta can decode) instead of replacing it. Redirects are still followed inside Ficta, and compressed responses are still decoded for restore.
- Updated dependencies [[`c8b2253`](https://github.com/SerovaAI/ficta/commit/c8b225327b7a47845d6ea4019b99fac0fff90296), [`f8e2228`](https://github.com/SerovaAI/ficta/commit/f8e22288b07d8e63cf587fc10150a2c17e88556b)]:
  - @serovaai/ficta-engine@0.13.0
  - @serovaai/ficta-contract@0.5.0
  - @serovaai/ficta-protocol@0.13.0

## 0.12.2

### Patch Changes

- [#172](https://github.com/SerovaAI/ficta/pull/172) [`ca23f19`](https://github.com/SerovaAI/ficta/commit/ca23f19176bfde5291af1e75d4bc0ae08c56ab64) Thanks [@steflsd](https://github.com/steflsd)! - Require Node.js 26.15.1 on the Node 26 line (`^22.23.5 || ^24.22.3 || >=26.15.1`). Earlier 26.x releases are affected by CVE-2026-143945, a critical `JSON.parse` vulnerability. Node 22 and 24 are not affected.
- Updated dependencies [[`ca23f19`](https://github.com/SerovaAI/ficta/commit/ca23f19176bfde5291af1e75d4bc0ae08c56ab64)]:
  - @serovaai/ficta-contract@0.4.4
  - @serovaai/ficta-engine@0.12.2
  - @serovaai/ficta-protocol@0.12.2

## 0.12.1

### Patch Changes

- [#160](https://github.com/SerovaAI/ficta/pull/160) [`22e3970`](https://github.com/SerovaAI/ficta/commit/22e3970c169908296fd995fea3f413914b7807bb) Thanks [@steflsd](https://github.com/steflsd)! - Route Anthropic `/v1/models` requests to Anthropic instead of OpenAI, so Claude Code's `/model` picker shows the account's full model list through Ficta.

- [#161](https://github.com/SerovaAI/ficta/pull/161) [`10c0947`](https://github.com/SerovaAI/ficta/commit/10c0947f14053634f87880cc7f48703f54543ce2) Thanks [@steflsd](https://github.com/steflsd)! - Fix several audit findings: an agent killed by a signal no longer makes `ficta` exit 0, `ficta setup` no longer resets a hand-set `registry.require` or `redaction.fail_closed`, a failed response-log write can no longer exit the proxy, the email detector no longer goes quadratic on long unbroken runs, `detection.entityPriority` now holds on later turns of a scope, and a typed-style value named like an `Object.prototype` member gets a valid surrogate. Docs corrected (plugin example, OpenMed backend name, control-plane response openness).

- [#170](https://github.com/SerovaAI/ficta/pull/170) [`76d2a1f`](https://github.com/SerovaAI/ficta/commit/76d2a1fd0645934515b077b793baddde6975812b) Thanks [@steflsd](https://github.com/steflsd)! - Cancel upstream requests when clients disconnect and respect UTF-8 byte limits in captured responses.

- [#162](https://github.com/SerovaAI/ficta/pull/162) [`fcd9c08`](https://github.com/SerovaAI/ficta/commit/fcd9c0882135d5972c1939e5021083f99407ab3b) Thanks [@steflsd](https://github.com/steflsd)! - `ficta claude` now sets `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1` so Claude Code's `/model` picker lists current models (such as Fable 5.2) instead of a stale cached list. It also sets `DISABLE_ERROR_REPORTING=1`, since first-party mode would send crash reports directly to Anthropic. Memory sync is left on and goes directly to Anthropic, outside ficta; the threat model documents how to turn it off.

- [#165](https://github.com/SerovaAI/ficta/pull/165) [`ce6f108`](https://github.com/SerovaAI/ficta/commit/ce6f1080b3a59f5e5d2c19b978b359dcc9816139) Thanks [@steflsd](https://github.com/steflsd)! - Document Claude Code cross-session messages to other machines and cloud sessions as a path outside ficta in the threat model.

- [#158](https://github.com/SerovaAI/ficta/pull/158) [`6fd188c`](https://github.com/SerovaAI/ficta/commit/6fd188c8727e461c6ff917eb3b1fcbfe36b82ff1) Thanks [@steflsd](https://github.com/steflsd)! - Docs: the threat model and plugin guide now describe the path rule as it works since 0.12.0. Only plain-looking registered values are left in place inside file paths. Credential-looking values are replaced even there, and JSON-escaped text never counts as a path. `ficta logs audit` lists what the exception kept.

- [#166](https://github.com/SerovaAI/ficta/pull/166) [`30f69a5`](https://github.com/SerovaAI/ficta/commit/30f69a5bf7ba76096c433c21b0c303019db39f23) Thanks [@steflsd](https://github.com/steflsd)! - Require the November 2026 Node.js security releases (`^22.23.5 || ^24.22.3 || >=26.13.1`) and recommend Node 26 LTS.

- [#168](https://github.com/SerovaAI/ficta/pull/168) [`fbcb0d2`](https://github.com/SerovaAI/ficta/commit/fbcb0d25e90255c791fbc86c26c1de07fa57b07a) Thanks [@steflsd](https://github.com/steflsd)! - `pnpm sidecars:check` and local `pnpm check` now fail when a sidecar image update is available instead of only printing it; CI reports it as a warning annotation.

- [#169](https://github.com/SerovaAI/ficta/pull/169) [`b6fdf38`](https://github.com/SerovaAI/ficta/commit/b6fdf38133f3862bf7c45a707f9067a9a68034d6) Thanks [@steflsd](https://github.com/steflsd)! - Threat model: correct the remote MCP note (exact-value egress checks need no per-server schema) and list a content-aware egress proxy under "What to use alongside ficta".
- Updated dependencies [[`10c0947`](https://github.com/SerovaAI/ficta/commit/10c0947f14053634f87880cc7f48703f54543ce2), [`30f69a5`](https://github.com/SerovaAI/ficta/commit/30f69a5bf7ba76096c433c21b0c303019db39f23)]:
  - @serovaai/ficta-contract@0.4.3
  - @serovaai/ficta-engine@0.12.1
  - @serovaai/ficta-protocol@0.12.1

## 0.12.0

### Minor Changes

- [#156](https://github.com/SerovaAI/ficta/pull/156) [`713de07`](https://github.com/SerovaAI/ficta/commit/713de0777f133901ac1776ede517e00da7c5113a) Thanks [@steflsd](https://github.com/steflsd)! - `ficta logs audit` keeps its evidence. Before log pruning deletes a session's raw traces, ficta now audits them and saves the values-free report under `~/.ficta/logs/audits/`, and `ficta logs audit --save` saves one on demand. Each audit ends with a total over the saved reports: requests audited, capture units, and distinct leak findings. The audit also lists the plain protected values it sees inside file paths, reports a credential-looking value inside a path as a leak (redaction never keeps one there), and no longer flags Claude Code's device id in `metadata.user_id`. The engine exports `looksLikeCredentialMaterial` and `isClaudeCodeUserId` so the audit and redaction use the same rules.

- [#148](https://github.com/SerovaAI/ficta/pull/148) [`f833984`](https://github.com/SerovaAI/ficta/commit/f8339844dcb9dc4a411b9834a568356ff9c685a2) Thanks [@steflsd](https://github.com/steflsd)! - Defend the local proxy against web pages. The proxy now refuses a request whose `Host` header is not an IP literal, a loopback name, or a name in the new `FICTA_ALLOWED_HOSTS`, which blocks DNS rebinding. Its `/__ficta/*` control routes also refuse any request carrying browser provenance (`Origin`, or a cross-site `Sec-Fetch-Site`). Before this, a page could rewrite `config.toml` through `PATCH /__ficta/config` on the standalone proxy (for example setting `fail_closed = false`), toggle trace capture, or trigger a registry reload. If you reach the proxy by a DNS name other than `localhost`, add it to `FICTA_ALLOWED_HOSTS`.

- [#152](https://github.com/SerovaAI/ficta/pull/152) [`4f030c5`](https://github.com/SerovaAI/ficta/commit/4f030c56f00f1d45d9ca7211ce9e4dc9157b53aa) Thanks [@steflsd](https://github.com/steflsd)! - Add `ficta stats`, which totals protection stats across every logged session by agent, model, surface, label, and day (`--since`, `--json`). Stop protecting well-known runtime config env vars such as `NODE_ENV`, `AWS_REGION`, and `LANG`, whose ordinary-word values were being replaced throughout conversations.

- [#150](https://github.com/SerovaAI/ficta/pull/150) [`0cebf28`](https://github.com/SerovaAI/ficta/commit/0cebf281482f62d3e13a4a98a20669c9f7fcb45d) Thanks [@steflsd](https://github.com/steflsd)! - Read `~/.ficta/config.toml` with a real TOML parser. Multi-line arrays (one managed-registry path per line) no longer collapse to the path `[`, which left the registry unloaded and was then written back as `paths = ["["]`. A config file that is not valid TOML now stops `ficta` with the parse error instead of silently dropping settings, and a configured managed-registry file that does not exist is reported as a registry source error, so `registry.require = true` blocks rather than reporting ready. If strict mode now blocks a launch, check `ficta doctor` for a stale managed-registry path.

### Patch Changes

- [`773bed6`](https://github.com/SerovaAI/ficta/commit/773bed65c5e4bb78a28c3e365af4dd6e3ba59b39) Thanks [@steflsd](https://github.com/steflsd)! - Update runtime dependencies: oRPC 1.16.1, Hono 4.13.14 and undici 8.12.3.

- [#157](https://github.com/SerovaAI/ficta/pull/157) [`7aeda53`](https://github.com/SerovaAI/ficta/commit/7aeda53be6b1be8e1c61975c7d857191a82d62cd) Thanks [@steflsd](https://github.com/steflsd)! - Fix a leak: a registered value next to a JSON escape in serialized text (`<value>\nNext`, `\"<value>\"`, `\t<value>`) was sent unreplaced, because the escape's backslash made the word look like a Windows path and path preservation kept it. Claude Code's auto-mode classifier sends the transcript this way, so a registered client name or matter code could leave in that side request even though the main conversation protected it. Escape sequences no longer count as path separators. Real Windows paths still keep plain names usable.

- [#153](https://github.com/SerovaAI/ficta/pull/153) [`be8305f`](https://github.com/SerovaAI/ficta/commit/be8305f6914aa906ed671ae1ea3ecaba27c827bc) Thanks [@steflsd](https://github.com/steflsd)! - `ficta stats` now dates protection by when each redaction happened, so `--since` and the by-day breakdown no longer pile a long-running session's activity onto the day it started. It also shows how many logged sessions protected something (for example `17 of 55 sessions`), counting sessions that never wrote a stats file.

- [#155](https://github.com/SerovaAI/ficta/pull/155) [`68b961d`](https://github.com/SerovaAI/ficta/commit/68b961d648076d6ed12ea46139dc9b87d0816ac0) Thanks [@steflsd](https://github.com/steflsd)! - Fix a leak: a protected value that looks like a credential (a known token prefix, long hex, or a long random mixed-case string) was sent to the provider unreplaced whenever it sat in a path-like word, such as `<sha>..origin/main`, `host/v1/<key>`, `/tmp/<token>/out`, or `fatal: bad revision '<value>..origin/main'`. The leak gate skipped the same occurrences, so nothing was blocked. Path preservation now applies only to plain names such as regions, profiles, and project directories. The preserve-literals instruction also lists only surrogates the model can see, not ones that appear only in `metadata` or other client fields. The model had once copied such a token into a shell command, and the real value then reached the provider.

- [`773bed6`](https://github.com/SerovaAI/ficta/commit/773bed65c5e4bb78a28c3e365af4dd6e3ba59b39) Thanks [@steflsd](https://github.com/steflsd)! - Update the Presidio analyzer sidecar base image to 2.2.366.

- [#151](https://github.com/SerovaAI/ficta/pull/151) [`2449fe6`](https://github.com/SerovaAI/ficta/commit/2449fe697e349b943a423832990dc0802321081c) Thanks [@steflsd](https://github.com/steflsd)! - Three local-proxy fixes from the October review. The proxy now strips hop-by-hop request headers (`Connection`, `Keep-Alive`, `TE`, `Transfer-Encoding` and the rest of the RFC 9110 set, plus any header named in `Connection`) before the upstream hop; clients that sent one, such as a keep-alive header on a chunked body, got a 502. A refused WebSocket upgrade no longer writes the agent's launch token to the log. And `ficta <agent>` now prints a one-line stderr warning whenever dev trace is on, including when it was set in `config.toml`. Until now only `ficta doctor` mentioned it.
- Updated dependencies [[`713de07`](https://github.com/SerovaAI/ficta/commit/713de0777f133901ac1776ede517e00da7c5113a), [`773bed6`](https://github.com/SerovaAI/ficta/commit/773bed65c5e4bb78a28c3e365af4dd6e3ba59b39), [`7aeda53`](https://github.com/SerovaAI/ficta/commit/7aeda53be6b1be8e1c61975c7d857191a82d62cd), [`68b961d`](https://github.com/SerovaAI/ficta/commit/68b961d648076d6ed12ea46139dc9b87d0816ac0), [`322344c`](https://github.com/SerovaAI/ficta/commit/322344c0b99ff2f0f025eaa0628b14ace65f6713), [`7f8c347`](https://github.com/SerovaAI/ficta/commit/7f8c3473fbddec6a306855c7a42f7fb013ad38c8)]:
  - @serovaai/ficta-engine@0.12.0
  - @serovaai/ficta-contract@0.4.2
  - @serovaai/ficta-protocol@0.12.0

## 0.11.0

### Minor Changes

- [#137](https://github.com/SerovaAI/ficta/pull/137) [`555f987`](https://github.com/SerovaAI/ficta/commit/555f987d25eca938bb4355d000b9027b6d30f9f9) Thanks [@steflsd](https://github.com/steflsd)! - Prune capture logs automatically: agent launches and the standalone proxy (at most hourly) delete capture dirs idle for 14 days, then the oldest until `~/.ficta/logs` is under 1 GiB, and raw-value trace files after 24 hours; dirs still in use are never removed. Configure with `[logging] retain_days`, `max_total_bytes`, `trace_retain_hours` (0 disables). New `ficta logs` / `ficta logs prune [--traces]` command, and `ficta doctor` shows the retention policy. Also fixes `FICTA_DEV_TRACE` so its 16 MiB capture limit applies instead of the 256 KiB default.

- [#145](https://github.com/SerovaAI/ficta/pull/145) [`fbe0620`](https://github.com/SerovaAI/ficta/commit/fbe062064d140b3ee4a1f0e05e8d7cf6ddaecc5a) Thanks [@steflsd](https://github.com/steflsd)! - Add `ficta logs audit [--json]`, which replays dev-trace captures and reports any protected value that reached the provider, any registry secret restored into a tool call, and unreplaced secret-shaped strings to review. Each launch is checked against its own protected values. The report shows hashes and labels, never values, and the command exits 1 on a leak.

### Patch Changes

- [#136](https://github.com/SerovaAI/ficta/pull/136) [`e2d3368`](https://github.com/SerovaAI/ficta/commit/e2d3368b1b0eb307772a31752e29c3c14893b218) Thanks [@steflsd](https://github.com/steflsd)! - Rewrite the package README intro: lead with what Ficta does for coding agents and point Gateway entity-token details to the threat model.
- Updated dependencies [[`80e8882`](https://github.com/SerovaAI/ficta/commit/80e8882fdb104b69529819d125dfc92b9d105b87), [`827bd65`](https://github.com/SerovaAI/ficta/commit/827bd6572473063c79ccca4245e3c1a2bb7a69eb), [`0ddb717`](https://github.com/SerovaAI/ficta/commit/0ddb717f606e8023555f4cd2a687b37714fb7c37)]:
  - @serovaai/ficta-engine@0.11.0
  - @serovaai/ficta-protocol@0.11.0
  - @serovaai/ficta-contract@0.4.1

## 0.10.0

### Minor Changes

- [#135](https://github.com/SerovaAI/ficta/pull/135) [`c1f37a6`](https://github.com/SerovaAI/ficta/commit/c1f37a6508551697617fd983dda167ccdbb7a27e) Thanks [@steflsd](https://github.com/steflsd)! - Add an opt-in `FICTA_DEV_TRACE=1` (`[logging] dev_trace`) debug switch: agent launches capture a full trace of every request (raw and restored bodies, protected-value audit sidecars) into their instance log dir and write a debug `ficta.log` without touching the agent's terminal. `ficta doctor` warns while it is on.

- [#124](https://github.com/SerovaAI/ficta/pull/124) [`f635717`](https://github.com/SerovaAI/ficta/commit/f63571743455136785c2d41c558cb46f840a73a7) Thanks [@steflsd](https://github.com/steflsd)! - Proxy: gate the per-agent proxy with a per-launch caller token. The CLI mints a random token and bakes it into the launched agent's base URL (`/__ficta_l/<token>/…`); the proxy strips and verifies it before routing — and never forwards it upstream — refusing any provider-bound request that does not carry it (a health probe stays exempt). This stops another process sharing the loopback port from using the proxy to restore a known placeholder to its real value. The launched agent carries the token transparently, so no agent configuration changes. `startProxy` takes a new optional `launchToken`; omit it (as the multi-tenant Gateway proxy does) to keep the prior behavior.

- [#128](https://github.com/SerovaAI/ficta/pull/128) [`c443347`](https://github.com/SerovaAI/ficta/commit/c443347c0ab04a1f77bc6736027d0a80c0dce351) Thanks [@steflsd](https://github.com/steflsd)! - Add `restore_prose` / `FICTA_RESTORE_PROSE`, the restore-into-tools policy's analogue for assistant prose. It defaults to `all` (no behavior change — registered secrets round-trip into the model's reply as before, since prose is ficta's core restore surface). High-assurance deployments can opt into withholding: `detected` keeps locally-read detected content but renders registry/env secrets the model only ever saw as placeholders as `[ficta:withheld]`, and `none` withholds every mapped value from prose. This closes the prose + transcript-echo rehydration path for deployments that choose it, without disabling the default round-trip. Tool-call arguments remain governed separately by `restore_into_tools`.

### Patch Changes

- [#132](https://github.com/SerovaAI/ficta/pull/132) [`1e7ab60`](https://github.com/SerovaAI/ficta/commit/1e7ab606cf33338c16e9d1275981c3dcfcd60754) Thanks [@steflsd](https://github.com/steflsd)! - Presidio sidecar: the opt-in GLiNER NER mode now keeps confident spans (`FICTA_PRESIDIO_GLINER_TRUST_SCORE`, default 0.7) that the spaCy-shaped name gates used to drop and sends only identity labels to the model; spans made only of office titles such as "Acting Judge" are no longer treated as people. spaCy remains the default.

- [#126](https://github.com/SerovaAI/ficta/pull/126) [`ea2935c`](https://github.com/SerovaAI/ficta/commit/ea2935c820b8024cd43185b23fbbed65da5ae25e) Thanks [@steflsd](https://github.com/steflsd)! - Harden the per-launch proxy token and scope its guarantee accurately. Codex receives the token through an env-mapped `x-ficta-launch` header instead of its `base_url` command-line override, so the token value no longer appears in `ps`-visible argv (the proxy accepts the token via that header as well as the base-URL path, and sweeps it before forwarding upstream). The threat model now states plainly that the token stops a process that reaches the loopback port without inspecting the launched agent, not a same-user process that can read the agent's env/argv/config. Adds regression tests: token absent from Codex argv, header-based acceptance, and the token never written to the log directory.

- [#124](https://github.com/SerovaAI/ficta/pull/124) [`f635717`](https://github.com/SerovaAI/ficta/commit/f63571743455136785c2d41c558cb46f840a73a7) Thanks [@steflsd](https://github.com/steflsd)! - Proxy: never rehydrate surrogates in a non-2xx response body. A provider error reflects request fields back (e.g. `model: FICTA_… not found`), so restoring error bodies let any caller who knew a placeholder recover its real value by sending a deliberately-malformed request — no provider auth needed. Error bodies now pass through with the placeholder intact; successful (2xx) round-trips, including on non-standard routes, are unchanged.

- [`16f747e`](https://github.com/SerovaAI/ficta/commit/16f747ea90a4fb6b0394e339b95c62e7a2262aee) Thanks [@steflsd](https://github.com/steflsd)! - Proxy: never edit a caller's string Anthropic `system` prompt when adding the literal-preservation instruction. The prompt now stays verbatim as its own first block, with the instruction in a second block. Previously the instruction was appended to the string, which broke subscription (OAuth) requests that must carry the exact Agent SDK prompt (such as the Claude Code security-review hook): api.anthropic.com answered every retry with a bare `429 rate_limit_error "Error"`.

- [#127](https://github.com/SerovaAI/ficta/pull/127) [`a70e340`](https://github.com/SerovaAI/ficta/commit/a70e34099932cdd2c369f8f4af323f85c4833ff4) Thanks [@steflsd](https://github.com/steflsd)! - Residual-surrogate guard, Phase 2: once the proxy is protecting, a surrogate-shaped token that survives restore in client-visible text (a mutated/invented token, or an unmappable reference from another scope) is replaced with the neutral marker `[ficta:unrestored]` instead of reaching the agent as a raw `FICTA_…` string it might echo into a file. Mapped tokens — including deliberately withheld tool-call placeholders — are untouched, so only genuine debris is rewritten, and the no-cross-request-leak guarantee is unchanged. The marker for the client-requested `x-ficta-unknown-token: replace` preview is unified to the same string.

- [#133](https://github.com/SerovaAI/ficta/pull/133) [`673f0dc`](https://github.com/SerovaAI/ficta/commit/673f0dce3035e57d27fe81aa089e4ce3ca49f089) Thanks [@steflsd](https://github.com/steflsd)! - Mark stale or spent protection-ticket 409 responses with `x-should-retry: false` so OpenAI and Anthropic SDK clients don't replay a single-use ticket.

- [#130](https://github.com/SerovaAI/ficta/pull/130) [`75680de`](https://github.com/SerovaAI/ficta/commit/75680de7b88efbf22abee6c172ea3f1a90655c86) Thanks [@steflsd](https://github.com/steflsd)! - Surface the `restore_prose` policy in the operator-facing read surfaces: `ficta doctor` now reports it (and flags the default `all`, which leaves registry secrets rehydrated into assistant text, mirroring the existing `restore_into_tools=all` warning), and the `/__ficta/config` posture includes `protection.restoreProse`. Read-only visibility only — it is not added to the Gateway admin editable keys; set it via `restore_prose` / `FICTA_RESTORE_PROSE`.

- [#134](https://github.com/SerovaAI/ficta/pull/134) [`8e698d7`](https://github.com/SerovaAI/ficta/commit/8e698d7ba2a952849fa811f09dc8f2cb77a17e95) Thanks [@steflsd](https://github.com/steflsd)! - Proxy now talks HTTP/1.1 to upstream providers instead of negotiating HTTP/2, avoiding intermittent `502 … NGHTTP2_INTERNAL_ERROR` failures when a provider resets an h2 stream.
- Updated dependencies [[`a96c76a`](https://github.com/SerovaAI/ficta/commit/a96c76ae2c5801928d950ce10c26d8bd527cbd25), [`ea2935c`](https://github.com/SerovaAI/ficta/commit/ea2935c820b8024cd43185b23fbbed65da5ae25e), [`48f308b`](https://github.com/SerovaAI/ficta/commit/48f308b50a264e73c77eb2a2b98088225a160fe6), [`f635717`](https://github.com/SerovaAI/ficta/commit/f63571743455136785c2d41c558cb46f840a73a7), [`16f747e`](https://github.com/SerovaAI/ficta/commit/16f747ea90a4fb6b0394e339b95c62e7a2262aee), [`f635717`](https://github.com/SerovaAI/ficta/commit/f63571743455136785c2d41c558cb46f840a73a7), [`a70e340`](https://github.com/SerovaAI/ficta/commit/a70e34099932cdd2c369f8f4af323f85c4833ff4), [`c443347`](https://github.com/SerovaAI/ficta/commit/c443347c0ab04a1f77bc6736027d0a80c0dce351), [`76e1e78`](https://github.com/SerovaAI/ficta/commit/76e1e78efdbf0b5b8344b2820ddc766a0a7ab45f), [`75680de`](https://github.com/SerovaAI/ficta/commit/75680de7b88efbf22abee6c172ea3f1a90655c86)]:
  - @serovaai/ficta-engine@0.10.0
  - @serovaai/ficta-protocol@0.10.0
  - @serovaai/ficta-contract@0.4.0

## 0.9.0

### Minor Changes

- [`5cd450f`](https://github.com/SerovaAI/ficta/commit/5cd450f06b3e6e6c57c83df919d0e8d7b559c428) Thanks [@steflsd](https://github.com/steflsd)! - Bring engine policies and roster validation into the proxy, replace unknown Gateway response references before delivery, and persist restoration counts with active-registry fingerprints.

### Patch Changes

- [`2275437`](https://github.com/SerovaAI/ficta/commit/2275437e1e3ea4099316a9fd96fd37e726820866) Thanks [@steflsd](https://github.com/steflsd)! - Make permanent removal of detected categories an opt-in setting editable from the control plane (`destroyCategories`, mapped to `dispositions.destroy.categories`; `"*"` stays TOML/env-only and locks the field), and turn it off in the Gateway reference deployment so detected values are restored by default.

- [`6da7585`](https://github.com/SerovaAI/ficta/commit/6da75855c13630e939f71b5066cb8ff5f7ce54cf) Thanks [@steflsd](https://github.com/steflsd)! - Explicitly select embedded mode for Codex configuration overrides when supported to avoid the shared background server fallback warning.
- Updated dependencies [[`5cd450f`](https://github.com/SerovaAI/ficta/commit/5cd450f06b3e6e6c57c83df919d0e8d7b559c428), [`8b898e3`](https://github.com/SerovaAI/ficta/commit/8b898e35894bfa1b36a8d8b85d5a3a74cb356b2a), [`2275437`](https://github.com/SerovaAI/ficta/commit/2275437e1e3ea4099316a9fd96fd37e726820866), [`a6ec67b`](https://github.com/SerovaAI/ficta/commit/a6ec67b9cd9b96c10a100a1622463db2f561caa5)]:
  - @serovaai/ficta-engine@0.9.0
  - @serovaai/ficta-protocol@0.9.0
  - @serovaai/ficta-contract@0.3.0

## 0.8.0

### Patch Changes

- Updated dependencies [[`41ebc32`](https://github.com/SerovaAI/ficta/commit/41ebc32c71c24d761e4aadd67a5ca1b782a8fd56), [`60ab447`](https://github.com/SerovaAI/ficta/commit/60ab44797ff3fd0ba8862de24c3b26731d25ceb0)]:
  - @serovaai/ficta-engine@0.8.0
  - @serovaai/ficta-protocol@0.8.0
  - @serovaai/ficta-contract@0.2.4

## 0.7.0

### Patch Changes

- Updated dependencies [[`a20737b`](https://github.com/SerovaAI/ficta/commit/a20737baadae5ee05dc1e7ac3af47c252fc8cf0e)]:
  - @serovaai/ficta-engine@0.7.0
  - @serovaai/ficta-protocol@0.7.0
  - @serovaai/ficta-contract@0.2.3

## 0.6.0

### Minor Changes

- [#114](https://github.com/SerovaAI/ficta/pull/114) [`1893eae`](https://github.com/SerovaAI/ficta/commit/1893eae1dad32c24954048dcc43624913a6ee893) Thanks [@steflsd](https://github.com/steflsd)! - A valid, Luhn-passing South African ID number is now classified as an ID rather than a credit card, deterministically. The reference Presidio sidecar drops `CREDIT_CARD` when `ZA_ID_NUMBER` validated the same span; the PII plugin no longer lets backend result order pick a value's category and prefers a configured backend over the regex floor; and the engine adds `detection.entityPriority` (categories, highest first) for values reported under several categories. Destroying the ID category alone now destroys such an ID; it no longer needs `credit-card` destroyed too.

### Patch Changes

- [#115](https://github.com/SerovaAI/ficta/pull/115) [`e847b50`](https://github.com/SerovaAI/ficta/commit/e847b509175becd79111cf55a1fd0b4b68453129) Thanks [@steflsd](https://github.com/steflsd)! - Make upstream connections resilient on slow or VPN networks: the proxy now uses a dedicated HTTP client that gives each address family 2.5s to connect (instead of Node's 250–500ms happy-eyeballs cutoff, which abandoned slow IPv4 connects in favour of unreachable IPv6 routes and returned `502 … AggregateError [ETIMEDOUT]`), and retries once when a request fails before it is sent.
- Updated dependencies [[`234e8aa`](https://github.com/SerovaAI/ficta/commit/234e8aa21381f41ffaa9864566f9d04ca1f1d0cb), [`8a1f906`](https://github.com/SerovaAI/ficta/commit/8a1f906d5a146df810e7069d1813ce8f0151461a), [`92e7036`](https://github.com/SerovaAI/ficta/commit/92e7036956c34c74ff34e5cbaed3f9efdc469968), [`1893eae`](https://github.com/SerovaAI/ficta/commit/1893eae1dad32c24954048dcc43624913a6ee893)]:
  - @serovaai/ficta-engine@0.6.0
  - @serovaai/ficta-protocol@0.6.0
  - @serovaai/ficta-contract@0.2.2

## 0.5.0

### Minor Changes

- [#108](https://github.com/SerovaAI/ficta/pull/108) [`ac2aeb3`](https://github.com/SerovaAI/ficta/commit/ac2aeb37b379070826e814cca59568011bc0a1ef) Thanks [@steflsd](https://github.com/steflsd)! - New package `@serovaai/ficta-engine` (experimental, 0.x): the redaction engine as a standalone library with no runtime dependencies, so other services can redact and restore in-process. It ships the built-in detectors as its default plugin set, adds `redactContentDetailed` for redacting plain strings as message content (every detector runs, including Presidio/OpenMed), and requires an explicit `config.surrogate.key` unless the caller passes `allowEphemeralKey: true`. `@serovaai/ficta` now builds on it and releases with it at the same version; the ficta CLI keeps its ephemeral-key fallback, and the `@serovaai/ficta/plugins` API is unchanged.

### Patch Changes

- Updated dependencies [[`ac2aeb3`](https://github.com/SerovaAI/ficta/commit/ac2aeb37b379070826e814cca59568011bc0a1ef)]:
  - @serovaai/ficta-protocol@0.5.0
  - @serovaai/ficta-engine@0.5.0
  - @serovaai/ficta-contract@0.2.1

## 0.4.0

### Minor Changes

- [#97](https://github.com/SerovaAI/ficta/pull/97) [`070b33c`](https://github.com/SerovaAI/ficta/commit/070b33c2f59aec6f131e0b382731666a3902082d) Thanks [@steflsd](https://github.com/steflsd)! - `ficta review` now saves exclusions per project by default, in the user-local `~/.ficta/projects.json` keyed by the project root (the nearest ancestor holding `.git`). Agent launches inside that project apply that list on top of the global one. `ficta review --global` edits the global `registry.exclude_names` as before. `ficta doctor` shows the current project, and the startup banner and doctor list project exclusions separately. The project list is never read from a file inside the repository.

- [`3916323`](https://github.com/SerovaAI/ficta/commit/3916323c51e6652e726cdb7ce905b590e0ac9ca5) Thanks [@steflsd](https://github.com/steflsd)! - Publish discoverable evidence and operator interfaces with validated clients and portable preview tickets.

- [#102](https://github.com/SerovaAI/ficta/pull/102) [`81a5d51`](https://github.com/SerovaAI/ficta/commit/81a5d51e50d8c48ce8fa7bdc2ee748c9abc7ef68) Thanks [@steflsd](https://github.com/steflsd)! - The surrogate key can now come from a private key file: `surrogate.key_file` / `FICTA_SURROGATE_KEY_FILE` (64 hex characters, not readable by group or others). `surrogate.require_stable_key` / `FICTA_REQUIRE_STABLE_SURROGATE_KEY` makes the proxy and agent launches fail at startup instead of falling back to a random per-process key. `ficta doctor` reports whether the surrogate key is stable or ephemeral and where it comes from, without printing it. The key is now resolved when the proxy starts rather than at module import.

- [`c7f736b`](https://github.com/SerovaAI/ficta/commit/c7f736b92ac24f7ebb2a5b0107fe8cfd3a90178e) Thanks [@steflsd](https://github.com/steflsd)! - Enable secret detection by default for proxies and coding agents, and detect long random-looking bare credentials locally.

### Patch Changes

- [`6936247`](https://github.com/SerovaAI/ficta/commit/6936247f99455448eaa5b52737d64c7b72961cef) Thanks [@steflsd](https://github.com/steflsd)! - Fix `codex` failing to start under ficta on Codex 0.156+ (`workspace backend must use an HTTPS origin`): ficta no longer overrides `chatgpt_base_url`, so Codex account/plugin/usage housekeeping goes direct while model turns still route through ficta, and wrapped launches now set `analytics.enabled=false` because Codex analytics events carried registered values.

- [#102](https://github.com/SerovaAI/ficta/pull/102) [`81a5d51`](https://github.com/SerovaAI/ficta/commit/81a5d51e50d8c48ce8fa7bdc2ee748c9abc7ef68) Thanks [@steflsd](https://github.com/steflsd)! - The redaction engine no longer reads environment variables: `ProtectionEngine` takes its settings (surrogate key and style, PII and secret-shape detection, fail-closed detection, restore-into-tools, path redaction, registry exclusions) as a `config` object and warnings through an `onWarn` sink, so several engines in one process can run with different settings. The ficta CLI and proxy build that config from env and `config.toml` once at startup, so their behaviour is unchanged. Plugin authors: detect contexts, `discover()` and `failClosed()` now receive a `runtime` carrying the calling engine's config and warn sink.

- [`c409910`](https://github.com/SerovaAI/ficta/commit/c409910ebf96cffad13e64fcc3cffee0488efea2) Thanks [@steflsd](https://github.com/steflsd)! - Preserve structural detection context across requests, expire idle scopes before reuse, and retain prototype-named JSON fields during redaction.

- [`2c5f9c2`](https://github.com/SerovaAI/ficta/commit/2c5f9c27bf8e9d675e2dc38906af692205703d5a) Thanks [@steflsd](https://github.com/steflsd)! - Pin Presidio and OpenMed to stable release tags and digests, with advisory update checks in pnpm check and a health-gated refresh command for source deployments.

- [`2c5f9c2`](https://github.com/SerovaAI/ficta/commit/2c5f9c27bf8e9d675e2dc38906af692205703d5a) Thanks [@steflsd](https://github.com/steflsd)! - Skip unchanged sidecar builds and reuse unchanged containers during updates; add --force for a full refresh.

- [#103](https://github.com/SerovaAI/ficta/pull/103) [`5f9708d`](https://github.com/SerovaAI/ficta/commit/5f9708d1346760332d26f9f09ae2993604823fa7) Thanks [@steflsd](https://github.com/steflsd)! - Secret-shape detection now catches a password after a label in prose (`Password: hunter2`, `pwd=…`, `…, password: s3cret!, …`), including short values, and recognises the German labels `Passwort` and `Kennwort`. Already-redacted values (Ficta surrogates and `[REDACTED…]` markers) after a password label are left alone.

- [`078445a`](https://github.com/SerovaAI/ficta/commit/078445aeab61c141ba0e3489953695395d0a851b) Thanks [@steflsd](https://github.com/steflsd)! - `ficta review` now marks suggested (auto-unchecked) names as not excluded until you submit, and warns that suggested exclusions were not saved when the prompt is cancelled.

- [#104](https://github.com/SerovaAI/ficta/pull/104) [`da11c8a`](https://github.com/SerovaAI/ficta/commit/da11c8a1ddb287fb7cf7b3ede7954f806be05109) Thanks [@steflsd](https://github.com/steflsd)! - The bundled Presidio registry now detects one-time codes (`ONE_TIME_CODE`, typed surrogate `FICTA_OTP_…`): 4–8 digit codes next to an OTP, 2FA, PIN, passcode or verification label in English, or a Bestätigungscode, Einmalcode, Einmalpasswort, Sicherheitscode, TAN or "Code lautet" label in German. A bare "code" only counts in OTP phrasing, so statute, postal and branch-code numbers stay visible.

- [`2c5f9c2`](https://github.com/SerovaAI/ficta/commit/2c5f9c27bf8e9d675e2dc38906af692205703d5a) Thanks [@steflsd](https://github.com/steflsd)! - Fix Presidio sidecar startup with the tagged upstream runtime by invoking Gunicorn directly without Poetry.

- [#96](https://github.com/SerovaAI/ficta/pull/96) [`4703388`](https://github.com/SerovaAI/ficta/commit/470338821ba8c9719bc988d7c5e7524b833f42b1) Thanks [@steflsd](https://github.com/steflsd)! - Secret-shape detector and engine fixes from a core-engine review:

  - An unquoted `KEY=value` line or credential URL that ended a request-body leaf was missed whenever another leaf followed it: the value patterns ran across the engine's leaf boundary and the straddling candidate was then rejected. The value classes now stop at the boundary.
  - `host:port/@path` URLs (Vite's `/@vite/client`, `/@fs/…`, scoped-package paths) were registered as high-confidence credential URLs; userinfo may no longer contain `/`.
  - The placeholder filter (`example`, `your`, `xxx`, …) no longer suppresses a PEM private key whose base64 body contains such a substring, or a credential URL whose _hostname_ does; for credential URLs it inspects only the password.
  - Google OAuth access tokens (`ya29.…`) are now a recognised shape.
  - The opaque-value entropy bar scales with length below 40 characters, so genuinely random 32-char tokens are no longer rejected about a third of the time.
  - Detection is linear on large identifier or base64url blobs (bounded key/scheme runs, anchored JWT start); a 100 KB run previously took seconds.
  - Under fail-closed detection (`FICTA_FAIL_CLOSED_DETECTION` or a detector's own `fail_closed`), any detector exception now blocks the request, not only a signalled backend outage; under fail-open the skipped detector is logged and reported as `skippedDetectors` on the redaction details.
  - Keyed-scope requests carrying thousands of detected values (a lockfile's worth of hashes) are several times faster: merged value order and expansion patterns are cached, hit-label safety checks are memoised, and the shell-path check no longer rescans the whole leaf per match.
  - Cached metadata safety checks preserve the separate name, source, and plugin fallback labels when those fields contain the same protected text.

- [#101](https://github.com/SerovaAI/ficta/pull/101) [`d28a573`](https://github.com/SerovaAI/ficta/commit/d28a5736eb87c698ac8a470bfbcc2ba14f49382e) Thanks [@steflsd](https://github.com/steflsd)! - Trace-log previews of upstream responses no longer cut a surrogate token in half; a token that straddles the preview limit is dropped whole, so a cut preview can't be mistaken for a model-truncated surrogate.

- [#99](https://github.com/SerovaAI/ficta/pull/99) [`af1d59e`](https://github.com/SerovaAI/ficta/commit/af1d59ea4cdcf93a9ad0a8d84e2df6a2b16a21c8) Thanks [@steflsd](https://github.com/steflsd)! - Presidio sidecar: detect South African phone numbers, bare CIPC registration numbers, and street addresses; keep full names with surname particles (du Plessis, van der Merwe); admit single names next to clear person cues (honorifics, family relations, task owners, attendee lists); and read name fields in pasted JSON records and CSV exports.
- Updated dependencies [[`6936247`](https://github.com/SerovaAI/ficta/commit/6936247f99455448eaa5b52737d64c7b72961cef), [`3916323`](https://github.com/SerovaAI/ficta/commit/3916323c51e6652e726cdb7ce905b590e0ac9ca5)]:
  - @serovaai/ficta-protocol@0.4.0
  - @serovaai/ficta-contract@0.2.0

## 0.3.0

### Minor Changes

- [#93](https://github.com/SerovaAI/ficta/pull/93) [`beea199`](https://github.com/SerovaAI/ficta/commit/beea19913006cd482a3e62557966d535ff4ee2b2) Thanks [@steflsd](https://github.com/steflsd)! - Publish and serve a versioned oRPC/OpenAPI control-plane contract for third-party Ficta frontends.

### Patch Changes

- [`8517a96`](https://github.com/SerovaAI/ficta/commit/8517a96cd9cb71df3aa9b4569f9f82c00593adfc) Thanks [@steflsd](https://github.com/steflsd)! - Report sanitized upstream transport cause details, including network error codes, instead of reducing fetch failures to `TypeError: fetch failed`.

- [`ef4f682`](https://github.com/SerovaAI/ficta/commit/ef4f6828037221f3448c0f4088657922f5285424) Thanks [@steflsd](https://github.com/steflsd)! - Preserve exact surrogate literals by default, with an explicit opt-out.

- [`f4209d9`](https://github.com/SerovaAI/ficta/commit/f4209d9458f221047f8a4c892ecae683418e2edf) Thanks [@steflsd](https://github.com/steflsd)! - Prevent detected surrogates from corrupting files across launched-agent turns and ignore template-only credential URLs.

- [`e6740b1`](https://github.com/SerovaAI/ficta/commit/e6740b101ec4e29d431eefb2fd4c16b09480c3f6) Thanks [@steflsd](https://github.com/steflsd)! - Escape restored values by JSON depth in complete (non-delta) payloads. The OpenAI wires carry tool-call arguments as JSON text nested inside a JSON string, so a value restored there sits two string contexts deep, but the buffered response path and the SSE replay events (`response.completed`, `response.output_item.done`, `choices[].message.tool_calls[]`) escaped it once. A restored value containing a newline, `"`, or `\` produced a body that parsed while the tool call inside it did not — the buffered twin of the streamed-fragment corruption fixed previously. Anthropic payloads were unaffected: `tool_use.input` is a real object, not nested JSON text. Escaping is now chosen per occurrence position, so the same surrogate in both a tool argument and assistant text in one payload is escaped correctly in each.

- [#91](https://github.com/SerovaAI/ficta/pull/91) [`999473f`](https://github.com/SerovaAI/ficta/commit/999473f56acd0f2eb2d031993a2c374ab417535c) Thanks [@steflsd](https://github.com/steflsd)! - Escape restored values spliced into streamed tool-call arguments. A tool-argument fragment is itself JSON text that the client concatenates and parses, but the tool-argument restore path returned the value raw where the response-body path escapes it for its string context. A restored value containing a newline, `"`, or `\` — a PEM key, a quoted password, any multi-line file content the agent was writing back — therefore produced invalid JSON and corrupted the tool call. Both the withholding policies and `all` route through the escaping path now.

- [`b87273c`](https://github.com/SerovaAI/ficta/commit/b87273cb732351bf0e648091f5e10d91f1847f78) Thanks [@steflsd](https://github.com/steflsd)! - Fix Claude Code sessions stalling on `429 Error · Retrying` once a tool result is redacted. The surrogate-preservation instruction is now appended to an Anthropic `system` prompt instead of prepended: api.anthropic.com rejects Claude Code subscription requests whose first system block is not the client's billing header, and prepending also invalidated the cached system prefix on every redacted turn. Launched agents now inherit only the shell's own `FICTA_*` variables, not ficta's merged runtime settings, so a nested `claude` launch honours `pii.agents = false` instead of treating the inherited `FICTA_PII_ENABLED=1` as an explicit override and requiring the Presidio sidecar.

- [#90](https://github.com/SerovaAI/ficta/pull/90) [`7d4b093`](https://github.com/SerovaAI/ficta/commit/7d4b093d565a1854b02b5a90bb15f988771a9038) Thanks [@steflsd](https://github.com/steflsd)! - Stop redacting optional-chained and non-null-asserted property accesses. The code-reference rejections in the secret-shape detector matched only plain dotted identifier chains, and `?.` and `!` fall outside the identifier character class — so expressions like `config.auth?.accessToken` and `process.env.SERVICE_API_KEY!` read as opaque high-entropy values and were replaced with surrogates in source an agent was reading. Measured across 4,098 tracked files, this removes 14 such detections and adds none.

- [`e6740b1`](https://github.com/SerovaAI/ficta/commit/e6740b101ec4e29d431eefb2fd4c16b09480c3f6) Thanks [@steflsd](https://github.com/steflsd)! - Record restore-side counters per response. A run's metadata described what was redacted on the way up and nothing about what came back, so a restore that mangled a tool call left no trace unless raw body capture happened to be granted — which the CLI shim path never does. Each response that restores something now writes a `res-NNNN.restore.meta.json` sidecar next to its existing meta, carrying counts only (no values, no bodies), and so is written regardless of the trace-capture grant. It adds a `restoredIntoTools` count — values the policy spliced into a tool-call argument, the complement of the existing withheld count — because those restore one JSON context deeper than the response body and are the ones an escaping defect can corrupt. The same count is logged as `🔧 restored N value(s) into tool-call arguments` and exposed on the request scope as `restoredIntoToolsCount`.
- Updated dependencies [[`beea199`](https://github.com/SerovaAI/ficta/commit/beea19913006cd482a3e62557966d535ff4ee2b2), [`ef4f682`](https://github.com/SerovaAI/ficta/commit/ef4f6828037221f3448c0f4088657922f5285424), [`b87273c`](https://github.com/SerovaAI/ficta/commit/b87273cb732351bf0e648091f5e10d91f1847f78)]:
  - @serovaai/ficta-contract@0.1.0
  - @serovaai/ficta-protocol@0.3.0

## 0.2.3

### Patch Changes

- [#87](https://github.com/SerovaAI/ficta/pull/87) [`1b300af`](https://github.com/SerovaAI/ficta/commit/1b300af0eec24b97f527d8f6ff3d4a9e007dccfb) Thanks [@steflsd](https://github.com/steflsd)! - Detect secrets behind quoted keys on text surfaces. The `secret-assignment` pattern required the separator to follow the key directly, so a quoted key — the normal form in JSON — never matched: the closing quote sits between key and `:`, and `\s*` cannot cross it. A JSON config read into a tool result is text rather than a request body, so the structural key→value pairing does not apply to it either, leaving values like `{"api_token": "…"}` undetected unless they carried a recognizable vendor shape. Allowing an optional closing quote after the key covers same-line, pretty-printed, and line-wrapped JSON as well as single-quoted YAML keys.

- Updated dependencies []:
  - @serovaai/ficta-protocol@0.2.3

## 0.2.2

### Patch Changes

- [#85](https://github.com/SerovaAI/ficta/pull/85) [`2905b23`](https://github.com/SerovaAI/ficta/commit/2905b239ad3fccee9e2474ce62577abd36ddb827) Thanks [@steflsd](https://github.com/steflsd)! - Stop the secret-shape detector from redacting file paths out of tool output. The `secret-json-value` pattern requires no separator between key and value, so any line ending in a token containing a secret-ish word (`.../rotateToken`, `useAuth.ts`, a comment ending `registered-secret`) caused the entire next whitespace-delimited token to be captured as a secret — silently removing roughly one path per 150 from any `git diff --name-only`, `ls`, `find`, or grep listing a coding agent reads, and keeping it redacted for the rest of the proxy's lifetime. Values that look like multi-segment filesystem paths, including `path:line` locators, are now rejected unless a segment looks like credential material.

- Updated dependencies []:
  - @serovaai/ficta-protocol@0.2.2

## 0.2.1

### Patch Changes

- [#83](https://github.com/SerovaAI/ficta/pull/83) [`08a6dcc`](https://github.com/SerovaAI/ficta/commit/08a6dcc6968a143f4c534ee2a281d42ca8a0a288) Thanks [@steflsd](https://github.com/steflsd)! - Fix secret-shape detection false positives that could misread an adjacent JSON object key as a secret value and corrupt the forwarded request body: JSON key→value secrets are now detected structurally from body leaves (new optional `detectBodyLeaves` plugin hook), and the pattern-detection view separates leaves with a boundary no match can cross.

- Updated dependencies []:
  - @serovaai/ficta-protocol@0.2.1

## 0.2.0

### Minor Changes

- [#60](https://github.com/SerovaAI/ficta/pull/60) [`083e548`](https://github.com/SerovaAI/ficta/commit/083e5488d8a518b1e9e70ed1dd5b7f25221c15d5) Thanks [@steflsd](https://github.com/steflsd)! - Enable context-bound entity-family surrogates for structured entities in trusted keyed request bodies and document their metadata boundary.

- [`2dbfc1a`](https://github.com/SerovaAI/ficta/commit/2dbfc1ac2b91f36d324a9c8c307c3a3e5223e9bd) Thanks [@steflsd](https://github.com/steflsd)! - Add live managed-registry reloads and Markdown-aware PII case coverage.

- [#40](https://github.com/SerovaAI/ficta/pull/40) [`726f504`](https://github.com/SerovaAI/ficta/commit/726f50408683fd05fc178aab6b89b2f189b00111) Thanks [@steflsd](https://github.com/steflsd)! - Enforce strict managed-registry contracts and separate engine, proxy, protocol, and Gateway responsibilities.

- [#58](https://github.com/SerovaAI/ficta/pull/58) [`b6c2cdf`](https://github.com/SerovaAI/ficta/commit/b6c2cdf913237bc3a36f28492feff37e1a06e6c2) Thanks [@steflsd](https://github.com/steflsd)! - Link unique high-confidence organization aliases to registered entity anchors and report values-free ambiguity counts in protection stats and egress proofs.

- [`7c8272c`](https://github.com/SerovaAI/ficta/commit/7c8272cd293c11ab31b4ab1e9633c2cbe44862c6) Thanks [@steflsd](https://github.com/steflsd)! - Standardize validation commands on `check`, replacing the `verify` and `verify:*` scripts.

- [#50](https://github.com/SerovaAI/ficta/pull/50) [`60cc3a5`](https://github.com/SerovaAI/ficta/commit/60cc3a56f44122a444f914617c106ad0831484e7) Thanks [@steflsd](https://github.com/steflsd)! - Move legal identity recognition into the Presidio sidecar, preserve structured regex protection, and add values-free trace diagnostics.

- [#59](https://github.com/SerovaAI/ficta/pull/59) [`9031dad`](https://github.com/SerovaAI/ficta/commit/9031dad8aebeff406eda86aeca5074d8b8f0a730) Thanks [@steflsd](https://github.com/steflsd)! - Add gated context-bound entity-family surrogate rendering and exact restoration across buffered, streaming, and tool-call transports.

- [#56](https://github.com/SerovaAI/ficta/pull/56) [`e465e5a`](https://github.com/SerovaAI/ficta/commit/e465e5adb883f2ff93a17e0acf3cc7c87ec5f085) Thanks [@steflsd](https://github.com/steflsd)! - Introduce the entity-aware managed registry v1 contract with explicit form boundaries, strict whole-registry validation, and restart-safe live reloads.

- [#66](https://github.com/SerovaAI/ficta/pull/66) [`efe1203`](https://github.com/SerovaAI/ficta/commit/efe120308145ae9e1213fa235bdb407cdd495865) Thanks [@steflsd](https://github.com/steflsd)! - Observe residual surrogate tokens that survive restore. A surrogate-shaped token with no dictionary mapping — mutated, truncated, or invented by the model (e.g. a wildcard entity-family reference like `FICTA_ORG_<entityTag>_*`) — is now counted per response and surfaced as a values-free total in the proxy log (`⚠️ N unrestored surrogate token(s)`), `protection-stats.json`, and the stats summary. Detection covers opaque, typed, and entity-family token shapes plus entity-family prefix fragments, across buffered, streamed, and SSE restore paths. Observe-only: response bytes are unchanged, and restore remains exact-match — unknown tokens are never fuzzily recovered.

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

- [`b19cf46`](https://github.com/SerovaAI/ficta/commit/b19cf46a1711b3cda5bc873add03e45079352f6b) Thanks [@steflsd](https://github.com/steflsd)! - Align source-checkout Presidio startup, logging-root configuration, and documented runtime defaults.

- [#41](https://github.com/SerovaAI/ficta/pull/41) [`1bd5178`](https://github.com/SerovaAI/ficta/commit/1bd517801a7aefcbf265e8f95cd090e50f4fc8fb) Thanks [@steflsd](https://github.com/steflsd)! - Allow attachment-only Gateway drafts to enter protection review or send with the existing generic review instruction.

- [`2f3bf7f`](https://github.com/SerovaAI/ficta/commit/2f3bf7f7c5744c7f4186570439ed0c9f3601823c) Thanks [@steflsd](https://github.com/steflsd)! - Carry transient UTF-16 source spans through the PII detector contract for offset-based redaction.

- [`737e967`](https://github.com/SerovaAI/ficta/commit/737e9678f42b1febb1b20cfb4f9be91a162bbaae) Thanks [@steflsd](https://github.com/steflsd)! - Consolidate CI, secret scanning, and release automation into one gated workflow run.

- [`0b26f15`](https://github.com/SerovaAI/ficta/commit/0b26f15cef26fbb3a02501da85e4f4afb111f79e) Thanks [@steflsd](https://github.com/steflsd)! - Detect organization names via Presidio NER. Ship an NLP-engine config (`presidio/nlp_engine.za.yaml`, mounted as `NLP_CONF_FILE`) that un-suppresses `ORGANIZATION` — upstream ignores it as "many false positives" — so unregistered client/counterparty/company names get a best-effort catch from spaCy `en_core_web_lg`. This is probabilistic and over-redacts (headings, common nouns); exact confidentiality still comes from the registered-value registry.

- [`af9dea2`](https://github.com/SerovaAI/ficta/commit/af9dea2cd48bef947e15e97d7160520805a9f175) Thanks [@steflsd](https://github.com/steflsd)! - Document routing `ficta claude` through a local Anthropic-compatible proxy via `FICTA_ANTHROPIC_UPSTREAM`, so an alt model (e.g. GPT‑5.6 "sol" behind CLIProxyAPI on a ChatGPT subscription) can run with redaction intact. Loopback upstreams need no `FICTA_ALLOW_CUSTOM_UPSTREAM`.

- [#48](https://github.com/SerovaAI/ficta/pull/48) [`6dd6b82`](https://github.com/SerovaAI/ficta/commit/6dd6b82d2ebe6c446a905452c85d5f8456986b20) Thanks [@steflsd](https://github.com/steflsd)! - Explain restored-value underlines with accessible origin-specific tooltips.

- [`e2eb4a4`](https://github.com/SerovaAI/ficta/commit/e2eb4a4d62d11985fc402274aba9f5a4ecbd5330) Thanks [@steflsd](https://github.com/steflsd)! - Redact embedded case variants of registered and detected entities and add explicit boundary policy for future aliases.

- [`bd8448e`](https://github.com/SerovaAI/ficta/commit/bd8448e420a4da958fccae960e3f74a86e64a3b9) Thanks [@steflsd](https://github.com/steflsd)! - Improve Presidio organization coverage for accounting tables and same-document business variants while filtering structural NER false positives.

- [`f3cbc49`](https://github.com/SerovaAI/ficta/commit/f3cbc4949d9bc28f622a187e5c251d2b1a1f8cdd) Thanks [@steflsd](https://github.com/steflsd)! - Live protected registry: values published from the gateway admin UI take effect in the running proxy without a restart. New `POST /__ficta/registry/reload` (loopback-gated, request body ignored, counts-only response including `skippedTooShort` for values below `FICTA_REGISTRY_MIN_LEN`), `ProtectionEngine.reloadRegistryValues()` registering new managed-file values into the live vault, and a stat-based cache key for the managed-registry plugin (a rewritten file is actually re-read — also fixes stale registry counts in per-request log metadata and `ficta doctor`). Additions are live; deletions still apply on restart (removing a value mid-process would break restore of surrogates already in transcripts). Protocol gains `FICTA_REGISTRY_RELOAD_PATH`, `RegistryReloadOk/Error`, and `isRegistryReloadOk`.

- [`ee44595`](https://github.com/SerovaAI/ficta/commit/ee44595a6ebfb79f96b058022ac99ec70cbc9806) Thanks [@steflsd](https://github.com/steflsd)! - Map compact Markdown detection offsets back to raw request ranges so internally formatted entities are fully redacted.

- [`f3cbc49`](https://github.com/SerovaAI/ficta/commit/f3cbc4949d9bc28f622a187e5c251d2b1a1f8cdd) Thanks [@steflsd](https://github.com/steflsd)! - Close two systemic PII-miss classes observed on markitdown-converted documents:

  - **Markdown-aware NER input**: NLP backends (Presidio/OpenMed) now detect over compact Markdown-normalized text with exact raw-offset mapping (`**bold**`, `\_` escapes, `###` headings, list markers, `~~strike~~`), fixing contaminated spans, internal-formatting gaps, and recall lost to formatting; regex recognizers keep the raw text.
  - **Case-variant coverage**: an entity detected in one casing is redacted in every casing actually present in the request (title-case prose vs ALL-CAPS headings/signature blocks), for detected PII and word/name-like registry values alike (digit-bearing secrets are never case-folded). Registry-derived variants carry `permanent` provenance, so the `detected` restore-into-tools policy withholds a secret's case twin from tool-call arguments exactly like the canonical form.

- [#70](https://github.com/SerovaAI/ficta/pull/70) [`64335d9`](https://github.com/SerovaAI/ficta/commit/64335d9e8305f7a2c2f7a1f0fd7fc537f9a15754) Thanks [@steflsd](https://github.com/steflsd)! - Neutralize caller-provenance labels: explicit pre-send selections are now recorded with
  `source: "user-selected"` and `plugin: "protection-preview"` (previously `gateway-user` /
  `gateway-preview`). The strings appear in protection-preview findings, traces, and stats labels;
  no behavior depends on them.

- [#34](https://github.com/SerovaAI/ficta/pull/34) [`50a49f7`](https://github.com/SerovaAI/ficta/commit/50a49f7be1e9d5457ff22b5f91d83ff9187d3c74) Thanks [@steflsd](https://github.com/steflsd)! - Add a gateway trace-capture header so raw proxy trace/audit capture can be scoped per chat thread.

- [`2d55f15`](https://github.com/SerovaAI/ficta/commit/2d55f15723805a49acbb82c6bce94ad6670cd22f) Thanks [@steflsd](https://github.com/steflsd)! - Add a loopback-only pre-send protection preview with resolver-authored spans and content-bound, single-use tickets for user-selected chat protections.

- [`0b26f15`](https://github.com/SerovaAI/ficta/commit/0b26f15cef26fbb3a02501da85e4f4afb111f79e) Thanks [@steflsd](https://github.com/steflsd)! - Add an opt-in `FICTA_PRESERVE_LITERALS` mode that injects a system/developer instruction carrying the exact surrogate tokens present in each outbound request, telling the model to reproduce them verbatim. This improves restore reliability: models otherwise truncate or editorialise long opaque tokens (`FICTA_62a02923…`), which leaves them unrestorable. The instruction only ever adds surrogate tokens the proxy already minted (never raw values) and runs after the fail-closed leak gate.

- [`f195c54`](https://github.com/SerovaAI/ficta/commit/f195c54bb903e069315f071a7c0d4244028065ba) Thanks [@steflsd](https://github.com/steflsd)! - Record fail-closed detector outages across body, query, and header surfaces as explicit values-free blocked-request proof events.

- [`aacf45d`](https://github.com/SerovaAI/ficta/commit/aacf45da59635a71f1bc93eb2eaa798851cfeb21) Thanks [@steflsd](https://github.com/steflsd)! - Keep published documentation focused on shipped behavior and public threat-model boundaries, with private strategy and future-roadmap material maintained separately.

- [#39](https://github.com/SerovaAI/ficta/pull/39) [`b60f2bf`](https://github.com/SerovaAI/ficta/commit/b60f2bf2a8c829499bb38491ec73159d96398fc3) Thanks [@steflsd](https://github.com/steflsd)! - Move request captures into lazy `runs/run-*` directories and write current protection stats to `protection-stats.json`.

- [`89da819`](https://github.com/SerovaAI/ficta/commit/89da8193c2d0ff8cec4577f171d9ec46a54b1b05) Thanks [@steflsd](https://github.com/steflsd)! - Enforce required-registry readiness on standalone provider traffic and expose the blocking state to Gateway.

- [#74](https://github.com/SerovaAI/ficta/pull/74) [`f640551`](https://github.com/SerovaAI/ficta/commit/f6405517fc14f7e586e78151b600a587bcd72217) Thanks [@steflsd](https://github.com/steflsd)! - Skip Doppler registry API and secret-loading commands when the launch directory has no resolvable Doppler scope.

- [`f3cbc49`](https://github.com/SerovaAI/ficta/commit/f3cbc4949d9bc28f622a187e5c251d2b1a1f8cdd) Thanks [@steflsd](https://github.com/steflsd)! - Audit attribution now prefers the registry's identity when a value is both a registered secret and a probabilistic detection: the trace/stats report `env-file / secret / exact` (e.g. `CLIENT_CFO`) instead of the detector's guess (`person / pii / high`). Reporting only — span selection, surrogates, restore, and restore-into-tools provenance are unchanged.

- [`7202694`](https://github.com/SerovaAI/ficta/commit/720269476b3631cba3d2fc5122cb366568ca0e6b) Thanks [@steflsd](https://github.com/steflsd)! - Resolve overlapping body entities by source spans so registered values win exact boundaries without partial leaks.

- [`f3cbc49`](https://github.com/SerovaAI/ficta/commit/f3cbc4949d9bc28f622a187e5c251d2b1a1f8cdd) Thanks [@steflsd](https://github.com/steflsd)! - Scope trace-mode restore-highlight markers to assistant output. The highlight triple (the gateway's show/hide toggle format) now rides only on streamed text fragments and their sibling fields; metadata/replay events that echo the request back (`response.created` / `response.in_progress` `instructions`) restore plainly — surrogates still never reach the client, but the echoed preamble is no longer littered with marker sentinels.

- [`7625390`](https://github.com/SerovaAI/ficta/commit/762539003aef48436c50dbdb701caad8f1872e66) Thanks [@steflsd](https://github.com/steflsd)! - Restore repeated document-linked short organization aliases in Presidio identity detection.

- [#47](https://github.com/SerovaAI/ficta/pull/47) [`2f799b0`](https://github.com/SerovaAI/ficta/commit/2f799b08760c6a02532f09a26e4c997908b0f14e) Thanks [@steflsd](https://github.com/steflsd)! - Highlight locally restored response values without requiring sensitive trace capture.

- [`e79624e`](https://github.com/SerovaAI/ficta/commit/e79624e1195c3689dba07eb935b4ea04caca6abd) Thanks [@steflsd](https://github.com/steflsd)! - Separate capture logs by proxy role so concurrent instances no longer share one directory. The
  standalone/web server now writes under `~/.ficta/logs/gateway/`, and each `ficta <agent>` shim under
  `~/.ficta/logs/agents/<agent>/<instance>/` (one subtree per process, so two `ficta claude` sessions
  never interleave `runs/` or race `protection-stats.json`). Set `FICTA_LOG_ROOT` to relocate the root;
  `FICTA_LOG_DIR` still fully overrides the exact path. Existing `config.toml` files whose
  `[logging].log_dir` equals the default root are treated as neutral so the split applies.

- [`1ae6497`](https://github.com/SerovaAI/ficta/commit/1ae6497646e95d6bc7dfc9839cfa71a9474ff47e) Thanks [@steflsd](https://github.com/steflsd)! - Preserve contained PII candidates for occurrence resolution and add legal-document ID, Mauritius phone, and ordinal-date Presidio coverage.

- [`8c09e18`](https://github.com/SerovaAI/ficta/commit/8c09e18ada996917759f630f4a8a85b87d3cbb69) Thanks [@steflsd](https://github.com/steflsd)! - Add values-free, per-thread provider-egress evidence for Gateway chats.

- [`89da819`](https://github.com/SerovaAI/ficta/commit/89da8193c2d0ff8cec4577f171d9ec46a54b1b05) Thanks [@steflsd](https://github.com/steflsd)! - Simplify the documented POC configuration and have setup emit only the canonical multi-backend PII setting.

- [`2dbfc1a`](https://github.com/SerovaAI/ficta/commit/2dbfc1ac2b91f36d324a9c8c307c3a3e5223e9bd) Thanks [@steflsd](https://github.com/steflsd)! - Harden live Protected Registry publication: Gateway now writes private registry files atomically, serializes publish transactions, and verifies a per-generation revision echoed by the proxy together with managed-source health counts. Hosted Gateway deployments are explicitly bound to one WorkOS organization via `FICTA_GATEWAY_ORG_ID`, matching the proxy's process-global permanent registry.

- Updated dependencies [[`083e548`](https://github.com/SerovaAI/ficta/commit/083e5488d8a518b1e9e70ed1dd5b7f25221c15d5), [`1bd5178`](https://github.com/SerovaAI/ficta/commit/1bd517801a7aefcbf265e8f95cd090e50f4fc8fb), [`2dbfc1a`](https://github.com/SerovaAI/ficta/commit/2dbfc1ac2b91f36d324a9c8c307c3a3e5223e9bd), [`726f504`](https://github.com/SerovaAI/ficta/commit/726f50408683fd05fc178aab6b89b2f189b00111), [`737e967`](https://github.com/SerovaAI/ficta/commit/737e9678f42b1febb1b20cfb4f9be91a162bbaae), [`af9dea2`](https://github.com/SerovaAI/ficta/commit/af9dea2cd48bef947e15e97d7160520805a9f175), [`b6c2cdf`](https://github.com/SerovaAI/ficta/commit/b6c2cdf913237bc3a36f28492feff37e1a06e6c2), [`f3cbc49`](https://github.com/SerovaAI/ficta/commit/f3cbc4949d9bc28f622a187e5c251d2b1a1f8cdd), [`50a49f7`](https://github.com/SerovaAI/ficta/commit/50a49f7be1e9d5457ff22b5f91d83ff9187d3c74), [`2d55f15`](https://github.com/SerovaAI/ficta/commit/2d55f15723805a49acbb82c6bce94ad6670cd22f), [`f195c54`](https://github.com/SerovaAI/ficta/commit/f195c54bb903e069315f071a7c0d4244028065ba), [`aacf45d`](https://github.com/SerovaAI/ficta/commit/aacf45da59635a71f1bc93eb2eaa798851cfeb21), [`7c8272c`](https://github.com/SerovaAI/ficta/commit/7c8272cd293c11ab31b4ab1e9633c2cbe44862c6), [`89da819`](https://github.com/SerovaAI/ficta/commit/89da8193c2d0ff8cec4577f171d9ec46a54b1b05), [`9031dad`](https://github.com/SerovaAI/ficta/commit/9031dad8aebeff406eda86aeca5074d8b8f0a730), [`e465e5a`](https://github.com/SerovaAI/ficta/commit/e465e5adb883f2ff93a17e0acf3cc7c87ec5f085), [`efe1203`](https://github.com/SerovaAI/ficta/commit/efe120308145ae9e1213fa235bdb407cdd495865), [`2f799b0`](https://github.com/SerovaAI/ficta/commit/2f799b08760c6a02532f09a26e4c997908b0f14e), [`b96f1b0`](https://github.com/SerovaAI/ficta/commit/b96f1b06cf11453da0e11cece692077d50c80ca8), [`8c09e18`](https://github.com/SerovaAI/ficta/commit/8c09e18ada996917759f630f4a8a85b87d3cbb69), [`35b2e33`](https://github.com/SerovaAI/ficta/commit/35b2e33f0d7f1cf6fdc1fd6a41a3382df9f8d1df), [`89da819`](https://github.com/SerovaAI/ficta/commit/89da8193c2d0ff8cec4577f171d9ec46a54b1b05), [`2dbfc1a`](https://github.com/SerovaAI/ficta/commit/2dbfc1ac2b91f36d324a9c8c307c3a3e5223e9bd)]:
  - @serovaai/ficta-protocol@0.2.0

## 0.1.3

### Patch Changes

- [`0edb7be`](https://github.com/SerovaAI/ficta/commit/0edb7be46f58a7dbc674687877a24d1c5ba00185) Thanks [@steflsd](https://github.com/steflsd)! - Limit the shipped Presidio recognizer registry to English-language recognizers so the sidecar no longer declares unsupported language variants at startup.

- [#18](https://github.com/SerovaAI/ficta/pull/18) [`6e5ff5e`](https://github.com/SerovaAI/ficta/commit/6e5ff5e33e56ee7c4a8010d6d1e218caf90b2c6a) Thanks [@steflsd](https://github.com/steflsd)! - Add restore-highlight surrogate metadata for Gateway privacy display toggles and keep streamed marker output from being restored twice.

- Updated dependencies [[`6e5ff5e`](https://github.com/SerovaAI/ficta/commit/6e5ff5e33e56ee7c4a8010d6d1e218caf90b2c6a), [`bac69df`](https://github.com/SerovaAI/ficta/commit/bac69df7879228a70a2573b1f436be39f5adc7b8)]:
  - @serovaai/ficta-protocol@0.1.3

## 0.1.2

### Patch Changes

- [`ee785fe`](https://github.com/SerovaAI/ficta/commit/ee785feb121c0e88f233792143cdf017f6be58dd) Thanks [@steflsd](https://github.com/steflsd)! - Remove the unused `redactableBodyText` export — use `redactableBodyLeaves` (the same JSON string leaves, returned unjoined). Internal dead-code cleanup; redaction behavior is unchanged.

- Updated dependencies []:
  - @serovaai/ficta-protocol@0.1.2

## 0.1.1 - 2026-07-08

### Added

- Added native multi-backend PII detection with an `openmed` backend for medical workflows. Ficta
  can now run `presidio` and `openmed` backends together via `FICTA_PII_BACKENDS` / `[pii] backends`,
  keeping Microsoft Presidio and the upstream OpenMed REST service (run unmodified, called via its
  native `/pii/extract` API, configured under `[pii.openmed]`) in separate containers while Ficta
  coordinates failures, probes `/health` in `ficta doctor` and the status endpoint, and merges
  detected values with medical-specificity preference. In the source checkout, both sidecars can be
  started via the repo-root `docker-compose.sidecars.yml` (`pnpm sidecars`), and root `pnpm dev`
  auto-manages the sidecars for the backends selected via `FICTA_PII_BACKENDS`.

### Changed

- Updated the Gateway proxy-configuration control plane to edit the multi-backend PII setting (`FICTA_PII_BACKENDS`) and expose OpenMed/medical detection alongside Regex and Presidio.
- Added an admin-only Ficta Gateway editor for proxy safety settings. Gateway now reads editable proxy metadata, writes a narrow loopback-only `PATCH /__ficta/config` to persist changes into `config.toml`, leaves explicit `FICTA_*` environment overrides locked, and warns that saved settings require a proxy restart before they affect the running posture. The proxy/Gateway control-plane wire contracts now live in the new dependency-free `@serovaai/ficta-protocol` package.
- Route Ficta Gateway dev startup through the same Doppler-aware env wrapper as the root dev command, falling back to local `.env` files when the Doppler CLI is unavailable.
- Documented how to repair agent shims when the installed `ficta` CLI path moves, including published package reinstalls, durable local source-checkout installs, stale generated launcher guidance, and local installs whose global `ficta` wrapper is already broken.

### Fixed

- Moved Ficta Gateway's TanStack Query setup into the router-level SSR integration and added an in-menu retry action for workspace-switcher load failures.
- Show the active WorkOS workspace name in the Ficta Gateway account menu and surface workspace-load failures instead of silently hiding the switcher.
- Prewarm Ficta Gateway TanStack Start server functions in dev so cold server-function requests no longer fail with `Invalid server function ID`.
- Aligned the published package-local pnpm pin with the workspace release toolchain so package publish scripts run under pnpm 11.10.0.

## 0.1.0 - 2026-07-04

### Added

- Added opt-in **typed surrogates**. `FICTA_SURROGATE_STYLE=typed` mints `FICTA_<TYPE>_<hex>` (e.g. `FICTA_PERSON_…`, `FICTA_SSN_…`) instead of the opaque `FICTA_<hex>`, preserving the model's grammatical/semantic cue for a redacted span while keeping the same keyed-HMAC tail (determinism and reversibility unchanged). The `<TYPE>` is drawn from a fixed category taxonomy (adapted from Presidio's anonymizer entity mapping) with a coarse `SECRET`/`PII` fallback, so an arbitrary label such as a registered secret's env-var name never leaks into the token. The active style is configurable via `[surrogate] style` ↔ `FICTA_SURROGATE_STYLE` (persisted to `~/.ficta/config.toml`), shown on the startup banner and in `ficta doctor`, and documented in `config.toml.example`. Default remains opaque (`FICTA_<hex>`).
- Added an opt-in request-time secret-shape detector for newly pasted secrets that are not present in the exact-value registry. The built-in `secret-shapes` detector redacts high-signal API key/token shapes, JWTs, private keys, credential URLs, AWS credentials, and secret-ish assignments through the same tokenize-on-egress / restore-on-response path as registered values. Web/standalone proxy protection is controlled by `[secret_shapes] enabled` / `FICTA_SECRET_SHAPES_ENABLED`, coding-agent launches remain off unless `[secret_shapes] agents` / `FICTA_SECRET_SHAPES_AGENTS` is enabled (or `FICTA_SECRET_SHAPES_ENABLED` is explicitly set for one run), and `ficta setup`, `ficta doctor`, the startup banner, `/__ficta/status`, the web UI, docs, and example config now expose the new layer.
- Added a source-checkout Presidio dev sidecar path: `pnpm dev` now starts or reuses a local Docker `presidio-analyzer` when the effective env selects `FICTA_PII_BACKEND=presidio`, mounting `packages/ficta/presidio/default_recognizers.za.yaml`. The shipped registry config keeps Presidio's default recognizers, enables `ZA_ID_NUMBER`, and adds a `ZA_COMPANY_REGISTRATION` pattern recognizer for South African company registration numbers.

### Changed

- Path-like token preservation is now **surface-aware**, closing a fail-open where a registered value embedded in a filesystem-path-like token in a request **header** reached the model unredacted and unflagged by the leak gate. Headers now redact such values; the **query string and request body still preserve** path-like tokens, so legitimate path parameters (`?redirect_uri=/a/b`) and agent tool calls (`cd`, `Read`, `Edit`) are not mangled. `FICTA_REDACT_PATHS=1` still forces redaction on every surface, and `ficta doctor` reports the per-surface posture.
- Set `https://ficta.sh` as the published package homepage and public project overview URL.
- Moved internal architecture, positioning, and remediation notes out of the public tracked docs surface, and removed public links to those notes from the README and threat-model docs.
- Corrected the ficta.sh wire demo and design reference so provider auth headers are shown as pass-through while protected payload values are tokenized.
- Tightened the gateway threat-model and ficta.sh copy so self-hosted data-minimization claims apply to registered values and detected spans, not to the full prompt.
- Highlighted the sensitive-data gateway's South African Presidio recognizer support on ficta.sh, including ZA ID and company registration numbers.
- Renamed the self-hosted web product to Ficta Gateway, split setup docs into `ficta` CLI/proxy and Ficta Gateway paths, added gateway deployment cautions for non-production defaults, and fixed the gateway `.env.example` WorkOS redirect placeholder.
- Repositioned the public README docs so Ficta leads as the open-source engine/CLI/local redaction proxy, while Ficta Gateway is documented as the self-hosted private chat gateway and operator path.
- Moved the published npm package and private workspace package names to the `@serovaai` scope, updated GitHub/npm release plumbing, and removed the legacy prerelease channel from package metadata, install commands, and support/status wording.
- Renamed the public website workspace to `apps/web` / `@serovaai/ficta-web`, including root scripts and deployment metadata.
- Rendered the Ficta Gateway sidebar title as a bracketed text wordmark, using `[ficta]` when unnamed and `[Instance Name]` when a custom instance name is set.

### Fixed

- Warmed the Ficta Gateway workspace switcher before the account menu opens, avoiding the delayed first render of workspace options.
- Made source-checkout agent shims recover from a moved local ficta checkout by honoring `FICTA_CLI_PATH`, conservatively discovering a valid moved checkout from the current repository tree, and printing non-global repair guidance when recovery is not possible.
- Committed the TanStack Start generated route tree for ficta.sh so clean CI checkouts can typecheck the web app.
- Suppressed default startup diagnostics and shutdown stats for machine-readable wrapped-agent commands such as `claude -p --output-format json` and `codex exec --json`, keeping automation stderr clean unless `--ficta-verbose` or `FICTA_LOG_LEVEL=debug` is explicitly set.

## 0.1.0-beta.8 - 2026-07-03

### Added

- PII detection is now scoped **per surface**. Launched coding agents (`ficta claude|codex|pi`) keep PII detection **off by default even when `[pii] enabled` is on**, because tokenizing an email inside code you're editing is rarely wanted; re-enable it for agents with the new `[pii] agents` ↔ `FICTA_PII_AGENTS` (default off). The web/standalone proxy is unchanged — it still follows `[pii] enabled`. An explicit shell `FICTA_PII_ENABLED` still wins for a single agent run (the documented escape hatch); otherwise an agent gets PII only when both `[pii] enabled` and `[pii] agents` are true. `ficta setup` now asks a second, default-no prompt for agent-launch PII, the startup banner shows a `pii: on/off` line for the session, and `ficta doctor` reports both surfaces. See `docs/plugins.md`.
- Made the PII detection backend selectable and added a Microsoft Presidio backend. The active backend is chosen via `FICTA_PII_BACKEND` ↔ `[pii] backend` (default `regex`, so existing behavior is unchanged) — a registry of backends with exactly one selected at a time. The new `presidio` backend plugs in behind the existing `PiiRecognizer` seam and calls a `presidio-analyzer` REST sidecar (`POST /analyze`) for each request body — header/query surfaces stay regex-based — mapping detected spans to the same tokenize-on-egress / restore-on-response path as any protected value, with an entity allowlist, score threshold, minimum length guard, and correct code-point offset handling. You run the sidecar (e.g. via Docker) and point ficta at it with `[pii.presidio] url` (`FICTA_PII_PRESIDIO_URL`, default `http://127.0.0.1:5002`); language, score threshold, entity allowlist, and timeout are configurable. See `docs/plugins.md`.
- `ficta setup` now prompts for the PII backend (and, for Presidio, the URL and the fail-closed choice) when PII detection is enabled, persisting `[pii] backend`, `[pii.presidio] url`, and `[pii] fail_closed`.
- `ficta doctor` now probes the Presidio sidecar's `/health` when `presidio` is the selected PII backend and warns if it is unreachable, and warns about an unknown configured backend name.
- Added a configurable, **core-enforced** detector failure policy. When a detector backend can't run (e.g. the Presidio sidecar is down), the decision to fail-open (skip detection and forward) or fail-closed (block with a `503 ficta_blocked`) is resolved as _per-detector override ?? global default_: a global `[detection] fail_closed` ↔ `FICTA_FAIL_CLOSED_DETECTION` (default off) applies to all detectors, and `[pii] fail_closed` ↔ `FICTA_PII_FAIL_CLOSED` overrides it for PII (unset = defer to the global). The detector only _signals_ the outage (a new `DetectorPlugin.failClosed()` exposes config); the engine resolves the policy and the transport returns the 503 — plugins never enforce. Independent of the global `FICTA_FAIL_CLOSED`, which guards registered-secret leaks (different condition, default on).
- Added a safe proxy `/__ficta/status` endpoint plus internal web-chat badge/banner polling so Presidio outages are visible in the UI, including whether the active detector policy is fail-open (forwarding without Presidio screening) or fail-closed (blocking before the model).
- Added text-file attachments to the internal web chat. Supported text files are inlined into the chat request so ficta can redact them, while PDF/DOCX uploads are blocked with a warning to paste the relevant context until local extraction exists.
- Added self-serve WorkOS workspace onboarding and in-app workspace creation so org-less users can create or select an organization without using the WorkOS dashboard.

### Changed

- Updated README artwork to load from the root `assets/` directory and show the registered-secret and PII gateway flows separately.
- Moved the web chat thread sidebar onto TanStack Query and now creates the thread as soon as the first message is sent, so new chats appear in the sidebar immediately instead of waiting for a navigation, reload, or completed response. Starting a new chat now focuses the composer automatically.
- Updated the root, package, and web README docs plus `config.toml.example` to describe the current web UI / PII gateway flow, PII detector backends and per-surface defaults, Presidio as a first-class externally run sidecar backend with Docker examples, Presidio outage posture, web status polling, attachments, WorkOS workspaces, and storage configuration.
- Made the PII detector outage posture more visible without changing the fail-open runtime default (a detector outage stays best-effort-degraded, not a hard block, per `docs/threat-model.md`). `ficta setup` now defaults the Presidio fail-closed prompt to **Yes** — someone who deliberately picks the heavyweight sidecar is the user most likely to want its outages enforced — while still respecting an explicit prior choice and leaving the runtime default (`FICTA_PII_FAIL_CLOSED`/`FICTA_FAIL_CLOSED_DETECTION`) fail-open. The startup banner's `pii:` line now states the resolved posture (`skips on backend outage` vs `blocks on backend outage`). And an unreachable backend now **re-warns every 5 minutes** (carrying the running failure count) instead of warning only once, so a sidecar that stays down keeps surfacing in logs.
- Tightened the internal web chat sidebar and settings UI toward ChatGPT-style proportions. Settings now opens as a compact autosaving chat overlay dialog from the sidebar instead of navigating to a settings page, and duplicate chat/sidebar-owned actions were removed from the top bar.
- Clarified `ficta setup` prompts so each question names its module or registry source, and explained the registry minimum-length filter in plain language.
- Replaced the separate root `dev:doppler` workflow with a `scripts/dev.mjs` wrapper behind `pnpm dev`; it auto-runs `doppler run -- pnpm dev:all` when Doppler is configured, otherwise loads local `.env` files and starts the proxy + web app without Doppler.
- The PII detection backend is now purely exclusive — the selected backend is the only backend, with no cross-backend fallback. If the selected backend can't run, behavior follows the core-enforced detector failure policy (see Added): fail-open skips detection for that request, fail-closed blocks it. The startup banner and `ficta doctor` show the active backend, the resolved failure mode, and the last recorded sidecar failure.
- Consolidated the four ad-hoc verbosity flags into one leveled env var, `FICTA_LOG_LEVEL` (`silent` < `error` < `warn` < `info` < `debug` < `trace`; default `info` standalone, and the agent wrapper sets `silent` so proxy output never garbles the TUI). `trace` is the raw-body tier — it writes real request/response bodies to disk — so, like the old `FICTA_LOG_BODIES`, it is runtime-only and never persisted to `config.toml`. `ficta doctor` reports the active level and still warns when `trace` is set. This is a clean break with no compatibility aliases:

  | Removed                                       | Replacement                                                                                                                                    |
  | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
  | `FICTA_SILENT=1`                              | `FICTA_LOG_LEVEL=silent` (the wrapper's default)                                                                                               |
  | `FICTA_QUIET=1` / `[runtime] quiet`           | default `FICTA_LOG_LEVEL=info` — non-model (unknown-wire) request lines now need `debug`                                                       |
  | `FICTA_LOG_BODIES=1` / `[logging] log_bodies` | `FICTA_LOG_LEVEL=trace` (also unmutes the console, so under a wrapped agent it now garbles the TUI — capture bodies with the standalone proxy) |
  | `FICTA_VERBOSE=1`                             | `--ficta-verbose` (startup diagnostics only; proxy logs stay silent) or `FICTA_LOG_LEVEL=debug`                                                |

  Stale `log_bodies` / `quiet` keys in an existing `config.toml` are ignored (they no longer map to anything) and dropped the next time `ficta setup` rewrites the file.

- Proxy runtime logging now runs on **pino** (with **pino-pretty**). All proxy log output — the listening banner, per-request `→`/`←` summaries, `🔒 kept` / `♻️ restored`, and upstream/blocked errors — is emitted as structured records to **stderr** (stdout belongs to the wrapped agent's TUI): colorized and human-readable when stderr is an interactive terminal, newline-delimited JSON when redirected or piped (aggregator-friendly; `pid`/`hostname` omitted). `FICTA_LOG_LEVEL` maps directly onto pino's levels, so the level semantics above are unchanged. Command _results_ — `ficta --version`, `--help`, the `doctor` report, and `install`/`uninstall`/`enable`/`disable` status — stay plain stdout/stderr so scripts and pipes keep working. The compact aligned startup box is replaced by the structured `ficta listening …` record; per-source registry discovery detail (the old `--ficta-verbose` report) now logs at `debug`.

### Fixed

- Added a web chat not-found page so unmatched routes render a branded in-app fallback instead of TanStack Router's generic default.
- Split the web chat markdown renderer out of the initial chat bundle, reducing the main `ChatView` client chunk and loading the richer markdown path only when message text is rendered.
- Made the web chat protection status badge keyboard-focusable and exposed its detailed posture text to assistive technologies instead of making that detail hover-only.
- Improved the web chat's touch ergonomics by giving coarse-pointer devices larger hit areas for buttons, menus, sidebar rows, composer attachment controls, and settings controls while preserving the compact desktop layout.
- Fixed request-time proxy logs appearing inside Claude Code/Pi TUIs in source-checkout launches by making the pino logger initialize lazily after the agent wrapper sets `FICTA_LOG_LEVEL=silent`. `FICTA_LOG_LEVEL` remains the single request-time logging control: leave it unset/`silent` for clean wrapped-agent TUIs, or explicitly set `info`/`debug`/`trace` for terminal proxy logs while debugging. The shutdown stats summary is also suppressed for default interactive launches.

## 0.1.0-beta.7 - 2026-07-01

### Added

- Added opt-in, best-effort PII detection. A new built-in `pii` detector plugin redacts structured PII — email addresses, US SSNs, and Luhn-validated card numbers — through the same tokenize-on-egress / restore-on-response path as registered secrets. It is off by default for an unconfigured proxy (enable with `FICTA_PII_ENABLED=1` or `pii.enabled`; `ficta setup` now defaults it on — see below), and detection backends are pluggable behind a new exported `PiiRecognizer` contract so an out-of-process NER/Presidio recognizer can be added later. Detection is best-effort — a reduction, not the exact-match guarantee registered values receive.
- Made PII detection request-scoped. Each request opens an ephemeral vault layer over the shared permanent (registered-secret) layer via a new `RedactionEngine.beginRequest(scopeKey?)` seam; values detected while redacting a request are tokenized and restored only for that request, then discarded when the handler returns. This bounds detected-value memory and closes a cross-client leak (one client's detected PII can never be restored into another's response, since detected surrogates are private to the scope). `scopeKey` is the reserved seam for a future persistent session/org vault; ignored today.
- Added a restore-count log line symmetric with the egress line: responses log `♻️ ficta #N — restored M value(s) in response` alongside `🔒 ficta #N — kept N body value(s)`, so the round-trip is visible from the console. The count spans buffered and streaming restore and is suppressed when zero.

### Changed

- `ficta setup` now defaults PII detection **on**. Standing up the gateway implies wanting detection, so the wizard prompt defaults to yes and names the active recognizer; the "best-effort MVP" caveat applies to the current recognizer's coverage, not the concept. The No path remains for shared-proxy/CLI use where the regex could tokenize an email in agent code, and `FICTA_PII_ENABLED=0` is still an explicit force-off. An unconfigured proxy (no `ficta setup`, no env) stays off.
- Detector plugins now report an `active` discovery status instead of a misleading value count. An enabled detector holds no preloaded values — it matches each request at runtime — so the startup banner and `ficta doctor` show `✓ PII detector — active …` rather than `! PII detector (0 values)`, which read as idle.
- Detectors are now first-class config-driven plugins. A `DetectorPlugin` may declare `config`/`setup`/`discover` (previously exclusive to registry sources), so a detector self-gates on its own `enabled` flag and surfaces in `ficta setup`, `config.toml`, and the startup banner; `loadValues` stays registry-source-only. The detection path is also now asynchronous — plugin `detectText` may return a `Promise`, which the engine awaits on the request path — so recognizers can call out of process. Both are exposed through the `@steflsd/ficta/plugins` entry point.
- Restructured the repository into a pnpm workspace: the package moved from the repo root to `packages/ficta`, with the root now a private orchestrator and a new `apps/web` chat UI alongside it. The published `@steflsd/ficta` package is byte-for-byte unchanged (identical tarball). Source-checkout developers must re-run `ficta install` after pulling, because the dev shim's launcher records an absolute path to `bin/ficta.mjs`.

## 0.1.0-beta.6 - 2026-06-30

### Added

- Added local metadata-only protection stats for each proxy run, including a shutdown summary and `stats.json` with counts by model, surface, wire, and protected label.
- Added an opt-in live end-to-end protection check (`pnpm test:e2e`, or `pnpm verify:live`) that launches each real agent (Claude Code, Codex, Pi) through ficta against the real provider, makes it read a sample `.env`, and asserts the canary value is redacted on the wire (placeholder present, literal absent) with the local restore round-trip checked. It is excluded from the default offline suite/CI and self-skips per agent when the real binary or provider auth is absent.

### Changed

- Documented that IDE clients such as Cursor are out of scope: only CLI agents that route all model traffic through the proxy are supported, since Cursor's Agent/Edit/Tab features bypass a custom base URL and could reach the provider unredacted. Recorded the boundary in `docs/threat-model.md` and the README supported-agents section.

### Fixed

- Fixed the Pi adapter, which did not actually route model traffic through ficta. Pi ignores an extension's `registerProvider({ baseUrl })` override (it patches model copies after load and the override never reaches the request layer), so the previous temp-extension approach left Pi talking directly to the real backends — including the user's default `openai-codex` provider. ficta now launches Pi with `PI_CODING_AGENT_DIR` set to an ephemeral agent dir that mirrors the user's real auth/settings and swaps in a generated `models.json` overriding the base URLs of the built-in `anthropic`/`openai`/`openai-codex` providers, the only override Pi reliably honors. Redaction and restore round-trip are verified live for `openai-codex`/`gpt-5.5`; user-defined providers point at their own upstreams and remain unrouted.
- Restored surrogates in streamed SSE responses that arrive with no `content-type` header — notably the ChatGPT/Codex backend (`/backend-api/codex/responses`). Previously the missing content-type made the restore check fail closed-to-passthrough, so `FICTA_…` placeholders leaked into the agent's output instead of the real values. ficta now treats a content-type-less response on a known model wire (anthropic / openai-chat / openai-responses) as that wire's event stream and restores it. This is what let Pi's `openai-codex` path complete its round-trip.

## 0.1.0-beta.5 - 2026-06-30

### Changed

- Clarified README and threat-model wording for registry filters, path-like-token preservation, auth-header pass-through scope, and supported-agent verification status.
- Consolidated boolean env-flag parsing into a single `src/env-flags.ts` (`parseBoolean`/`envFlag`/`envEnabled`) and deduplicated `isRecord`, removing ~7 drifted copies across config, CLI, doctor, vault, user-config, and plugins.
- Routed all fail-closed 403s through a single shared builder so the query/body/header surfaces stay in lockstep, added blocked-leak logging to the query surface, and reduced redundant registry rebuilds during body inspection.
- Routed both the buffered (streaming-JSON and non-streaming) response paths through a single restore-by-content-type helper so the JSON-vs-text restore decision lives in one place.

### Fixed

- Fixed fail-closed leak detection for registered numeric-looking values sent as JSON number primitives; the backstop now matches a value only as a complete primitive token, so a registered number is never falsely flagged when it merely appears as a substring of a larger unrelated number (e.g. `12345678` inside `99912345678`).
- Hardened Doppler registry loading by refusing a Doppler executable file that is itself world-writable.
- Redacted registered secret values that appear percent-encoded in request query strings; the query surface now decodes each parameter to redact and the fail-closed leak check sees the real plaintext, while re-encoding only the parameters it actually changed so untouched, encoding-sensitive parameters keep their wire bytes verbatim.
- Treated only genuine `127.0.0.0/8` dotted-quad literals as loopback when applying the custom-upstream gate; lookalike DNS names such as `127.foo.com` and `127.0.0.1.attacker.example` are no longer mistaken for loopback.
- Honored all truthy spellings (`yes`, `on`, `enabled`, …) for boolean env flags consistently; previously `FICTA_REDACT_PATHS=yes` was silently ignored because the vault's parser accepted only `1`/`true`.
- Kept JSON response bodies valid when a restored value contains JSON-special characters (quotes, backslashes, newlines): surrogates are now restored in place with each value escaped for its JSON string context, instead of a `JSON.parse`/`JSON.stringify` round-trip that silently rounded integers beyond 2^53 and reformatted numbers in otherwise-unchanged responses.
- Streamed newline-delimited JSON (`application/x-ndjson`, `application/json-seq`) responses now pass through the streaming restore instead of being buffered in full and run through the single-document JSON restore; only true JSON bodies are buffered.
- Stopped registering shell `PWD`/`OLDPWD` as protected secrets (which redacted the working directory) while keeping every other `PWD`-bearing credential name covered (`DB_PWD`, `ADMINPWD`, `PWDHASH`, …), not only the `_PWD` underscore form.
- Fully restored surrogates in SSE sibling fields and non-fragment event records (JSON-safe) without re-serializing the event, so large integers and number formatting in non-fragment events are preserved.

## 0.1.0-beta.4 - 2026-06-26

- Added a public `./plugins` entry point (`@steflsd/ficta/plugins`) exposing the plugin contract types and built-in plugin API, with TypeScript declaration output (`declaration: true`) so the types ship in the package.
- Pruned dead code surfaced by `knip`: demoted ~26 internal-only symbols from exported to module-private, deleted two genuinely-unused helpers (`pluginsHaveDetectors`, `resetUserConfigForTests`), and removed stale barrel re-exports in `plugins/index.ts` and `log.ts`. `knip` now reports zero findings.
- Added trust-gated registry-policy exclusions: a plugin may declare safe metadata-only env-name exclusions, but core only enforces them for trusted built-ins and applies them at every named-value ingress (registry load, detector output, and caller-supplied values). The built-in Doppler plugin uses this to exclude `DOPPLER_CONFIG`/`DOPPLER_ENVIRONMENT`/`DOPPLER_PROJECT` metadata while `DOPPLER_TOKEN` stays protected by the secret-ish heuristic. The startup banner and `ficta doctor` now report enforced exclusions per source (e.g. `process env 95 (3 excluded)`) and account for them separately from dedupe in the loaded-vs-protected count; the verbose banner lists only enforced rules while `ficta doctor` also shows declared-but-untrusted ones. Policy validation rejects unknown fields and invalid env-name identifiers.

## 0.1.0-beta.3 - 2026-06-25

- Updated Hono to 4.12.27 and Biome to 2.5.1.
- Fixed streamed SSE restore when supported provider deltas split a `FICTA_...` surrogate across events.
- Fixed GitHub Actions pnpm setup by relying on `packageManager` as the single pinned pnpm version.

## 0.1.0-beta.2 - 2026-06-24

- Hono 2.0.6
- Hardened Doppler registry loading by refusing project-local/world-writable Doppler commands and running the Doppler subprocess with a minimal environment.
- Added custom upstream guardrails: non-default non-loopback upstreams now require `FICTA_ALLOW_CUSTOM_UPSTREAM=1`, and remote custom upstreams must use HTTPS.
- Improved registry-source failure handling so strict registry mode blocks on source errors, env-file read errors are reported per file, and detector plugin exceptions do not take down proxy requests.
- Improved `.env` compatibility for common double-quoted escape sequences such as `\n`.
- Added `FICTA_LOG_MAX_BYTES` to cap response log/inspection buffering.
- Simplified the Doppler setup prompt to global active/all coverage choices while keeping named configs available via manual config/env overrides.
- Added development guidance requiring `CHANGELOG.md` updates for meaningful changes.
- Added `ficta --version` / `ficta version`, showing `+dev` when running from a source checkout.
- Reformatted `ficta --help` into standardized sections with aligned commands and a shorter common environment section.
- Documented `pnpm add -g "$(pwd)"` for source-checkout developers who want a bare local `ficta` command.
- Made setup preselect the Doppler registry source only when Doppler is explicitly enabled or the Doppler CLI is detected on `PATH`.
- Moved registry-source setup/config/default metadata behind an explicit `kind: "registry-source"` plugin contract, with validation that fails non-compliant registry providers.

## 0.1.0-beta.1 - 2026-06-23

- Added `ficta disable` and `ficta enable` to globally bypass/re-enable installed shims without uninstalling.
- Changed shim installation to use a hidden `~/.ficta/bin/.ficta-launcher`, so `~/.ficta/bin` does not shadow the global `ficta` command.
- Documented npm, pnpm, and bun global install commands.
- Added a Pi-style release flow: local release script bumps `package.json`, promotes `CHANGELOG.md`, commits/tags, and tag-triggered GitHub Actions publishes to npm with provenance.

## 0.1.0-beta.0

Initial npm beta release.

- Local redaction proxy for Claude Code, Codex, and Pi.
- Registry-source support for `.env`, process environment, and Doppler-managed values.
- Deterministic surrogate replacement, local restore, and fail-closed outbound leak checks for registered values.
- CLI setup, doctor, install, uninstall, and per-agent launch commands.
