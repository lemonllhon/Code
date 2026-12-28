import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { builtinSlashCommandDescription, parseLCodeMemoryCommand } from "@lcode/shared";
import {
  invalidateProtocolSlashCommandsCache,
  listProtocolSlashCommands,
} from "./slash-commands.js";

async function writeCustomCommand(dir: string, name: string, description: string): Promise<void> {
  const commandsDir = join(dir, ".lcode", "commands");
  await mkdir(commandsDir, { recursive: true });
  await writeFile(
    join(commandsDir, `${name}.md`),
    `---\ndescription: ${description}\n---\nRun ${name}\n`,
    "utf8",
  );
}

test("the app catalog offers joint learning once, between learn and memory", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-slash-learn-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const catalog = await listProtocolSlashCommands({
    workingDirectory: dir,
    homeDirectory: dir,
    skipUserConfig: true,
    cacheTtlMs: 0,
    dynamicWorkflowEnabled: false,
  });
  const names = catalog.map((item) => item.name);
  const index = names.indexOf("learn");
  assert.deepEqual(names.slice(index, index + 3), ["learn", "learn --memory", "memory"]);
  const presets = catalog.filter((item) => item.name === "learn --memory");
  assert.equal(presets.length, 1);
  const preset = presets[0]!;
  assert.equal(preset.source, "builtin");
  assert.equal(preset.inputHint, "/learn --memory [topic]");
  assert.equal(builtinSlashCommandDescription(preset.name, "en-US"), preset.description);
  assert.match(builtinSlashCommandDescription(preset.name, "zh-CN")!, /项目规则和记忆/);
  assert.deepEqual(parseLCodeMemoryCommand(`/${preset.name} 发布流程`), {
    kind: "learn",
    focus: "发布流程",
  });
});

test("listProtocolSlashCommands caches within TTL, isolates copies, bypasses on cacheTtlMs=0/env, and refreshes after invalidation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-slash-cache-"));
  try {
    invalidateProtocolSlashCommandsCache();
    await writeCustomCommand(dir, "alpha", "Alpha command");

    const first = await listProtocolSlashCommands({
      workingDirectory: dir,
      homeDirectory: dir,
      skipUserConfig: true,
      cacheTtlMs: 5_000,
    });
    assert.ok(first.some((c) => c.name === "alpha" && c.source === "custom"));

    // Mutating returned array/entry must not poison cached snapshot.
    first[0]!.description = "MUTATED";
    first.push({
      name: "injected",
      description: "injected",
      inputHint: "/injected",
      source: "custom",
    });

    // Add a second command file on disk within TTL: cached call still sees previous snapshot.
    await writeCustomCommand(dir, "beta", "Beta command");
    const second = await listProtocolSlashCommands({
      workingDirectory: dir,
      homeDirectory: dir,
      skipUserConfig: true,
      cacheTtlMs: 5_000,
    });
    assert.ok(!second.some((c) => c.name === "injected"));
    assert.notEqual(second[0]!.description, "MUTATED");
    assert.ok(!second.some((c) => c.name === "beta"), "expected TTL cache hit before invalidation");

    // Passing process.env directly (as server-operations does) still hits the TTL cache.
    const withProcessEnv = await listProtocolSlashCommands({
      workingDirectory: dir,
      homeDirectory: dir,
      skipUserConfig: true,
      env: process.env,
      cacheTtlMs: 5_000,
    });
    assert.ok(!withProcessEnv.some((c) => c.name === "beta"), "expected process.env to hit cache");

    // Explicit cacheTtlMs=0 bypasses cache and sees new command immediately.
    const bypassed = await listProtocolSlashCommands({
      workingDirectory: dir,
      homeDirectory: dir,
      skipUserConfig: true,
      cacheTtlMs: 0,
    });
    assert.ok(bypassed.some((c) => c.name === "beta"));

    // Explicit custom env also bypasses cache for multi-env isolation.
    const withEnv = await listProtocolSlashCommands({
      workingDirectory: dir,
      homeDirectory: dir,
      skipUserConfig: true,
      env: { ...process.env },
    });
    assert.ok(withEnv.some((c) => c.name === "beta"));

    // Explicit invalidation refreshes cached view immediately.
    invalidateProtocolSlashCommandsCache(dir);
    const refreshed = await listProtocolSlashCommands({
      workingDirectory: dir,
      homeDirectory: dir,
      skipUserConfig: true,
      cacheTtlMs: 5_000,
    });
    assert.ok(refreshed.some((c) => c.name === "beta"));

    // Concurrent calls coalesce cleanly without failing.
    invalidateProtocolSlashCommandsCache(dir);
    const [c1, c2] = await Promise.all([
      listProtocolSlashCommands({
        workingDirectory: dir,
        homeDirectory: dir,
        skipUserConfig: true,
        cacheTtlMs: 5_000,
      }),
      listProtocolSlashCommands({
        workingDirectory: dir,
        homeDirectory: dir,
        skipUserConfig: true,
        cacheTtlMs: 5_000,
      }),
    ]);
    assert.deepEqual(c1, c2);
    assert.notEqual(c1, c2);
  } finally {
    invalidateProtocolSlashCommandsCache(dir);
    await rm(dir, { recursive: true, force: true });
  }
});
