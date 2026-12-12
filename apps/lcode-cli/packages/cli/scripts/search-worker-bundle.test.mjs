import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { resolveBuildExternal } from "./build.mjs";
import { buildSearchWorkerSource, createCjsModuleLocationPlugin } from "./search-worker-bundle.mjs";

const exec = promisify(execFile);
const cliDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(cliDirectory, "../../../..");

test("standalone search uses packaged Worker and absolute native resources outside node_modules", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "lcode-search-bundle-"));
  t.after(async () => {
    assert.ok(relative(tmpdir(), temporary).startsWith("lcode-search-bundle-"));
    await rm(temporary, { recursive: true, force: true });
  });
  const cwd = join(temporary, "项目 Space [repo]");
  await mkdir(cwd);
  for (const directory of [".git", "node_modules", "dist", "nested"])
    await mkdir(join(cwd, directory));
  await writeFile(join(cwd, ".gitignore"), "node_modules/\ndist/\n");
  await writeFile(join(cwd, ".ignore"), "*.generated.ts\n");
  await writeFile(join(cwd, "nested", ".ignore"), "*.ts\n!keep.ts\n");
  const included = ["source.ts", ".hidden.ts", "nested/keep.ts"];
  const excluded = [
    "node_modules/dependency.ts",
    "dist/build.ts",
    "output.generated.ts",
    "nested/skip.ts",
    ".git/internal.ts",
  ];
  for (const file of [...included, ...excluded]) await writeFile(join(cwd, file), "needle\n");
  const source = await buildSearchWorkerSource(cliDirectory);
  assert.ok(source.length > 100_000, "WASM must be embedded, not imported from the user's project");
  const engineBuild = await build({
    entryPoints: [resolve(cliDirectory, "../adapters/src/fs/ripgrep-worker.ts")],
    outfile: join(temporary, "engine.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    logLevel: "silent",
    // 真实 CLI 由运行时装载平台原生扩展。测试打包也需要应用相同规则。
    external: resolveBuildExternal(),
    define: { __LCODE_SEARCH_WORKER_SOURCE__: JSON.stringify(source) },
    plugins: [createCjsModuleLocationPlugin()],
  });
  assert.deepEqual(
    engineBuild.warnings,
    [],
    "search CJS compilation must not warn about import.meta",
  );
  const driver = join(temporary, "driver.cjs");
  await writeFile(
    driver,
    `const {runBundledRipgrep,setRipgrepTimeoutMsForTests}=require('./engine.cjs');
    if(process.argv[4]) setRipgrepTimeoutMsForTests(Number(process.argv[4]));
    let ticks=0; const timer=setInterval(()=>ticks++,5);
    runBundledRipgrep(JSON.parse(process.argv[2]),{'.':process.cwd()},{forceWorker:process.argv[3]==='worker'})
      .then(result=>{clearInterval(timer);process.stdout.write(JSON.stringify({result,ticks}));})
      .catch(error=>{clearInterval(timer);console.error(error);process.exitCode=1;});`,
  );
  const native = join(
    repo,
    "packages/desktop/bundled-tools",
    `${process.platform}-${process.arch}`,
    "ripgrep",
    process.platform === "win32" ? "rg.exe" : "rg",
  );
  const unusableNative = join(temporary, "not-an-executable");
  await writeFile(unusableNative, "fixture resource is not executable");
  let nativeAvailable = true;
  try {
    await access(native);
    await exec(native, ["--version"], { windowsHide: true, timeout: 5_000 });
  } catch {
    nativeAvailable = false;
  }
  const paths = [
    { name: "self-contained Worker", binary: "", mode: "worker" },
    {
      name: "missing native falls back to packaged Worker",
      binary: join(temporary, "missing-rg"),
      mode: "auto",
    },
    { name: "unusable native falls back to packaged Worker", binary: unusableNative, mode: "auto" },
    ...(nativeAvailable
      ? [{ name: `${process.platform} native rg`, binary: native, mode: "auto" }]
      : []),
  ];
  async function run(args, path) {
    const { stdout } = await exec(
      process.execPath,
      [driver, JSON.stringify(args), path.mode, String(path.timeout ?? "")],
      {
        cwd,
        env: { ...process.env, LCODE_RG_BINARY: path.binary },
        maxBuffer: 12 * 1024 * 1024,
        timeout: 30_000,
      },
    );
    return JSON.parse(stdout);
  }
  for (const path of paths)
    await t.test(path.name, async () => {
      const { result, ticks } = await run(
        [
          "--no-config",
          "--hidden",
          "--glob",
          "!**/.git/**",
          "--with-filename",
          "-c",
          "-e",
          "needle",
          "--",
          ".",
        ],
        path,
      );
      assert.equal(result.code, 0);
      assert.equal(result.incompleteReason, undefined);
      assert.deepEqual(
        result.stdout
          .trim()
          .split(/\r?\n/u)
          .map((line) => line.replace(/:1$/u, "").replaceAll("\\", "/").replace(/^\.\//u, ""))
          .sort(),
        [...included].sort(),
      );
      if (path.mode === "worker")
        assert.ok(ticks > 0, "main event loop must stay responsive while WASM executes");
      const glob = await run(
        [
          "--no-config",
          "--files",
          "--hidden",
          "--glob",
          "**/*.ts",
          "--glob",
          "!**/.git/**",
          "--",
          ".",
        ],
        path,
      );
      // rg 的显式 glob 会覆盖文件级 ignore，但不穿透已忽略的目录；保持原生语义。
      assert.deepEqual(
        glob.result.stdout
          .trim()
          .split(/\r?\n/u)
          .map((line) => line.replaceAll("\\", "/").replace(/^\.\//u, ""))
          .sort(),
        [...included, "output.generated.ts", "nested/skip.ts"].sort(),
      );
      const type = await run(
        [
          "--no-config",
          "--files",
          "--hidden",
          "--type-add",
          "lcodefilter:*.ts",
          "--type",
          "lcodefilter",
          "--glob",
          "!**/.git/**",
          "--",
          ".",
        ],
        path,
      );
      assert.deepEqual(
        type.result.stdout
          .trim()
          .split(/\r?\n/u)
          .map((line) => line.replaceAll("\\", "/").replace(/^\.\//u, ""))
          .sort(),
        [...included].sort(),
      );
    });
  await t.test("bounded output retains only complete records", async () => {
    await writeFile(join(cwd, "volume.txt"), "needle\n".repeat(45_000));
    await writeFile(join(cwd, "long-line.txt"), "needle" + "x".repeat(5 * 1024 * 1024) + "\n");
    for (const file of ["volume.txt", "long-line.txt"])
      for (const path of [paths[0], ...(nativeAvailable ? [paths.at(-1)] : [])]) {
        const { result } = await run(["--json", "-e", "needle", "--", file], path);
        assert.equal(result.incompleteReason, "output_limit");
        assert.ok(Buffer.byteLength(result.stdout) <= 4 * 1024 * 1024);
        assert.ok(result.stdout.endsWith("\n"));
        for (const line of result.stdout.trim().split("\n"))
          assert.doesNotThrow(() => JSON.parse(line));
      }
  });
  if (nativeAvailable)
    await t.test("native deadline closes the child and reports an incomplete search", async () => {
      const { result } = await run(["--version"], { ...paths.at(-1), timeout: 0 });
      assert.equal(result.incompleteReason, "timeout");
    });
});

test("CJS adaptation does not rewrite unrelated module locations or hide warnings", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "lcode-search-url-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const entry = join(temporary, "unrelated.mjs");
  await writeFile(
    entry,
    "export const moduleUrl = import.meta.url; export const dir = import.meta.dirname;",
  );
  const compile = (format) =>
    build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      format,
      platform: "node",
      logLevel: "silent",
      plugins: [createCjsModuleLocationPlugin()],
    });
  const result = await compile("esm");
  assert.match(result.outputFiles[0].text, /import\.meta\.url/);
  assert.match(result.outputFiles[0].text, /import\.meta\.dirname/);
  const cjs = await compile("cjs");
  assert.deepEqual(
    cjs.warnings.map(({ id }) => id),
    ["empty-import-meta", "empty-import-meta"],
  );
});
