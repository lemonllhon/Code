import assert from "node:assert/strict";
import test from "node:test";
import {
  bashCommandOutcomeForLog,
  formatBashModelContent,
  formatPersistedBashModelContent,
} from "./bash-model-content.js";
import { createGitToolEntry } from "./git.js";

test("Bash log fields distinguish command status, provider errors and background delivery", () => {
  assert.deepEqual(
    bashCommandOutcomeForLog({ status: "failed", exitCode: 1, stderr: "private stdout" }),
    {
      commandStatus: "failed",
      exitCode: 1,
      commandResultIsError: true,
    },
  );
  assert.deepEqual(
    bashCommandOutcomeForLog({
      status: "failed",
      exitCode: 1,
      returnCodeInterpretation: "No matches found",
    }),
    {
      commandStatus: "failed",
      exitCode: 1,
      commandResultIsError: false,
    },
  );
  assert.deepEqual(bashCommandOutcomeForLog({ status: "backgrounded" }), {
    commandStatus: "backgrounded",
    commandResultIsError: false,
  });
  assert.deepEqual(
    bashCommandOutcomeForLog({
      status: "spawn_error",
      stderr: "Working directory does not exist: /missing",
      returnCodeInterpretation: "Command failed to start",
    }),
    {
      commandStatus: "spawn_error",
      commandResultIsError: true,
    },
  );
  const spawnErrText = String(
    formatBashModelContent({
      stdout: "",
      stderr: "Working directory does not exist: /missing",
      status: "spawn_error",
      interrupted: false,
      isImage: false,
      noOutputExpected: false,
      returnCodeInterpretation: "Command failed to start",
    }),
  );
  assert.match(spawnErrText, /^Command failed to start\nWorking directory does not exist/u);
  assert.doesNotMatch(spawnErrText, /Exit code undefined/u);
});

const output = {
  stdout: "",
  stderr: "",
  status: "completed",
  exitCode: 0,
  interrupted: false,
  isImage: false,
  noOutputExpected: false,
  persistedOutputPath: "/fixture/output.log",
};

test("persisting complete small stdout or stderr does not imply oversized output", () => {
  for (const result of [
    { ...output, stdout: "up to date\n", persistedOutputSize: 11 },
    {
      ...output,
      stderr: "remote rejected the update",
      status: "failed",
      exitCode: 128,
      persistedOutputSize: 26,
    },
    { ...output, stdout: "ok", stderr: "warning", persistedOutputSize: 9 },
  ]) {
    const formatted = String(createGitToolEntry().formatModelContent!(result));
    assert.doesNotMatch(formatted, /Output too large|<persisted-output>|Preview/);
    if (result.stdout) assert.ok(formatted.includes(result.stdout.trim()));
    if (result.stderr) assert.ok(formatted.includes(result.stderr));
    assert.ok(formatted.includes(`Git exit code: ${result.exitCode}`));
  }
});

test("only actually truncated stdout uses the bounded archived preview", () => {
  const text = String(
    formatBashModelContent({
      ...output,
      stdout: "x".repeat(5000),
      stdoutTruncated: true,
      stdoutBytes: 50000,
      persistedOutputSize: 50000,
      stderr: "separate failure evidence",
    }),
  );
  assert.match(text, /Output too large/);
  assert.ok(text.length < 2600);
  assert.match(text, /separate failure evidence/);
  assert.match(text, /\/fixture\/output.log/);
});

test("serializer persistence bounds large failure stderr and preserves a reference to all error evidence", () => {
  const result = {
    ...output,
    status: "failed",
    exitCode: 128,
    stderr: "failure\n".repeat(10000) + "tail evidence",
  };
  const formatted = String(formatBashModelContent(result));
  const preview = String(
    formatPersistedBashModelContent({
      content: formatted,
      output: result,
      persistedPath: "/fixture/full-error.log",
      originalBytes: formatted.length,
    }),
  );
  assert.ok(preview.length < 2500);
  assert.match(preview, /Exit code 128/);
  assert.match(preview, /\/fixture\/full-error.log/);
  assert.doesNotMatch(preview, /tail evidence/);
});
