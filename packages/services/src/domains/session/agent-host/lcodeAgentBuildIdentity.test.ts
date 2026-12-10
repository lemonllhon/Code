import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import {
  buildAgentCompileCacheEnv,
  LCODE_AGENT_COMPILE_CACHE_INJECTED_ENV,
  readAgentEntrySha256,
  resetAgentEntrySha256CacheForTest,
} from "./lcodeAgentBuildIdentity.js";

test("agent identity hashes the observed bundle bytes and invalidates cache on content or mtime change", async () => {
  resetAgentEntrySha256CacheForTest();
  const directory = await mkdtemp(join(tmpdir(), "lcode-entry-identity-"));
  try {
    const bundlePath = join(directory, "lcode.cjs");
    await writeFile(bundlePath, "fixture");
    const expectedFirst = createHash("sha256").update("fixture").digest("hex");
    assert.equal(
      await readAgentEntrySha256({ cwd: directory, args: ["lcode.cjs"] }),
      expectedFirst,
    );
    // 二次调用命中 stat 缓存，结果保持一致。
    assert.equal(
      await readAgentEntrySha256({ cwd: directory, args: ["lcode.cjs"] }),
      expectedFirst,
    );

    // 文件内容变更（即使大小相同但 mtime 更新）必须自动失效缓存并重算摘要。
    await writeFile(bundlePath, "changed");
    const future = new Date(Date.now() + 5_000);
    await utimes(bundlePath, future, future);
    const expectedSecond = createHash("sha256").update("changed").digest("hex");
    assert.equal(
      await readAgentEntrySha256({ cwd: directory, args: ["lcode.cjs"] }),
      expectedSecond,
    );

    assert.equal(await readAgentEntrySha256({ args: ["unknown.cjs"] }), undefined);
    assert.equal(await readAgentEntrySha256({ args: [] }), undefined);
  } finally {
    resetAgentEntrySha256CacheForTest();
    await rm(directory, { recursive: true, force: true });
  }
});

test("buildAgentCompileCacheEnv injects NODE_COMPILE_CACHE only for non-bytecode lcode.cjs without explicit overrides", () => {
  assert.deepEqual(
    buildAgentCompileCacheEnv(
      { args: ["D:/LCode/resources/glm/lcode.cjs", "app-server"] },
      {},
      "C:/Users/demo/.lcode/v2/cache/agent-compile-cache",
    ),
    {
      NODE_COMPILE_CACHE: "C:/Users/demo/.lcode/v2/cache/agent-compile-cache",
      [LCODE_AGENT_COMPILE_CACHE_INJECTED_ENV]: "1",
    },
  );
  // bytecode 入口不需要额外 V8 compile cache。
  assert.deepEqual(
    buildAgentCompileCacheEnv(
      { args: ["D:/LCode/resources/glm/lcode.bytecode.cjs", "app-server"] },
      {},
      "C:/cache",
    ),
    {},
  );
  // 用户已显式设置或禁用 compile cache 时保持原配置。
  assert.deepEqual(
    buildAgentCompileCacheEnv(
      { args: ["lcode.cjs"] },
      { NODE_COMPILE_CACHE: "C:/custom-cache" },
      "C:/cache",
    ),
    {},
  );
  assert.deepEqual(
    buildAgentCompileCacheEnv(
      { args: ["lcode.cjs"] },
      { NODE_DISABLE_COMPILE_CACHE: "1" },
      "C:/cache",
    ),
    {},
  );
});
