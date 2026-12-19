---
"@serovaai/ficta": patch
---

Forward agent requests with only the agent's own headers. Ficta no longer adds the `accept`, `accept-language` and `sec-fetch-mode` headers that Node's `fetch` inserted, and keeps the agent's own `accept-encoding` (limited to codings Ficta can decode) instead of replacing it. Redirects are still followed inside Ficta, and compressed responses are still decoded for restore.
