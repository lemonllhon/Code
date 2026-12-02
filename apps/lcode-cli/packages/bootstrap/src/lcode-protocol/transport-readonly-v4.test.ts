import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { LCodeProtocolMessage, LCodeProtocolRequest } from "@lcode/shared";
import { V4_METHODS } from "@lcode/shared/lcode-protocol-v4";
import { LCodeProtocolNdjsonConnection } from "./transport.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("read-only V4 queries execute independently without waiting behind an in-flight v4/conversation/command", async () => {
  const firstCommand = deferred();
  const order: string[] = [];
  const responses: LCodeProtocolMessage[] = [];
  const input = new PassThrough();
  const output = new PassThrough();
  const abort = new AbortController();
  let outputBuffer = "";
  output.on("data", (chunk: Buffer) => {
    outputBuffer += chunk.toString();
    let newline: number;
    while ((newline = outputBuffer.indexOf("\n")) >= 0) {
      responses.push(JSON.parse(outputBuffer.slice(0, newline)) as LCodeProtocolMessage);
      outputBuffer = outputBuffer.slice(newline + 1);
    }
  });

  const connection = new LCodeProtocolNdjsonConnection({
    input,
    output,
    signal: abort.signal,
    handleMessage: async (message) => {
      if (!("id" in message) || !("method" in message)) return;
      order.push(String(message.id));
      if (message.id === "cmd-1") {
        await firstCommand.promise;
      }
      return { id: message.id, result: { ok: true } };
    },
  });
  connection.start();

  const send = (...messages: LCodeProtocolRequest[]) =>
    input.write(messages.map((message) => JSON.stringify(message)).join("\n") + "\n");

  const readOnlyMethods = [
    V4_METHODS.conversationRowsRange,
    V4_METHODS.conversationPlans,
    V4_METHODS.conversationFileChanges,
    V4_METHODS.conversationFileRewindPreview,
    V4_METHODS.backgroundBashOutput,
    V4_METHODS.conversationWorkflowRuns,
    V4_METHODS.conversationWorkflowRunEvents,
  ];

  try {
    send(
      { id: "cmd-1", method: V4_METHODS.command, params: {} },
      ...readOnlyMethods.map((method, index) => ({
        id: `read-${index}`,
        method,
        params: {},
      })),
      { id: "cmd-2", method: V4_METHODS.command, params: {} },
    );

    await tick();
    // 全部只读 V4 查询应在 cmd-1 仍在途时即刻完成；第二个写命令 cmd-2 必须继续串行排队。
    assert.deepEqual(
      responses.map((response) => ("id" in response ? response.id : undefined)),
      readOnlyMethods.map((_, index) => `read-${index}`),
    );
    assert.ok(!order.includes("cmd-2"), "write commands must stay serialized behind cmd-1");

    firstCommand.resolve();
    await tick();
    assert.equal(responses.length, readOnlyMethods.length + 2);
    assert.ok(order.indexOf("cmd-1") < order.indexOf("cmd-2"));
  } finally {
    firstCommand.resolve();
    abort.abort();
    await connection.waitForClose();
    input.destroy();
    output.destroy();
  }
});
