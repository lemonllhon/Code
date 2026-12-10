import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderAccounts } from "./providerAccounts.js";
import { authorizationFailureMessage } from "./providerAccountStorage.js";
import { prepareProviderAuthorizationInputs } from "./providerAccountAuthorizationInputs.js";
import { createAuthDriver } from "@lcode/provider-node";
for (const phase of ["factory", "authorize"] as const)
  test("PC-03 initial " + phase + " failure returns a retained safe diagnostic", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "auth-start-diagnostic-"));
    const owner = new ProviderAccounts({
      lockPath: join(dir, "accounts"),
      channels: [{ id: "fixture", name: "Fixture" }],
      credentials: {
        load: async () => null,
        save: async () => assert.fail("must not save"),
        delete: async () => {},
      },
      factory: async () => {
        if (phase === "factory") throw new DOMException("private-code-token", "TimeoutError");
        return {
          methods: async () => [{ id: "login", label: "Login", type: "oauth" as const }],
          authorize: async () => {
            throw new DOMException("private-code-token", "TimeoutError");
          },
          models: async () => [],
          fetch: async () => new Response(),
        };
      },
    });
    t.after(async () => {
      await owner.dispose();
      await rm(dir, { recursive: true, force: true });
    });
    const view = await owner.startAuthorization({ channelId: "fixture", methodId: "login" });
    assert.equal(view.status, "failed");
    assert.equal(view.diagnostic?.code, "timeout");
    assert.equal(view.diagnostic?.phase, "preparing");
    assert.equal(view.diagnostic?.credentialsSaved, false);
    assert.deepEqual(await owner.getAuthorization(view.attemptId), view);
    assert.deepEqual(await owner.cancelAuthorization(view.attemptId), view);
    assert.ok(!JSON.stringify(view).includes("private-code-token"));
  });

for (const channel of ["grok", "claude"])
  for (const stage of ["factory", "authorize"])
    test(`${channel} ${stage} CLI prerequisite failure retains its specific safe terminal result`, async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "auth-cli-prerequisite-"));
      const error = new Error(
        channel === "grok"
          ? "install Grok Build first: fixture-private-command"
          : "Claude Code CLI is required; fixture-private-path",
      );
      const owner = new ProviderAccounts({
        lockPath: join(dir, "accounts"),
        channels: [{ id: channel, name: channel }],
        credentials: {
          load: async () => null,
          save: async () => assert.fail("must not save"),
          delete: async () => {},
        },
        factory: async () => {
          if (stage === "factory") throw error;
          return {
            methods: async () => [{ id: "login", label: "Login", type: "oauth" as const }],
            authorize: async () => {
              throw error;
            },
            models: async () => [],
            fetch: async () => new Response(),
          };
        },
      });
      t.after(async () => {
        await owner.dispose();
        await rm(dir, { recursive: true, force: true });
      });
      const view = await owner.startAuthorization({ channelId: channel, methodId: "login" });
      assert.equal(view.status, "failed");
      assert.equal(
        view.error,
        channel === "grok" ? "OAUTH_GROK_CLI_REQUIRED" : "OAUTH_CLAUDE_CLI_REQUIRED",
      );
      assert.equal(view.diagnostic?.code, "dependency");
      assert.equal(view.diagnostic?.phase, "preparing");
      assert.equal(view.diagnostic?.retryable, false);
      assert.equal(view.diagnostic?.credentialsSaved, false);
      assert.deepEqual(await owner.getAuthorization(view.attemptId), view);
      assert.ok(!JSON.stringify(view).includes("fixture-private"));
    });

test("a vendor refusal mentioning installation does not become a missing CLI", () => {
  assert.equal(
    authorizationFailureMessage(
      Object.assign(new Error("Grok rejected access; install another credential"), { status: 403 }),
    ),
    "OAUTH_AUTHORIZATION_FAILED",
  );
});

test("Host accepts actual Kiro personal methods and optional enterprise region", async () => {
  const driver = await createAuthDriver("kiro");
  try {
    const method = (await driver.methods())[0]!;
    for (const loginMethod of ["builderid", "portal"])
      assert.deepEqual(prepareProviderAuthorizationInputs(method, { loginMethod }), {
        loginMethod,
      });
    assert.doesNotThrow(() =>
      prepareProviderAuthorizationInputs(method, {
        loginMethod: "enterprise",
        startUrl: "https://d-fixture.awsapps.com/start",
        region: "",
      }),
    );
    assert.throws(
      () => prepareProviderAuthorizationInputs(method, { loginMethod: "enterprise" }),
      /Start URL/,
    );
  } finally {
    await driver.dispose?.();
  }
});
