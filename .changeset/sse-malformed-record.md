---
"@serovaai/ficta-engine": patch
---

Keep a streamed response's framing intact when a provider sends an event that is not JSON. A restored value with a line break is split over several `data:` lines, which the client joins back into the same value, and any pieces held for reassembly are emitted before that event instead of after it.
