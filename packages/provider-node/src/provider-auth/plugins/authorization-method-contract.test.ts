import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createPluginAuthFixtureDriver } from "../plugins.js";

for (const channel of ["trae-cn", "trae-global"])
  test(`${channel} enterprise authorization uses its own console and keeps method zero`, async (t) => {
    const driver = createPluginAuthFixtureDriver(channel, "http://127.0.0.1:1")!;
    t.after(() => driver.dispose?.());
    const methods = await driver.methods();
    assert.deepEqual(
      methods.map((m) => m.id),
      ["0", "1"],
    );
    assert.match(methods[1]!.label, /enterprise/);
    const challenge = await driver.authorize("1", {}, AbortSignal.timeout(10000));
    assert.ok(new URL(challenge.url!).hostname.startsWith("console.enterprise.trae."));
    await driver.dispose?.();
  });

test("actual Kiro Worker exposes enterprise-only fields and optional default region", async () => {
  const driver = createPluginAuthFixtureDriver("kiro", "http://127.0.0.1:1")!;
  try {
    const method = (await driver.methods())[0]!;
    const start = method.fields!.find((f) => f.key === "startUrl")!;
    const region = method.fields!.find((f) => f.key === "region")!;
    assert.deepEqual(start.condition, { key: "loginMethod", value: "enterprise" });
    assert.deepEqual(region.condition, start.condition);
    assert.equal(region.optional, true);
  } finally {
    await driver.dispose?.();
  }
});

test("Kiro still rejects an invalid nonempty enterprise region before network IO", async () => {
  const driver = createPluginAuthFixtureDriver("kiro", "http://127.0.0.1:1")!;
  try {
    await assert.rejects(
      driver.authorize(
        "0",
        {
          loginMethod: "enterprise",
          startUrl: "https://d-fixture.awsapps.com/start",
          region: "invalid/region",
        },
        AbortSignal.timeout(5000),
      ),
      /valid AWS region/,
    );
  } finally {
    await driver.dispose?.();
  }
});

for (const loginMethod of ["portal", "builderid", "enterprise"])
  test(`actual Kiro ${loginMethod} starts with minimum applicable inputs and cancels its listener`, async (t) => {
    const registrations: unknown[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      registrations.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ clientId: "fixture-client", clientSecret: "fixture-secret" }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const driver = createPluginAuthFixtureDriver(
      "kiro",
      "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    )!;
    t.after(async () => {
      await driver.dispose?.();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    });
    const challenge = await driver.authorize(
      "0",
      {
        loginMethod,
        ...(loginMethod === "enterprise"
          ? { startUrl: "https://d-fixture.awsapps.com/start", region: "" }
          : {}),
      },
      AbortSignal.timeout(10000),
    );
    assert.ok(challenge.url);
    assert.equal(
      new URL(challenge.url!).hostname,
      loginMethod === "portal" ? "app.kiro.dev" : "oidc.us-east-1.amazonaws.com",
    );
    assert.equal(registrations.length, loginMethod === "portal" ? 0 : 1);
    await driver.dispose?.();
  });
