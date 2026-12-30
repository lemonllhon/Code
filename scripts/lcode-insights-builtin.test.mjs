import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isReservedLCodeSlashCommandName } from "../apps/lcode-cli/packages/bootstrap/src/slash-command-surface.ts";
import { fileURLToPath } from "node:url";
import { resolveLCodePlugins } from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import { createNodeCustomCommandAdapter } from "../apps/lcode-cli/packages/adapters/src/commands/index.ts";
import { normalizeUsage } from "../apps/lcode-cli/packages/adapters/src/model/runner-normalization.ts";
import {
  collectSeaOfficialPluginAssets,
  seaOfficialPluginAssetPrefix,
} from "../apps/lcode-cli/packages/cli/scripts/sea-official-plugin-assets.mjs";

test("insights is loaded by the original command adapter and all offline scripts ship in SEA", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-insights-builtin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plugins = resolveLCodePlugins({
    workingDirectory: root,
    userConfigPath: join(root, "config.json"),
    pluginStorageRoot: join(root, "plugins"),
    env: {},
  });
  const command = await createNodeCustomCommandAdapter({ includeLcodeCommands: false }).loadCommand(
    { name: "insights", roots: plugins.commandRoots, workingDirectory: root },
  );
  assert.deepEqual(command.metadata.skills, ["lemon-workflow:verifiable-delivery"]);
  for (const name of ["verify", "prototype", "benchmark", "recall", "catchup", "reframe"]) {
    const entry = await createNodeCustomCommandAdapter({ includeLcodeCommands: false }).loadCommand(
      { name, roots: plugins.commandRoots, workingDirectory: root },
    );
    assert.equal(isReservedLCodeSlashCommandName(name), false, name);
    assert.equal(entry.metadata.name, name);
    assert.deepEqual(
      entry.metadata.skills,
      ["verify", "prototype", "benchmark"].includes(name)
        ? ["lemon-workflow:verifiable-delivery"]
        : [],
    );
    assert.equal(entry.metadata.model, undefined);
  }
  const { manifest, assets } = await collectSeaOfficialPluginAssets({
    root: fileURLToPath(new URL("../apps/lcode-cli", import.meta.url)),
    stagingDirectory: join(root, "sea"),
  });
  const plugin = manifest.plugins.find((entry) => entry.name === "lemon-workflow");
  assert.equal(plugin?.version, "0.2.0");
  for (const path of [
    "commands/insights.md",
    "skills/verifiable-delivery/SKILL.md",
    "scripts/lcode-insights.mjs",
    "scripts/insight-evaluation.mjs",
    "scripts/insight-evidence.mjs",
  ])
    assert.ok(
      plugin.files.some((file) => file.path === path),
      path,
    );
  const standalone = join(root, "standalone");
  await mkdir(standalone);
  for (const name of ["lcode-insights.mjs", "insight-evaluation.mjs", "insight-evidence.mjs"])
    await copyFile(
      assets[
        `${seaOfficialPluginAssetPrefix}lcode-plugins-official/lemon-workflow/0.2.0/scripts/${name}`
      ],
      join(standalone, name),
    );
  await writeFile(join(root, "result.txt"), "verified fixture bytes");
  await writeFile(
    join(root, "input.json"),
    JSON.stringify({ traceId: "fixture-trace", files: ["result.txt"] }),
  );
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(standalone, "lcode-insights.mjs"), "evidence", "input.json"],
    { cwd: root, windowsHide: true },
  );
  const evidence = JSON.parse(stdout);
  assert.equal(evidence.files[0].path, "result.txt");
  assert.equal(evidence.files[0].bytes, 22);
  assert.match(evidence.files[0].sha256, /^[a-f0-9]{64}$/);
  const usage = normalizeUsage({
    inputTokens: 100,
    outputTokens: 50,
    inputTokenDetails: { noCacheTokens: 70, cacheReadTokens: 20, cacheWriteTokens: 10 },
    outputTokenDetails: { textTokens: 10, reasoningTokens: 40 },
  });
  await writeFile(
    join(root, "cost.json"),
    JSON.stringify({
      timezone: "UTC",
      prices: [
        {
          providerId: "fixture",
          modelId: "fixture",
          currency: "USD",
          input: 1,
          output: 2,
          cacheWrite: 3,
          cacheRead: 0.5,
        },
      ],
      attempts: [
        {
          id: "physical",
          providerId: "fixture",
          modelId: "fixture",
          status: "completed",
          startedAt: 0,
          usageKnown: true,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheCreationInputTokens: usage.cacheWriteTokens,
          cacheReadInputTokens: usage.cacheReadTokens,
          reasoningTokens: usage.reasoningTokens,
        },
      ],
    }),
  );
  const cost = await promisify(execFile)(
    process.execPath,
    [join(standalone, "lcode-insights.mjs"), "cost", "cost.json"],
    { cwd: root, windowsHide: true },
  );
  assert.equal(
    JSON.parse(cost.stdout).currencies.USD,
    0.00021,
    "canonical SDK input already includes cache; SEA estimates must not charge it twice",
  );
});
