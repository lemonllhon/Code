import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocketServer } from "ws";
import { openFunAsr } from "./funasr.js";
import { createProbeAudio, matchesProbe } from "./sample.js";

async function server(t: import("node:test").TestContext) {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(wss, "listening");
  t.after(() => {
    for (const client of wss.clients) client.terminate();
    wss.close();
  });
  const address = wss.address();
  assert(address && typeof address === "object");
  return { wss, url: `ws://127.0.0.1:${address.port}/` };
}
function opts() {
  return {
    signal: new AbortController().signal,
    onInterim: () => {},
    onFailure: () => {},
  };
}

test("FunASR: binary PCM follows 2pass start; revisions replace each sentence and empty tail commits once", async (t) => {
  const { wss, url } = await server(t);
  const frames: unknown[] = [];
  const preview: string[] = [];
  wss.on("connection", (socket) => {
    socket.on("message", (bytes, binary) => {
      if (binary) {
        frames.push(Array.from(bytes as Buffer));
        return;
      }
      const message = JSON.parse(bytes.toString());
      frames.push(message);
      if (message.is_speaking === false) {
        for (const [mode, text, is_final] of [
          ["2pass-online", "你", false],
          ["2pass-online", "好", false],
          ["2pass-offline", "你好，", false],
          ["2pass-online", "世", false],
          ["2pass-offline", "世界。", false],
          ["2pass-offline", "", true],
          ["2pass-offline", "", true],
        ]) {
          socket.send(JSON.stringify({ mode, text, is_final }));
        }
      }
    });
  });
  const asr = await openFunAsr(url, { ...opts(), onInterim: (text) => preview.push(text) });
  await asr.push(new Uint8Array([1, 2, 3, 4]));
  assert.deepEqual(await Promise.all([asr.finish(), asr.finish()]), [
    "你好，世界。",
    "你好，世界。",
  ]);
  const header = frames[0] as Record<string, unknown>;
  assert.equal(header.mode, "2pass");
  assert.equal(header.audio_fs, 16000);
  assert.equal(header.is_speaking, true);
  assert.deepEqual(frames.slice(1), [[1, 2, 3, 4], { is_speaking: false }]);
  assert(preview.includes("你好，世"));
  asr.close();
});

test("FunASR: an interim result cannot become a successful final on disconnect", async (t) => {
  const { wss, url } = await server(t);
  wss.on("connection", (socket) => {
    socket.on("message", () => {
      socket.send(JSON.stringify({ mode: "2pass-online", text: "你好" }));
      socket.close();
    });
  });
  const failed = Promise.withResolvers<Error>();
  const asr = await openFunAsr(url, { ...opts(), onFailure: failed.resolve });
  assert((await failed.promise) instanceof Error);
  await assert.rejects(asr.finish());
});

test("FunASR: closed or cancelled attempts ignore late messages and reject pending work", async (t) => {
  const { wss, url } = await server(t);
  let failures = 0;
  const controller = new AbortController();
  const asr = await openFunAsr(url, {
    ...opts(),
    signal: controller.signal,
    onFailure: () => failures++,
  });
  const result = asr.finish();
  controller.abort();
  await assert.rejects(result);
  assert.equal(failures, 0);
  await assert.rejects(openFunAsr(url, { ...opts(), signal: controller.signal }));
  assert.equal(wss.clients.size <= 1, true);
});

test("FunASR: malformed responses fail without exposing server text", async (t) => {
  const { wss, url } = await server(t);
  wss.on("connection", (socket) =>
    socket.on("message", (_, binary) => {
      if (!binary)
        socket.send(JSON.stringify({ error: "invalid packet", text: "no raw text in error" }));
    }),
  );
  const failed = Promise.withResolvers<Error>();
  const asr = await openFunAsr(url, { ...opts(), onFailure: failed.resolve });
  assert.equal((await failed.promise).message, "backend_unavailable");
  await assert.rejects(asr.push(new Uint8Array([0, 0])));
});

test("FunASR: synthetic PCM probe requires matching recognized words", () => {
  const audio = createProbeAudio();
  assert(audio.length > 10000 && audio.length % 2 === 0);
  assert(matchesProbe("你好，世界！"));
  assert(!matchesProbe("你好"));
  assert(!matchesProbe(""));
  assert(!matchesProbe("任意文本"));
});
