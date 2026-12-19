import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { deflateRawSync, deflateSync, gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  fetchUpstream,
  isConnectPhaseFailure,
  type UpstreamRequestInit,
  upstreamAcceptEncoding,
} from "../src/upstream-fetch.js";

const init: UpstreamRequestInit = { method: "POST", headers: new Headers(), body: "{}" };

function connectError(code: string, address: string): Error {
  return Object.assign(new Error(`connect ${code} ${address}`), { code, syscall: "connect", address, port: 443 });
}

describe("isConnectPhaseFailure", () => {
  it("accepts the slow-IPv4 / dead-IPv6 happy-eyeballs aggregate", () => {
    const error = new TypeError("fetch failed", {
      cause: new AggregateError([
        connectError("ETIMEDOUT", "160.79.104.10"),
        connectError("EHOSTUNREACH", "2607:6bc0::10"),
      ]),
    });
    expect(isConnectPhaseFailure(error)).toBe(true);
  });

  it("accepts single connect failures and undici connect timeouts", () => {
    expect(isConnectPhaseFailure(new TypeError("fetch failed", { cause: connectError("ECONNREFUSED", "::1") }))).toBe(
      true,
    );
    const timeout = Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" });
    expect(isConnectPhaseFailure(new TypeError("fetch failed", { cause: timeout }))).toBe(true);
  });

  it("rejects failures after the request may have been sent", () => {
    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" });
    expect(isConnectPhaseFailure(new TypeError("fetch failed", { cause: reset }))).toBe(false);
    const bodyTimeout = Object.assign(new Error("Body Timeout Error"), { code: "UND_ERR_BODY_TIMEOUT" });
    expect(isConnectPhaseFailure(new TypeError("fetch failed", { cause: bodyTimeout }))).toBe(false);
    expect(isConnectPhaseFailure(new TypeError("fetch failed"))).toBe(false);
  });

  it("rejects an aggregate containing a post-connect failure", () => {
    const mixed = new AggregateError([
      connectError("ETIMEDOUT", "203.0.113.1"),
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" }),
    ]);
    expect(isConnectPhaseFailure(new TypeError("fetch failed", { cause: mixed }))).toBe(false);
  });
});

