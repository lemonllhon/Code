import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import type { FileSystemPort, ContextSourcePort } from "@lcode/contracts";
import { estimateMessageTokens } from "../../compact/manual.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { ensureContextInitialized } from "./context.js";
import { executeTurnCommand } from "./turn.js";

function fixture(initial: string) {
  const cwd = resolve("memory-policy-fixture");
  const source = { index: initial, personal: "PERSONAL_V1", reads: 0 };
  const bytes: number[] = [];
  const instructions = () => {
    source.reads++;
    if (!source.personal) return undefined;
    const rule = {
      scope: "user" as const,
      filePath: resolve(cwd, "personal/AGENTS.md"),
      fileName: "AGENTS.md",
      content: source.personal,
      bytesRead: source.personal.length,
      sizeBytes: source.personal.length,
      truncated: false,
    };
    return { ...rule, sources: [rule] };
  };
  const contextSourcePort: ContextSourcePort = {
    resolveContextSources: async () => ({
      workingDirectory: cwd,
      envInfo: {
        cwd,
        osVersion: "fixture",
        platform: "fixture",
        shell: "fixture",
        nodeVersion: "fixture",
      },
      userInstructions: instructions(),
      diagnostics: [],
    }),
    readPersonalInstructions: async () => instructions(),
    inspectDirectoryInstructions: async ({ directory }) => ({ directory, status: "missing" }),
  };
  const fileSystemPort = {
    readTextFile: async ({ maxBytes }: { maxBytes?: number }) => {
      const data = Buffer.from(source.index);
      const prefix = data.subarray(0, maxBytes);
      bytes.push(prefix.length);
      return {
        content: prefix.toString(),
        bytesRead: prefix.length,
        sizeBytes: data.length,
        truncated: prefix.length < data.length,
      };
    },
  } as FileSystemPort;
  const { runtime, model } = createMockRuntime(
    { workingDirectory: cwd, userInstructions: { workingDirectory: cwd } },
    undefined,
    undefined,
    { contextSourcePort, fileSystemPort },
  );
  runtime.ensureContextInitialized = ensureContextInitialized;
  runtime.loadProjectMemoryRoot = async () => resolve(cwd, "memory");
  return { runtime, model, source, bytes };
}

test("new user input refreshes visible policy and caps output from the updated index", async () => {
  const { runtime, model, source } = fixture("First index");
  model.properties.contextWindow = 14500;
  model.optionSpecs.maxOutputTokens.max = 8000;
  const seen: Array<{ text: string; cap: number; estimate: number }> = [];
  model.streamText = async function* (request) {
    const estimate = estimateMessageTokens(request.messages);
    seen.push({
      text: JSON.stringify(request.messages),
      cap: request.options?.maxOutputTokens ?? 0,
      estimate,
    });
    source.personal = "PERSONAL_V2";
    yield { type: "text_start", id: "out" };
    yield { type: "text_delta", id: "out", text: "part" };
    yield { type: "text_end", id: "out" };
    yield {
      type: "finish",
      finishReason: seen.length === 1 ? "length" : "stop",
      usage: { inputTokens: estimate, outputTokens: 2 },
    };
  };
  await executeTurnCommand.call(runtime, "first task", undefined);
  assert.equal(source.reads, 1);
  assert.ok(
    seen
      .slice(0, 2)
      .every((x) => x.text.includes("PERSONAL_V1") && !x.text.includes("PERSONAL_V2")),
  );
  source.index = "UPDATED_INDEX " + "index detail ".repeat(1850).trimEnd();
  await executeTurnCommand.call(runtime, "next task", undefined);
  assert.equal(source.reads, 2);
  const last = seen.at(-1)!;
  assert.ok(last.text.includes(source.index));
  assert.match(last.text, /PERSONAL_V2/u);
  assert.doesNotMatch(last.text, /PERSONAL_V1/u);
  assert.ok(last.cap > 0 && last.cap < 8000);
  assert.equal(last.cap, 14500 - last.estimate - 1000);
  source.personal = "";
  source.index = "";
  await executeTurnCommand.call(runtime, "third task", undefined);
  assert.doesNotMatch(seen.at(-1)!.text, /UPDATED_INDEX|PERSONAL_V[12]/u);
});

test("cold and warm input read identical bounded index views with one truncation notice", async () => {
  const { runtime, model, bytes } = fixture(("x".repeat(99) + "\n").repeat(10000));
  const warnings: string[][] = [];
  model.streamText = async function* (request) {
    const text = JSON.stringify(request.messages);
    warnings.push(text.match(/MEMORY.md was partially loaded/g) ?? []);
    assert.doesNotMatch(text, /MEMORY.md is \d+ lines/u);
    yield { type: "text_delta", text: "ok" };
    yield { type: "finish", finishReason: "stop", usage: {} };
  };
  for (const input of ["first", "second"]) await executeTurnCommand.call(runtime, input, undefined);
  assert.deepEqual(bytes, [65536, 65536]);
  assert.deepEqual(
    warnings.map((items) => items.length),
    [1, 1],
  );
  assert.equal(runtime.readFileState.size, 0);
});

test("legacy instruction source diagnostics retain the last good rules until a successful refresh", async () => {
  const { runtime, source } = fixture("");
  await executeTurnCommand.call(runtime, "first task", undefined);
  const port = runtime.contextSourcePort!;
  const original = port.resolveContextSources.bind(port);
  port.readPersonalInstructions = undefined;
  port.inspectDirectoryInstructions = undefined;
  source.personal = "";
  port.resolveContextSources = async (...args) => ({
    ...(await original(...args)),
    diagnostics: [{ code: "user_instructions_read_failed", message: "temporary" }],
  });
  await executeTurnCommand.call(runtime, "unavailable", undefined);
  assert.match(runtime.contextSourceSnapshot?.userInstructions?.content ?? "", /PERSONAL_V1/u);
  port.resolveContextSources = original;
  await executeTurnCommand.call(runtime, "removed", undefined);
  assert.equal(runtime.contextSourceSnapshot?.userInstructions, undefined);
});
