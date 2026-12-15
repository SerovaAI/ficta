import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { FICTA_UNKNOWN_TOKEN_HEADER } from "@serovaai/ficta-protocol";
import { it, expect, vi } from "vitest";

it.each(["before headers", "during SSE", "during buffered JSON"])(
  "stops provider work on client disconnect %s",
  async (phase) => {
    const started = Promise.withResolvers<void>();
    const disconnected = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const provider = createServer((_req, res) => {
      res.once("close", disconnected);
      if (phase === "during SSE") {
        res.writeHead(200, { "content-type": "text/event-stream" }).write('data: {"type":"ping"}\n\n');
        started.resolve();
      } else if (phase === "during buffered JSON") {
        res.writeHead(200, { "content-type": "application/json" }).write('{"partial":', () => {
          setTimeout(() => started.resolve(), 25);
        });
      } else {
        started.resolve();
      }
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("FICTA_UPSTREAM", "http://127.0.0.1:" + (provider.address() as AddressInfo).port);
    vi.resetModules();
    let proxy: Awaited<ReturnType<typeof import("../src/server.js").startProxy>> | undefined;
    const controller = new AbortController();
    try {
      const { startProxy } = await import("../src/server.js");
      proxy = await startProxy({ port: 0, plugins: [] });
      const headers = phase === "during buffered JSON" ? { [FICTA_UNKNOWN_TOKEN_HEADER]: "replace" } : undefined;
      const response = fetch("http://127.0.0.1:" + proxy.port + "/v1/messages", {
        headers,
        signal: controller.signal,
      });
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
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      proxy?.close();
      provider.closeAllConnections();
      provider.close();
      consoleError.mockRestore();
      vi.unstubAllEnvs();
    }
  },
);