describe("fetchUpstream", () => {
  it("retries a connect-phase failure once", async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed", { cause: connectError("ECONNREFUSED", "127.0.0.1") }))
      .mockResolvedValueOnce(new Response("ok"));

    const response = await fetchUpstream("http://upstream.test", init, { fetchImpl, retryDelayMs: 0 });

    expect(await response.text()).toBe("ok");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("stops a pending connect retry on cancellation", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed", { cause: connectError("ECONNREFUSED", "127.0.0.1") });
    });
    const result = fetchUpstream("http://upstream.test", { ...init, signal: controller.signal }, { fetchImpl });
    await Promise.resolve();
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("gives up after the single retry", async () => {
    const failure = new TypeError("fetch failed", { cause: connectError("ECONNREFUSED", "127.0.0.1") });
    const fetchImpl = vi.fn().mockRejectedValue(failure);

    await expect(fetchUpstream("http://upstream.test", init, { fetchImpl, retryDelayMs: 0 })).rejects.toBe(failure);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not retry once the request may have reached the provider", async () => {
    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" });
    const failure = new TypeError("fetch failed", { cause: reset });
    const fetchImpl = vi.fn().mockRejectedValue(failure);

    await expect(fetchUpstream("http://upstream.test", init, { fetchImpl, retryDelayMs: 0 })).rejects.toBe(failure);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("forwards method, headers, body and streams the response through the dedicated dispatcher", async () => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        res.writeHead(201, { "content-type": "application/json", "x-upstream": "yes" });
        res.end(JSON.stringify({ method: req.method, auth: req.headers["x-api-key"], body }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetchUpstream(`http://127.0.0.1:${port}/v1/messages`, {
        method: "POST",
        headers: new Headers({ "x-api-key": "k", "content-type": "application/json" }),
        body: '{"a":1}',
      });

      expect(response.status).toBe(201);
      expect(new Headers(response.headers).get("x-upstream")).toBe("yes");
      expect(await new Response(response.body).json()).toEqual({ method: "POST", auth: "k", body: '{"a":1}' });
    } finally {
      server.close();
    }
  });

  it("offers only HTTP/1.1 over TLS, never h2", async () => {
    let hello: Buffer | undefined;
    const server = createTcpServer((socket) => {
      socket.once("data", (chunk) => {
        hello = chunk;
        socket.destroy();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      await expect(fetchUpstream(`https://127.0.0.1:${port}/v1/messages`, init)).rejects.toThrow();
      // The ALPN extension lists length-prefixed protocol names in the ClientHello.
      expect(hello?.includes(Buffer.from("\x08http/1.1", "latin1"))).toBe(true);
      expect(hello?.includes(Buffer.from("\x02h2", "latin1"))).toBe(false);
    } finally {
      server.close();
    }
  });

  it("sends only the agent's headers: nothing added the way fetch adds accept, accept-language and sec-fetch-mode", async () => {
    await withServer(
      (req, res) => res.end(JSON.stringify(req.rawHeaders)),
      async (base) => {
        const response = await fetchUpstream(`${base}/v1internal:streamGenerateContent?alt=sse`, {
          method: "POST",
          headers: new Headers({ "user-agent": "antigravity/cli/1.6.1", authorization: "Bearer t" }),
          body: "{}",
        });
        const raw = (await response.json()) as string[];
        const names = raw.filter((_, i) => i % 2 === 0).map((name) => name.toLowerCase());
        expect(names.sort()).toEqual(["authorization", "connection", "content-length", "host", "user-agent"]);
      },
    );
  });

  it("decodes compressed responses as fetch did, error bodies and raw DEFLATE included", async () => {
    const encoders: Record<string, (text: string) => Buffer> = {
      gzip: (text) => gzipSync(text),
      deflate: (text) => deflateSync(text),
      "raw-deflate": (text) => deflateRawSync(text),
    };
    await withServer(
      (req, res) => {
        const [, kind = "", status = "200"] = req.url?.split("/") ?? [];
        res.writeHead(Number(status), {
          "content-type": "application/json",
          "content-encoding": kind === "raw-deflate" ? "deflate" : kind,
        });
        res.end(encoders[kind]?.(JSON.stringify({ kind, status })));
      },
      async (base) => {
        for (const kind of Object.keys(encoders)) {
          for (const status of ["200", "429"]) {
            const response = await fetchUpstream(`${base}/${kind}/${status}`, init);
            expect(response.headers.get("content-encoding")).toBeNull();
            expect(await response.json()).toEqual({ kind, status });
          }
        }
      },
    );
  });

  it("keeps what arrived of a truncated gzip body, as fetch did", async () => {
    const full = gzipSync(JSON.stringify({ text: "x".repeat(2000) }));
    await withServer(
      (_req, res) => {
        res.writeHead(200, { "content-encoding": "gzip" });
        res.end(full.subarray(0, full.length - 8));
      },
      async (base) => {
        const text = await (await fetchUpstream(base, init)).text();
        expect(text.startsWith('{"text":"xxx')).toBe(true);
      },
    );
  });

  it("fails rather than relay a redirect once the hop limit is used up", async () => {
    let hops = 0;
    await withServer(
      (_req, res) => {
        hops += 1;
        res.writeHead(307, { location: `/hop${hops}` });
        res.end();
      },
      async (base) => {
        await expect(fetchUpstream(`${base}/start`, init)).rejects.toThrow(/redirect/i);
      },
    );
  });

  it("follows a redirect inside the proxy, dropping credentials on a cross-origin hop", async () => {
    await withServer(
      (req, res) => res.end(JSON.stringify({ auth: req.headers.authorization ?? null, body: "" })),
      async (other) => {
        await withServer(
          (req, res) => {
            const location = req.url === "/same" ? "/final" : `${other}/final`;
            if (req.url === "/final") {
              res.end(JSON.stringify({ auth: req.headers.authorization ?? null }));
              return;
            }
            res.writeHead(307, { location });
            res.end();
          },
          async (base) => {
            const send = (path: string) =>
              fetchUpstream(`${base}${path}`, { ...init, headers: new Headers({ authorization: "Bearer t" }) });
            expect(await (await send("/same")).json()).toEqual({ auth: "Bearer t" });
            expect(await (await send("/cross")).json()).toMatchObject({ auth: null });
          },
        );
      },
    );
  });
});

describe("upstreamAcceptEncoding", () => {
  it("keeps the agent's codings the proxy can decode, and drops the rest", () => {
    expect(upstreamAcceptEncoding("gzip")).toBe("gzip");
    expect(upstreamAcceptEncoding("gzip, deflate, br, zstd")).toBe("gzip, deflate, br, zstd");
    expect(upstreamAcceptEncoding("gzip;q=1.0, compress, *;q=0.1")).toBe("gzip;q=1.0");
    expect(upstreamAcceptEncoding("compress")).toBeUndefined();
    expect(upstreamAcceptEncoding(null)).toBeUndefined();
  });
});

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  run: (base: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
