---
"@serovaai/ficta": minor
"@serovaai/ficta-engine": minor
"@serovaai/ficta-contract": minor
---

Add the Antigravity CLI (`agy`) as an opt-in agent on a Google subscription (`FICTA_AGY_ENABLED=1` or `[agents] agy = true`; until then no `agy` shim is installed). `ficta agy` routes agy's Code Assist traffic through ficta via `CLOUD_CODE_URL` with `--no-server`, refuses invocations ficta cannot route (`--server`, `agentview`, `--remote-agent`, `remote-control start`), and forwards to `daily-cloudcode-pa.googleapis.com` (`FICTA_CLOUDCODE_UPSTREAM`). The engine gains a `gemini` wire: requests keep the Code Assist envelope and thought signatures untouched, the preservation instruction is appended as a system part without re-encoding the request, and streamed text, thoughts and function-call arguments are restored. The config posture reports the new `cloudcode` upstream.
