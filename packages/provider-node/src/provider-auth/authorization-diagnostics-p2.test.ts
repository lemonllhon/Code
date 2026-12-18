import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { readAuthorizationDiagnostic } from "./authorization-diagnostics.js";
import { authorizeClaude } from "./native/claude-auth.js";
import type { ClaudeSpawner } from "./native/claude-process.js";

test("X05 authorization diagnostics classify proxy and socket close messages as retryable network failures", () => {
  for (const message of [
    "Login failed: Socket is closed",
    "Couldn't log in: The socket connection was closed unexpectedly",
    "Proxy connection ended before receiving CONNECT response",
    "Couldn't log in: proxy refused the connection",
  ]) {
    const diagnostic = readAuthorizationDiagnostic(new Error(message), "exchange", false);
    assert.deepEqual(diagnostic, {
      phase: "exchange",
      code: "network",
      credentialsSaved: false,
      retryable: true,
    });
  }
});

test("X05 authorizeClaude attaches safe network diagnostic on stderr Socket is closed without leaking stderr", async () => {
  const spawn: ClaudeSpawner = async () => {
    const child = new EventEmitter() as Awaited<ReturnType<ClaudeSpawner>>;
    const stderr = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = stderr;
    child.stdin = new PassThrough();
    child.kill = () => true;
    setImmediate(() => {
      stderr.write("Login failed: Socket is closed http://secret-proxy:7890\n");
      child.emit("close", 1);
    });
    return child;
  };
  await assert.rejects(authorizeClaude(new AbortController().signal, spawn), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message.includes("secret-proxy"), false);
    const diagnostic = readAuthorizationDiagnostic(error, "waiting", false);
    assert.deepEqual(diagnostic, {
      phase: "exchange",
      code: "network",
      retryable: true,
      credentialsSaved: false,
    });
    return true;
  });
});
