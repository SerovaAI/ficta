import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { it, expect, vi } from "vitest";

it.each(["before headers", "during SSE"])("stops provider work on client disconnect %s", async (phase) => {
  const started = Promise.withResolvers<void>();
  const disconnected = vi.fn();
  const provider = createServer((_req, res) => {
    res.once("close", disconnected);
    if (phase === "during SSE")
      res.writeHead(200, { "content-type": "text/event-stream" }).write('data: {"type":"ping"}\n\n');
    started.resolve();
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("FICTA_UPSTREAM", "http://127.0.0.1:" + (provider.address() as AddressInfo).port);
  vi.resetModules();
  let proxy: Awaited<ReturnType<typeof import("../src/server.js").startProxy>> | undefined;
  const controller = new AbortController();
  try {
    const { startProxy } = await import("../src/server.js");
    proxy = await startProxy({ port: 0, plugins: [] });
    const response = fetch("http://127.0.0.1:" + proxy.port + "/v1/messages", { signal: controller.signal });
    await started.promise;
    if (phase === "during SSE") {
      const reader = (await response).body!.getReader();
      expect((await reader.read()).done).toBe(false);
      await reader.cancel();
    } else {
      controller.abort();
      await expect(response).rejects.toMatchObject({ name: "AbortError" });
    }
    await vi.waitFor(() => expect(disconnected).toHaveBeenCalledOnce(), { timeout: 2000 });
  } finally {
    controller.abort();
    proxy?.close();
    provider.closeAllConnections();
    provider.close();
    vi.unstubAllEnvs();
  }
});
