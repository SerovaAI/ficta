# Antigravity CLI (`agy`)

`ficta agy` (or the `agy` shim) runs the Antigravity CLI on your Google subscription with its model
traffic going through ficta, the same way `ficta claude` and `ficta codex` do for Claude and
ChatGPT subscriptions.

## Turning it on

agy support is opt-in. Turn it on with `FICTA_AGY_ENABLED=1`, or in `~/.ficta/config.toml`:

```toml
[agents]
agy = true
```

then run `ficta agy`, or `ficta install` to add an `agy` shim. Until it is on, `ficta install` adds
no `agy` shim, and `ficta agy` (or a shim left from before) refuses to start and says how to turn it
on. `ficta uninstall` removes an `agy` shim either way.

## How it routes

agy sends every Code Assist call (sign-in checks, model lists, quota, and the model calls
themselves) to one backend, which the `CLOUD_CODE_URL` environment variable overrides. `ficta agy`:

- sets `CLOUD_CODE_URL` to the per-launch ficta proxy (the launch token rides in its path, so it is
  not on the command line);
- starts agy with `--no-server`, so the session runs its own embedded server. By default agy
  attaches to a shared background server, which keeps the environment it started with: one started
  outside ficta would send the session's prompts to Google directly.

ficta forwards `/v1internal:*` calls to `https://daily-cloudcode-pa.googleapis.com`, the host agy
uses by default (`FICTA_CLOUDCODE_UPSTREAM` overrides it). agy still signs in, builds every request
and sends its own `authorization` and `user-agent` headers. ficta only rewrites conversation text in
between:

- **Requests.** Text in `request.contents`, `systemInstruction` and tool calls and results is
  redacted. The envelope around the request (`project`, `requestId`, `model`, `userAgent`,
  `requestType`, `request.labels`, `request.sessionId`) and every `thoughtSignature` are left
  exactly as agy sent them: they are identifiers and provider-signed data, not conversation.
  Because ficta cannot rewrite them, a registered value found in one blocks the request, with one
  exception: `project` is the account's Google Cloud project ID, which Google issued or already
  holds, so a registered plain value there (such as a matching `GOOGLE_CLOUD_PROJECT`) is sent as is.
  A credential-shaped value (an API key or token) blocks the request even there.
- **Responses.** Streamed text, thought text and function-call arguments are restored, with tool
  arguments following `[restore] into_tools`.
- **Preservation instruction.** When a request carries surrogates, ficta appends one text part to
  the end of `systemInstruction.parts` telling the model to copy them exactly. agy's own system text
  is unchanged and still first. The part is spliced into the request text, so every other byte is
  what agy sent. `FICTA_PRESERVE_LITERALS=0` turns this off.

Housekeeping calls (`loadCodeAssist`, `fetchAvailableModels`, quota and so on) are forwarded too.
They carry no conversation, and redaction leaves them unchanged unless a registered value appears in
one.

## What ficta refuses or passes through

| Invocation                                                                        | Under ficta                                                                               |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `agy`, `agy -p …`, `agy --conversation …`, `agy acp`                              | Routed through ficta.                                                                     |
| `agy login`, `logout`, `models`, `usage`, `plugin`, `mcp`, `update`, `changelog`… | Run as plain agy, without a proxy. They send no conversation.                             |
| `agy --server`, `agy agentview`                                                   | Refused: both use the shared server, which ficta cannot route.                            |
| `agy --remote-agent`                                                              | Refused: the conversation runs on Google's servers, not through this machine.             |
| `agy remote-control start`                                                        | Refused: it registers a daemon that outlives the session's proxy.                         |
| `agy --remote-control`                                                            | Warns: model calls are redacted, but the transcript mirrored to the web and phone is not. |

To run any of them anyway, without redaction: `FICTA_DISABLE=1 agy …`.

## What goes to Google directly

ficta is a best-effort layer behind agy and does not switch agy features off (see the
[threat model](./threat-model.md#intentionally-not-covered)). These go to Google without passing
through ficta:

- **Telemetry.** On consumer accounts agy's telemetry can include prompts, content and model
  responses, sent from the original, unredacted text. It is an account setting, not a launch
  option: turn off **Enable Telemetry** in agy's `/config`. `ficta doctor agy` reminds you.
- **Other Google services.** agy also talks to `aicode.googleapis.com` and Google's logging and
  sign-in services directly. ficta has not verified what each carries.
- **Remote control and remote agents**, as in the table above.

## What the provider can tell apart

Requests reach Google as agy built them, with these differences:

- conversation text carries surrogates in place of redacted values, and a request with surrogates
  has one extra system part;
- the connection comes from ficta's HTTP client, not agy's: HTTP/1.1 instead of HTTP/2, and Node's
  fetch adds `accept`, `accept-language` and `sec-fetch-mode` headers and asks for `gzip, deflate`.

These differences apply to every agent ficta proxies. Whether a subscription allows a local proxy is
between you and the provider; ficta does not change which client or account sends the requests.
