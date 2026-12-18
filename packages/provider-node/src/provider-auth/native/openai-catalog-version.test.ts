import assert from "node:assert/strict";
import test from "node:test";
import { defaultLocalIO } from "./local-io.js";
import { codexCatalogVersion } from "./codex-catalog-version.js";
import { OpenAIAuthDriver } from "./openai.js";

test("Codex model catalog uses the reviewed client version consistently with request headers", async () => {
  const requests: Request[] = [];
  const driver = new OpenAIAuthDriver(
    "codex",
    async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json({
        models: [
          {
            slug: "fixture-new-model",
            display_name: "Fixture model",
            context_window: 200000,
            max_output_tokens: 16000,
          },
        ],
      });
    },
    {
      ...defaultLocalIO,
      run: async () => "",
      environment: { PATH: "/fixture/bin" },
      platform: "linux",
      read: async () => JSON.stringify({ name: "@openai/codex", version: "0.201.3" }),
    },
  );
  try {
    const models = await driver.models({
      read: async () => ({ type: "oauth", access: "fixture", expires: Date.now() + 3600000 }),
      write: async () => assert.fail("catalog must not write credentials"),
    });
    assert.ok(models.some((model) => model.id === "fixture-new-model"));
    const request = requests[0]!;
    assert.equal(new URL(request.url).searchParams.get("client_version"), "0.201.3");
    assert.equal(request.headers.get("version"), "0.201.3");
    assert.match(
      request.headers.get("user-agent") ?? "",
      /^codex_cli_rs\/0\.201\.3 \(Linux Unknown; [^)]+\) xterm-256color$/,
    );
  } finally {
    await driver.dispose();
  }
});

test("Codex keeps the reviewed protocol when a stable CLI is unavailable", async () => {
  for (const pkg of [
    {},
    { name: "@openai/codex", version: "0.101.1" },
    { name: "@openai/codex", version: "0.176.1" },
    { name: "@openai/codex", version: "not-a-version" },
    { name: "other", version: "1.0.0" },
  ]) {
    assert.equal(
      await codexCatalogVersion({
        ...defaultLocalIO,
        run: async () => "",
        environment: { PATH: "/fixture/bin" },
        platform: "linux",
        read: async () => JSON.stringify(pkg),
      }),
      "0.177.0",
    );
  }
});

test("Codex reads a standalone CLI version without a shell on Windows, Linux and macOS", async () => {
  for (const platform of ["win32", "linux", "darwin"] as const) {
    const actual = await codexCatalogVersion({
      ...defaultLocalIO,
      platform,
      environment: { PATH: platform === "win32" ? "C:/fixture/bin" : "/fixture/bin" },
      isExecutable: async () => true,
      read: async () => assert.fail("standalone"),
      run: async (command, args, signal) => {
        assert.equal(
          command.replaceAll("\\", "/"),
          platform === "win32" ? "C:/fixture/bin/codex.exe" : "/fixture/bin/codex",
        );
        assert.deepEqual(args, ["--version"]);
        assert.ok(signal);
        return "codex-cli 0.207.1\n";
      },
    });
    assert.equal(actual, "0.207.1");
  }
});
