# @serovaai/ficta-contract

## 0.5.0

### Minor Changes

- [#175](https://github.com/SerovaAI/ficta/pull/175) [`c8b2253`](https://github.com/SerovaAI/ficta/commit/c8b225327b7a47845d6ea4019b99fac0fff90296) Thanks [@steflsd](https://github.com/steflsd)! - Add the Antigravity CLI (`agy`) as an opt-in agent on a Google subscription (`FICTA_AGY_ENABLED=1` or `[agents] agy = true`; until then no `agy` shim is installed). `ficta agy` routes agy's Code Assist traffic through ficta via `CLOUD_CODE_URL` with `--no-server`, refuses invocations ficta cannot route (`--server`, `agentview`, `--remote-agent`, `remote-control start`), and forwards to `daily-cloudcode-pa.googleapis.com` (`FICTA_CLOUDCODE_UPSTREAM`). The engine gains a `gemini` wire: requests keep the Code Assist envelope and thought signatures untouched, the preservation instruction is appended as a system part without re-encoding the request, and streamed text, thoughts and function-call arguments are restored. The config posture reports the new `cloudcode` upstream.

### Patch Changes

- Updated dependencies []:
  - @serovaai/ficta-protocol@0.13.0

## 0.4.4

### Patch Changes

- [#172](https://github.com/SerovaAI/ficta/pull/172) [`ca23f19`](https://github.com/SerovaAI/ficta/commit/ca23f19176bfde5291af1e75d4bc0ae08c56ab64) Thanks [@steflsd](https://github.com/steflsd)! - Require Node.js 26.15.1 on the Node 26 line (`^22.23.5 || ^24.22.3 || >=26.15.1`). Earlier 26.x releases are affected by CVE-2026-143945, a critical `JSON.parse` vulnerability. Node 22 and 24 are not affected.
- Updated dependencies []:
  - @serovaai/ficta-protocol@0.12.2

## 0.4.3

### Patch Changes

- [#161](https://github.com/SerovaAI/ficta/pull/161) [`10c0947`](https://github.com/SerovaAI/ficta/commit/10c0947f14053634f87880cc7f48703f54543ce2) Thanks [@steflsd](https://github.com/steflsd)! - The OpenAPI document now lists both required headers (`x-ficta-scope` and `x-ficta-egress-event`) on `GET /__ficta/egress-proof`; the generator previously kept only the last one.

- [#166](https://github.com/SerovaAI/ficta/pull/166) [`30f69a5`](https://github.com/SerovaAI/ficta/commit/30f69a5bf7ba76096c433c21b0c303019db39f23) Thanks [@steflsd](https://github.com/steflsd)! - Require the November 2026 Node.js security releases (`^22.23.5 || ^24.22.3 || >=26.13.1`) and recommend Node 26 LTS.
- Updated dependencies []:
  - @serovaai/ficta-protocol@0.12.1

## 0.4.2

### Patch Changes

- [`773bed6`](https://github.com/SerovaAI/ficta/commit/773bed65c5e4bb78a28c3e365af4dd6e3ba59b39) Thanks [@steflsd](https://github.com/steflsd)! - Update runtime dependencies: oRPC 1.16.1, Hono 4.13.14 and undici 8.12.3.
- Updated dependencies []:
  - @serovaai/ficta-protocol@0.12.0

## 0.4.1

### Patch Changes

- Updated dependencies []:
  - @serovaai/ficta-protocol@0.11.0

## 0.4.0

### Minor Changes

- [#133](https://github.com/SerovaAI/ficta/pull/133) [`48f308b`](https://github.com/SerovaAI/ficta/commit/48f308b50a264e73c77eb2a2b98088225a160fe6) Thanks [@steflsd](https://github.com/steflsd)! - Response schemas no longer reject unknown fields, so an older client keeps working when a newer engine adds response fields; breaking changes still bump the control protocol version. Config-edit and trace-capture request inputs stay strict.

### Patch Changes

- [#130](https://github.com/SerovaAI/ficta/pull/130) [`75680de`](https://github.com/SerovaAI/ficta/commit/75680de7b88efbf22abee6c172ea3f1a90655c86) Thanks [@steflsd](https://github.com/steflsd)! - Surface the `restore_prose` policy in the operator-facing read surfaces: `ficta doctor` now reports it (and flags the default `all`, which leaves registry secrets rehydrated into assistant text, mirroring the existing `restore_into_tools=all` warning), and the `/__ficta/config` posture includes `protection.restoreProse`. Read-only visibility only — it is not added to the Gateway admin editable keys; set it via `restore_prose` / `FICTA_RESTORE_PROSE`.
- Updated dependencies [[`ea2935c`](https://github.com/SerovaAI/ficta/commit/ea2935c820b8024cd43185b23fbbed65da5ae25e), [`f635717`](https://github.com/SerovaAI/ficta/commit/f63571743455136785c2d41c558cb46f840a73a7), [`16f747e`](https://github.com/SerovaAI/ficta/commit/16f747ea90a4fb6b0394e339b95c62e7a2262aee), [`f635717`](https://github.com/SerovaAI/ficta/commit/f63571743455136785c2d41c558cb46f840a73a7), [`a70e340`](https://github.com/SerovaAI/ficta/commit/a70e34099932cdd2c369f8f4af323f85c4833ff4), [`c443347`](https://github.com/SerovaAI/ficta/commit/c443347c0ab04a1f77bc6736027d0a80c0dce351), [`75680de`](https://github.com/SerovaAI/ficta/commit/75680de7b88efbf22abee6c172ea3f1a90655c86)]:
  - @serovaai/ficta-protocol@0.10.0

## 0.3.0

### Minor Changes

- [`5cd450f`](https://github.com/SerovaAI/ficta/commit/5cd450f06b3e6e6c57c83df919d0e8d7b559c428) Thanks [@steflsd](https://github.com/steflsd)! - Bring engine policies and roster validation into the proxy, replace unknown Gateway response references before delivery, and persist restoration counts with active-registry fingerprints.

- [`2275437`](https://github.com/SerovaAI/ficta/commit/2275437e1e3ea4099316a9fd96fd37e726820866) Thanks [@steflsd](https://github.com/steflsd)! - Make permanent removal of detected categories an opt-in setting editable from the control plane (`destroyCategories`, mapped to `dispositions.destroy.categories`; `"*"` stays TOML/env-only and locks the field), and turn it off in the Gateway reference deployment so detected values are restored by default.

### Patch Changes

- Updated dependencies [[`5cd450f`](https://github.com/SerovaAI/ficta/commit/5cd450f06b3e6e6c57c83df919d0e8d7b559c428), [`2275437`](https://github.com/SerovaAI/ficta/commit/2275437e1e3ea4099316a9fd96fd37e726820866)]:
  - @serovaai/ficta-protocol@0.9.0

## 0.2.4

### Patch Changes

- Updated dependencies []:
  - @serovaai/ficta-protocol@0.8.0

## 0.2.3

### Patch Changes

- Updated dependencies []:
  - @serovaai/ficta-protocol@0.7.0

## 0.2.2

### Patch Changes

- Updated dependencies []:
  - @serovaai/ficta-protocol@0.6.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`ac2aeb3`](https://github.com/SerovaAI/ficta/commit/ac2aeb37b379070826e814cca59568011bc0a1ef)]:
  - @serovaai/ficta-protocol@0.5.0

## 0.2.0

### Minor Changes

- [`3916323`](https://github.com/SerovaAI/ficta/commit/3916323c51e6652e726cdb7ce905b590e0ac9ca5) Thanks [@steflsd](https://github.com/steflsd)! - Publish discoverable evidence and operator interfaces with validated clients and portable preview tickets.

### Patch Changes

- Updated dependencies [[`6936247`](https://github.com/SerovaAI/ficta/commit/6936247f99455448eaa5b52737d64c7b72961cef)]:
  - @serovaai/ficta-protocol@0.4.0

## 0.1.0

### Minor Changes

- [#93](https://github.com/SerovaAI/ficta/pull/93) [`beea199`](https://github.com/SerovaAI/ficta/commit/beea19913006cd482a3e62557966d535ff4ee2b2) Thanks [@steflsd](https://github.com/steflsd)! - Publish and serve a versioned oRPC/OpenAPI control-plane contract for third-party Ficta frontends.

### Patch Changes

- Updated dependencies [[`ef4f682`](https://github.com/SerovaAI/ficta/commit/ef4f6828037221f3448c0f4088657922f5285424), [`b87273c`](https://github.com/SerovaAI/ficta/commit/b87273cb732351bf0e648091f5e10d91f1847f78)]:
  - @serovaai/ficta-protocol@0.3.0
