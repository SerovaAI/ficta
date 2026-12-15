import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "ficta-web",
    compatibilityDate: "2026-06-01",
    compatibilityFlags: ["nodejs_compat"],
    // Virtual server entry provided by TanStack Start; the @cloudflare/vite-plugin build wires the
    // Worker + static assets around it.
    entrypoint: "@tanstack/react-start/server-entry",
    // Also reachable at ficta-web.<your-subdomain>.workers.dev (fallback / preview). Flip to false to
    // serve only the custom domain once ficta.sh is confirmed live.
    workersDev: true,
    // Apex custom domain. Requires the ficta.sh Cloudflare zone to be on THIS account; Cloudflare
    // then attaches it and provisions the DNS record + TLS cert automatically. The site is apex-only:
    // there is no www record.
    domains: ["ficta.sh"],
  },
});
