import assert from "node:assert/strict";
import test from "node:test";
import { AuthAuthorizationTracker } from "../authorization-tracker.js";
import { readAuthorizationDiagnostic } from "../authorization-diagnostics.js";

test("CLI prerequisites override legacy unknown diagnostics without exposing commands or causes", () => {
  for (const error of [
    new Error("install Grok Build first: fixture-private-command"),
    new Error("Claude Code CLI is required; fixture-private-path"),
    Object.assign(new Error("wrapper"), {
      diagnostic: { phase: "exchange", code: "unknown", credentialsSaved: false },
      cause: { code: "OAUTH_GROK_CLI_REQUIRED", message: "fixture-private" },
    }),
  ]) {
    assert.deepEqual(readAuthorizationDiagnostic(error, "exchange"), {
      phase: "preparing",
      code: "dependency",
      credentialsSaved: false,
      retryable: false,
    });
    assert.deepEqual(readAuthorizationDiagnostic(error, "post-login", true), {
      phase: "post-login",
      code: "dependency",
      credentialsSaved: true,
      retryable: false,
    });
  }
  assert.equal(
    readAuthorizationDiagnostic(
      Object.assign(new Error("Grok refused; install another credential"), { status: 403 }),
      "identity",
    ).code,
    "rejected",
  );
  assert.equal(
    readAuthorizationDiagnostic(
      Object.assign(new DOMException("cancelled", "AbortError"), {
        cause: { code: "OAUTH_GROK_CLI_REQUIRED" },
      }),
      "exchange",
    ).code,
    "cancelled",
  );
});
test("PC-03 native exchange keeps the observed HTTP refusal when a driver raises a generic failure", async () => {
  const tracker = new AuthAuthorizationTracker();
  const request = tracker.fetch(
    async () => new Response("fixture-private-response", { status: 403 }),
  );
  const challenge = await tracker.authorize(async () => ({
    method: "auto",
    complete: async () => {
      await request("https://login.example.test/oauth/token");
      throw new Error("fixture-private-error");
    },
  }));
  await assert.rejects(challenge.complete(), (error) => {
    const diagnostic = readAuthorizationDiagnostic(error, "exchange");
    assert.equal(diagnostic.status, 403);
    assert.equal(diagnostic.code, "rejected");
    assert.equal(diagnostic.phase, "exchange");
    assert.ok(!JSON.stringify(diagnostic).includes("private"));
    return true;
  });
});
