import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  ProviderConfigMap,
  ProviderRegistryService,
  MutableAccountProviderConfigSource,
  createAccountProviderConfigSnapshot,
  createFailClosedAccountProviderConfigSnapshot,
  type ProviderConfigSnapshot,
} from "@lcode/provider";
import { NodeLCodeBuiltinProviderConfigSource } from "./lcode-builtin-provider-config-source.js";
import { NodeProviderRegistryRuntime } from "./provider-registry-runtime.js";

const REPO_BUILTIN_PATH = resolve(
  import.meta.dirname,
  "../../../apps/lcode-cli/packages/cli/dist/provider/lcode-builtin.json",
);

test("NodeLCodeBuiltinProviderConfigSource reuses stat-validated snapshot cache and invalidates on file change", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-builtin-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const builtinPath = join(dir, "lcode-builtin.json");
  await copyFile(REPO_BUILTIN_PATH, builtinPath);

  const source = new NodeLCodeBuiltinProviderConfigSource({
    bundledFilePath: builtinPath,
    activeFilePath: builtinPath,
    watch: false,
  });
  t.after(() => source.dispose());

  const first = await source.read();
  const second = await source.read();
  assert.strictEqual(second, first, "unchanged file must return the cached immutable snapshot");

  // 修改文件 revision 后，stat 签名变化必须自动失效缓存并读取新版本。
  const raw = JSON.parse(await readFile(builtinPath, "utf8")) as { revision: number };
  raw.revision += 1;
  await writeFile(builtinPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
  const third = await source.read();
  assert.notEqual(third.revision, first.revision);
});

test("ProviderRegistryService.start reuses preloaded initialConfig without extra configSource.read()", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-reg-single-read-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const builtinPath = join(dir, "lcode-builtin.json");
  const personalPath = join(dir, "provider_config.json");
  await copyFile(REPO_BUILTIN_PATH, builtinPath);
  const seedRuntime = new NodeProviderRegistryRuntime({
    lcodeBuiltinFilePath: builtinPath,
    personalFilePath: personalPath,
    watch: false,
    personalPollingIntervalMs: false,
  });
  await seedRuntime.personalRepository.update((current) => ({
    ...current,
    defaultModelSelection: { providerId: "builtin-test", modelId: "model-test" },
  }));
  seedRuntime.dispose();

  const runtime = new NodeProviderRegistryRuntime({
    lcodeBuiltinFilePath: builtinPath,
    personalFilePath: personalPath,
    watch: false,
    personalPollingIntervalMs: false,
  });
  t.after(() => runtime.dispose());
  await runtime.start();
  const snapshot = runtime.registryService.getSnapshot();
  assert.ok(snapshot);
  assert.deepEqual(snapshot.config.personalDefaultModelSelection, {
    providerId: "builtin-test",
    modelId: "model-test",
  });

  // 直接验证 ProviderRegistryService.start({ initialConfig }) 首轮零额外 configSource.read()。
  let configReads = 0;
  const initialConfig: ProviderConfigSnapshot = snapshot.config;
  const accountSource = new MutableAccountProviderConfigSource();
  accountSource.replace(createFailClosedAccountProviderConfigSnapshot(initialConfig), "init");
  const service = new ProviderRegistryService({
    configSource: {
      read: async () => {
        configReads += 1;
        return initialConfig;
      },
      onDidChange: () => () => {},
    },
    accountSource,
  });
  t.after(() => service.dispose());
  await service.start({ initialConfig });
  assert.equal(configReads, 0, "initial start with preloaded config must not re-read configSource");

  // 后续显式 refresh 仍正常读取 configSource。
  accountSource.replace(
    createAccountProviderConfigSnapshot(
      initialConfig.lcodeBuiltinRevision,
      ProviderConfigMap.empty(),
    ),
    "explicit-update",
  );
  await service.refresh("explicit");
  assert.ok(configReads >= 1);
});
