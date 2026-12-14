import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { resolveBuildAliases } from "../apps/lcode-cli/packages/cli/scripts/build.mjs";

test("CLI build resolves policy, privacy and directory instruction public subpaths instead of appending to index.ts", async () => {
  const result = await build({
    stdin: {
      contents:
        'export { resolveProviderExecutionPolicy } from "@lcode/shared/provider-execution-policy"; export { escapePrivacyLiteral } from "@lcode/shared/privacy-rules"; export { DIRECTORY_INSTRUCTIONS_DEFERRED } from "@lcode/shared/instruction-file-contract";',
      resolveDir: process.cwd(),
    },
    alias: resolveBuildAliases(),
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  const contract = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  );
  assert.equal(contract.DIRECTORY_INSTRUCTIONS_DEFERRED, "directory_instructions_deferred");
  assert.equal(typeof contract.resolveProviderExecutionPolicy, "function");
  assert.equal(contract.escapePrivacyLiteral("a.b"), "a\\.b");
});

const requireFromCli = createRequire(
  new URL("../apps/lcode-cli/packages/cli/scripts/build.mjs", import.meta.url),
);
const { build } = requireFromCli("esbuild");

test("Desktop Agent CJS build resolves and executes the public OAuth identity contract from the CLI cwd", async () => {
  const cliDirectory = fileURLToPath(new URL("../apps/lcode-cli/packages/cli/", import.meta.url));
  const result = await build({
    absWorkingDir: cliDirectory,
    stdin: {
      contents:
        'export { normalizeProviderAuthChannelId, normalizeOAuthProviderId } from "@lcode/shared/provider-auth-identity";',
      resolveDir: cliDirectory,
    },
    alias: resolveBuildAliases(),
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    minify: true,
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const module = { exports: {} };
  new Function("module", "exports", "require", result.outputFiles[0].text)(
    module,
    module.exports,
    requireFromCli,
  );
  const contract = module.exports;
  assert.equal(contract.normalizeProviderAuthChannelId("agy-cli"), "antigravity-cli");
  assert.equal(contract.normalizeProviderAuthChannelId("antigravity-cli"), "antigravity-cli");
  assert.equal(contract.normalizeProviderAuthChannelId("antigravity"), "antigravity");
  assert.equal(contract.normalizeOAuthProviderId("oauth:agy-cli"), "oauth:antigravity-cli");
  assert.equal(contract.normalizeOAuthProviderId("oauth:antigravity"), "oauth:antigravity");
  const inputs = Object.keys(result.metafile.inputs).map((input) => input.replaceAll("\\", "/"));
  assert.ok(
    inputs.some((input) =>
      input.endsWith("shared/src/domains/providers/provider-auth-identity.ts"),
    ),
  );
  assert.ok(inputs.every((input) => !input.endsWith("shared/src/index.ts")));
});

test("Agent bundle resolves the public provider routing subpath and executes its schema", async () => {
  const result = await build({
    stdin: {
      contents: 'export { providerRoutingPolicySchema } from "@lcode/shared/provider-routing";',
    },
    alias: resolveBuildAliases(),
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const contract = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  );
  const schema = contract.providerRoutingPolicySchema;
  assert.equal(schema.safeParse({ version: 1, strategy: "reliable-first" }).success, true);
  assert.equal(schema.safeParse({ version: 1, strategy: "unknown" }).success, false);
  assert.equal(
    schema.safeParse({ version: 1, strategy: "primary-backup", order: ["same", "same"] }).success,
    false,
  );
  assert.ok(
    Object.keys(result.metafile.inputs).every((input) => !input.endsWith("shared/src/index.ts")),
    "routing contract must keep its public subpath instead of importing the shared root",
  );
});

test("Agent build resolves and executes the public network proxy contract", async () => {
  const result = await build({
    stdin: {
      contents:
        'export { isNetworkProxyUrl, proxyProfilesSchema } from "@lcode/shared/network-proxy";',
    },
    alias: resolveBuildAliases(),
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  const contract = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  );
  assert.equal(contract.isNetworkProxyUrl("socks5://test-user:test-pass@127.0.0.1:1080"), true);
  assert.equal(contract.isNetworkProxyUrl("ftp://127.0.0.1:1080"), false);
  assert.equal(
    contract.proxyProfilesSchema.safeParse([
      { id: "test-proxy", name: "Test", httpProxy: "https://127.0.0.1:8443" },
    ]).success,
    true,
  );
});

test("Agent CJS build executes the public provider network lifecycle contract", async () => {
  const result = await build({
    stdin: {
      contents: 'export { createProviderNetworkTransport } from "@lcode/provider-node/network";',
    },
    alias: resolveBuildAliases(),
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    external: ["undici", "socks"],
    logLevel: "silent",
  });
  const module = { exports: {} };
  new Function("module", "exports", "require", result.outputFiles[0].text)(
    module,
    module.exports,
    requireFromCli,
  );
  const transport = module.exports.createProviderNetworkTransport(
    async () => ({ forceDirect: true }),
    {
      fetch: async () => new Response("synthetic"),
    },
  );
  assert.equal(await (await transport.fetch("https://example.test")).text(), "synthetic");
  assert.equal(transport.activeRequestCount, 0);
  await transport.disposeAndWait();
  await assert.rejects(transport.fetch("https://example.test"), /disposed/);
});

test("Agent bundle resolves the public model catalog subpath and rejects invalid billing", async () => {
  const result = await build({
    stdin: {
      contents:
        'export { modelBillingSchema, currentModelBilling } from "@lcode/shared/model-catalog";',
    },
    alias: resolveBuildAliases(),
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  const contract = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  );
  assert.equal(
    contract.modelBillingSchema.safeParse({ kind: "multiplier", multiplier: -1 }).success,
    false,
  );
  assert.deepEqual(
    contract.currentModelBilling({
      kind: "multiplier",
      multiplier: 0,
      free: true,
      originalMultiplier: 0.71,
      validUntil: "2020-01-01T00:00:00Z",
    }),
    { kind: "multiplier", multiplier: 0.71 },
  );
});

test("resolveBuildAliases dynamically covers all shared, provider-node and core subpath exports before root aliases", async () => {
  const aliases = resolveBuildAliases();
  const keys = Object.keys(aliases);
  const sharedRootIndex = keys.indexOf("@lcode/shared");
  const coreRootIndex = keys.indexOf("@lcode/core");
  assert.ok(sharedRootIndex > 0, "@lcode/shared root alias must exist after subpath aliases");
  assert.ok(coreRootIndex > 0, "@lcode/core root alias must exist after subpath aliases");
  assert.equal(
    "@lcode/provider-node" in aliases,
    false,
    "provider-node root keeps native resolution",
  );

  const checkManifest = async (relativeManifestPath, rootIndex, checkFileExists) => {
    const manifest = JSON.parse(
      await readFile(new URL(relativeManifestPath, import.meta.url), "utf8"),
    );
    for (const key of Object.keys(manifest.exports ?? {})) {
      if (key === "." || !key.startsWith("./") || key.includes("*")) continue;
      const aliasKey = `${manifest.name}/${key.slice(2)}`;
      const index = keys.indexOf(aliasKey);
      assert.ok(index >= 0, `missing alias for ${aliasKey}`);
      if (rootIndex >= 0) {
        assert.ok(index < rootIndex, `${aliasKey} must appear before ${manifest.name} root alias`);
      }
      if (checkFileExists) {
        await access(aliases[aliasKey]);
      }
    }
  };

  await checkManifest("../packages/shared/package.json", sharedRootIndex, true);
  await checkManifest("../packages/provider-node/package.json", -1, true);
  await checkManifest("../apps/lcode-cli/packages/core/package.json", coreRootIndex, false);
});

test("Desktop Agent CJS build resolves @lcode/shared/specialist-role-presets without pulling in shared root", async () => {
  const cliDirectory = fileURLToPath(new URL("../apps/lcode-cli/packages/cli/", import.meta.url));
  const result = await build({
    absWorkingDir: cliDirectory,
    stdin: {
      contents:
        'export { ALL_BUILT_IN_SUBAGENT_NAMES, SPECIALIST_ROLE_PRESETS, isCoreBuiltInSubagentName } from "@lcode/shared/specialist-role-presets";',
      resolveDir: cliDirectory,
    },
    alias: resolveBuildAliases(),
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    minify: true,
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const module = { exports: {} };
  new Function("module", "exports", "require", result.outputFiles[0].text)(
    module,
    module.exports,
    requireFromCli,
  );
  const contract = module.exports;
  assert.ok(
    Array.isArray(contract.SPECIALIST_ROLE_PRESETS) &&
      contract.SPECIALIST_ROLE_PRESETS.length >= 10,
  );
  assert.ok(Array.isArray(contract.ALL_BUILT_IN_SUBAGENT_NAMES));
  assert.equal(typeof contract.isCoreBuiltInSubagentName, "function");
  const inputs = Object.keys(result.metafile.inputs).map((input) => input.replaceAll("\\", "/"));
  assert.ok(
    inputs.some((input) =>
      input.endsWith("shared/src/domains/extensions/specialist-role-presets.ts"),
    ),
  );
  assert.ok(inputs.every((input) => !input.endsWith("shared/src/index.ts")));
});
