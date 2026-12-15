import { readFileSync } from "node:fs";
import { it, expect, vi } from "vitest";

it("keeps complete UTF-8 characters within the response capture budget without changing client bytes", async () => {
  vi.stubEnv("FICTA_LOG_MAX_BYTES", "1024");
  try {
    const { capturePath, logResponse, restoredBodyTap, writeRestoredBody } = await import("../src/log.js");
    const prefix = "界".repeat(341);
    const text = prefix + "😃end";
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1022));
        controller.enqueue(bytes.slice(1022));
        controller.close();
      },
    });
    const [upstream, client] = stream.tee();
    writeRestoredBody(1, text, true);
    await logResponse({
      n: 2,
      path: "/test",
      status: 200,
      contentType: "text/plain",
      stream: upstream,
      captureRawBodies: true,
    });
    expect(await new Response(client.pipeThrough(restoredBodyTap(3, () => {}, true))).text()).toBe(text);
    for (const file of ["res-0001.restored.txt", "res-0002.txt", "res-0003.restored.txt"]) {
      expect(readFileSync(capturePath(file), "utf8")).toBe(prefix);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
