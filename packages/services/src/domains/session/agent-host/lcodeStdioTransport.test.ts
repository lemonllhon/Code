import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import test from "node:test";
import { LCodeStdioTransport } from "./lcodeStdioTransport.js";

function createFakeChildProcess(): {
  child: ChildProcessWithoutNullStreams;
  stdout: PassThrough;
} {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const emitter = new EventEmitter();
  const child = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    pid: 424242,
    killed: false,
    exitCode: null,
    signalCode: null,
    kill: () => true,
  }) as unknown as ChildProcessWithoutNullStreams;
  return { child, stdout };
}

test("LCodeStdioTransport drains multi-frame bursts linearly and preserves split trailing frames across large buffers", async () => {
  const { child, stdout } = createFakeChildProcess();
  const transport = new LCodeStdioTransport(child);
  const receivedIds: Array<string | number> = [];
  transport.onMessage((msg) => {
    if ("id" in msg && msg.id !== undefined) {
      receivedIds.push(msg.id);
    }
  });

  const largePayload = "x".repeat(96 * 1024);
  const burstFrames = Array.from({ length: 25 }, (_, index) =>
    JSON.stringify({
      id: index + 1,
      result: index === 0 ? { blob: largePayload } : { ok: index },
    }),
  ).join("\n");
  const trailingFrame = JSON.stringify({
    id: 26,
    result: { tail: "completed" },
  });
  const splitPoint = 18;

  stdout.write(`${burstFrames}\n${trailingFrame.slice(0, splitPoint)}`);
  assert.equal(receivedIds.length, 25);

  stdout.write(`${trailingFrame.slice(splitPoint)}\r\n`);
  assert.equal(receivedIds.length, 26);
  assert.equal(receivedIds[25], 26);
  transport.dispose();
});
