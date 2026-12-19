import { describe, expect, it } from "vitest";
import { ProtectionEngine } from "../src/engine.js";

// An SSE event whose `data:` is not JSON (or a record with no data at all) is restored as text.
// The restore must keep the stream's framing: a restored value with a newline cannot be allowed to
// end the event or start a new field, and pieces held for reassembly must come out in order.

const MULTILINE = "first-line-of-value\nsecond-line-of-value";

function setup() {
  return new ProtectionEngine({
    values: [{ name: "multiline", value: MULTILINE }],
    plugins: [],
    allowEphemeralKey: true,
  }).beginRequest();
}

async function stream(chunks: string[], transform: TransformStream<Uint8Array, Uint8Array>): Promise<string> {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }).pipeThrough(transform),
  ).text();
}

/** A spec SSE parser: the events a client sees, as `data` strings joined with "\n". */
function clientEvents(text: string): string[] {
  const events: string[] = [];
  let data: string[] | undefined;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (line === "") {
      if (data) events.push(data.join("\n"));
      data = undefined;
    } else if (line.startsWith("data:")) {
      (data ??= []).push(line.slice(5).replace(/^ /, ""));
    }
  }
  if (data) events.push(data.join("\n"));
  return events;
}

const delta = (text: string) =>
  `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })}\n\n`;

describe("SSE records that are not JSON", () => {
  for (const eol of ["\n", "\r\n"]) {
    it(`restores a multi-line value inside a malformed event as one event (${JSON.stringify(eol)})`, async () => {
      const scope = setup();
      const token = (await scope.redactContentDetailed(MULTILINE)).text;
      const out = await stream(
        [`event: oops${eol}data: {broken ${token} tail${eol}${eol}`, delta("after")],
        scope.restoreEventStream("anthropic"),
      );
      const events = clientEvents(out);
      expect(events[0]).toBe(`{broken ${MULTILINE} tail`);
      expect(events).toHaveLength(2);
      expect(JSON.parse(events[1]!).delta.text).toBe("after");
    });
  }

  it("emits a held piece before the malformed event, not after it", async () => {
    const scope = setup();
    const token = (await scope.redactContentDetailed(MULTILINE)).text;
    const out = await stream(
      [delta(`start ${token.slice(0, 10)}`), "data: {broken\n\n", delta("end")],
      scope.restoreEventStream("anthropic"),
    );
    const events = clientEvents(out);
    const broken = events.indexOf("{broken");
    const before = events
      .slice(0, broken)
      .map((event) => JSON.parse(event).delta.text)
      .join("");
    expect(before).toBe(`start ${token.slice(0, 10)}`);
    expect(JSON.parse(events.at(-1)!).delta.text).toBe("end");
  });

  it("restores a single-line value in a malformed event as before", async () => {
    const scope = new ProtectionEngine({
      values: [{ name: "plain", value: "plain-registered-value" }],
      plugins: [],
      allowEphemeralKey: true,
    }).beginRequest();
    const token = (await scope.redactContentDetailed("plain-registered-value")).text;
    const out = await stream([`data: not json ${token}\n\n`], scope.restoreEventStream("anthropic"));
    expect(out).toBe("data: not json plain-registered-value\n\n");
  });
});
