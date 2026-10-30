import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { build as esbuild } from "esbuild";
import { build as tsup } from "tsup";
import desktopConfigs from "../packages/desktop/tsup.config.ts";
import serverConfig from "../packages/server/tsup.config.ts";
import cliConfig from "../packages/lcode-server-cli/tsup.config.ts";
import { createNodeBuiltinBundleGuard } from "./node-builtin-bundle-guard.mjs";

const root = resolve(import.meta.dirname, "..");
const run = promisify(execFile);

test("prefix-only builtins are rejected if rewritten as packages", async () => {
  await assert.rejects(
    esbuild({
      stdin: { contents: 'export {isSea} from "sea";' },
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      external: ["sea"],
      logLevel: "silent",
      plugins: [createNodeBuiltinBundleGuard()],
    }),
    /prefix lost.*sea/,
  );
});

for (const [name, config, cwd] of [
  ...desktopConfigs.map((config) => [config.name, config, resolve(root, "packages/desktop")]),
  ["http-server", serverConfig, resolve(root, "packages/server")],
  ["server-cli", cliConfig, resolve(root, "packages/lcode-server-cli")],
]) {
  test(`actual ${name} configuration preserves prefixed builtins and loads shared utilities`, async (t) => {
    await mkdir(join(root, "node_modules/.cache"), { recursive: true });
    const temporary = await mkdtemp(join(root, "node_modules/.cache/lcode-builtin-"));
    t.after(() => rm(temporary, { recursive: true, force: true }));
    const entry = join(temporary, "entry.ts");
    await writeFile(
      entry,
      `export {createBoundedWorker} from ${JSON.stringify(resolve(root, "packages/shared/src/node.ts"))};\nexport {isSea} from 'node:sea';`,
    );
    // 只使用真实编译配置构建最小入口，不执行 Main/Host、Server 监听或 onSuccess。
    await tsup({
      ...config,
      config: false,
      cwd,
      ...(config.tsconfig ? { tsconfig: resolve(cwd, config.tsconfig) } : {}),
      entry: { probe: entry },
      outDir: temporary,
      watch: false,
      clean: false,
      dts: false,
      splitting: false,
      onSuccess: undefined,
      silent: true,
    });
    const output = (await readdir(temporary)).find((file) => /^probe\.(?:js|mjs|cjs)$/.test(file));
    assert.ok(output);
    await writeFile(join(temporary, "package.json"), '{"type":"module"}');
    const artifact = join(temporary, output);
    const code = output.endsWith(".cjs")
      ? `const m=require(${JSON.stringify(artifact)});process.stdout.write(typeof m.createBoundedWorker);`
      : `const m=await import(${JSON.stringify(pathToFileURL(artifact).href)});process.stdout.write(typeof m.createBoundedWorker);`;
    const result = await run(
      process.execPath,
      ["--input-type", output.endsWith(".cjs") ? "commonjs" : "module", "-e", code],
      { cwd: temporary, timeout: 10_000 },
    );
    assert.equal(result.stdout, "function");
    assert.equal(
      (await readdir(temporary)).some((file) => file.startsWith("metafile")),
      false,
    );
  });
}

test("actual preload entries retain the Electron-only sandbox dependency boundary", async (t) => {
  const cwd = resolve(root, "packages/desktop");
  const config = desktopConfigs.find((entry) => entry.name === "preload");
  assert.ok(config);
  await mkdir(join(root, "node_modules/.cache"), { recursive: true });
  const temporary = await mkdtemp(join(root, "node_modules/.cache/lcode-preload-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  await tsup({
    ...config,
    config: false,
    tsconfig: resolve(cwd, config.tsconfig ?? "tsconfig.json"),
    entry: Object.fromEntries(
      Object.entries(config.entry).map(([name, path]) => [name, resolve(cwd, path)]),
    ),
    outDir: temporary,
    clean: false,
    watch: false,
    dts: false,
    onSuccess: undefined,
    metafile: true,
    silent: true,
    esbuildOptions(options, context) {
      config.esbuildOptions?.(options, context);
      options.absWorkingDir = cwd;
    },
  });
  const metadata = (await readdir(temporary)).filter((file) => file.startsWith("metafile"));
  assert.ok(metadata.length > 0);
  for (const file of metadata) {
    const graph = JSON.parse(await readFile(join(temporary, file), "utf8"));
    for (const output of Object.values(graph.outputs)) {
      assert.deepEqual(
        output.imports.filter((dependency) => dependency.path !== "electron"),
        [],
      );
    }
  }
});
