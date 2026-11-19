import assert from "node:assert/strict";
import test from "node:test";
import type { TraceContext } from "@lcode/contracts";
import { bashToolEntry } from "../handlers/bash.js";
import { resolveModelOutputEntry } from "./call-result-policy.js";
import { serializeOutput } from "./result-serialization.js";
import type { ToolExecutorDeps } from "./types.js";

const output = {
  status: "completed",
  exitCode: 0,
  stdout: `setup\n${"check progress\n".repeat(350)}Passed 30 checks with 0 warnings and 0 errors\n`,
  stderr: "",
  interrupted: false,
  isImage: false,
  noOutputExpected: false,
};
const trace = {
  traceId: "fixture-trace",
  sessionId: "fixture-session",
  turnId: "fixture-turn",
} as TraceContext;
const invocation = { command: "pnpm --dir apps/example typecheck" };

async function serialize(artifactStore?: ToolExecutorDeps["artifactStore"]) {
  const entry = resolveModelOutputEntry(bashToolEntry, output, invocation);
  return serializeOutput(
    { artifactStore } as ToolExecutorDeps,
    output,
    entry,
    trace,
    "fixture-call",
    new AbortController().signal,
  );
}

test("successful static verification archives complete output and sends the final summary", async () => {
  let saved: string | undefined;
  const artifactStore = {
    async writeToolResultArtifact(input: { content: string }) {
      saved = input.content;
      return { path: "/fixture/verification.log", uri: "lcode-artifact://fixture/verification" };
    },
  } as ToolExecutorDeps["artifactStore"];
  const result = await serialize(artifactStore);
  assert.equal(saved, output.stdout.trimEnd());
  assert.ok(result.truncated);
  assert.match(result.content, /Exit code 0/);
  assert.match(result.content, /Passed 30 checks/);
  assert.match(result.content, /\/fixture\/verification\.log/);
  assert.ok(result.returnedBytes < result.originalBytes / 2);
});

test("missing or rejecting artifact storage preserves the full verification result", async () => {
  const failingStore = {
    async writeToolResultArtifact() {
      throw new Error("fixture persistence failure");
    },
  } as ToolExecutorDeps["artifactStore"];
  for (const store of [undefined, failingStore]) {
    const result = await serialize(store);
    assert.equal(result.content, output.stdout.trimEnd());
    assert.equal(result.truncated, false);
  }
});

test("failures, warnings, data reads, and compound or indirect commands use existing output semantics", () => {
  for (const [result, command] of [
    [{ ...output, status: "failed", exitCode: 1 }, invocation.command],
    [{ ...output, stderr: "diagnostic" }, invocation.command],
    [{ ...output, stdout: output.stdout + "WARN: unexpected" }, invocation.command],
    [{ ...output, stdout: output.stdout + "Found 2 warnings" }, invocation.command],
    [{ ...output, stdoutTruncated: true }, invocation.command],
    [{ ...output, isImage: true }, invocation.command],
    [output, "pnpm typecheck; Get-Content app.log"],
    [output, "pnpm typecheck && git diff"],
    [output, "git diff"],
    [output, "pnpm build"],
    [output, "pnpm typecheck --fix"],
  ] as const) {
    assert.equal(resolveModelOutputEntry(bashToolEntry, result, { command }), bashToolEntry);
  }
});
