import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, symlink, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { buildNodeReplHostBundle } from "./build.mjs";
const run = promisify(execFile);
test(
  "node_repl bundles leave Koffi native loading to the staged runtime",
  { timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "lcode-native-bundle-"));
    t.after(async () => {
      const target = resolve(dir);
      assert.ok(
        target.startsWith(resolve(tmpdir()) + sep) && target.includes("lcode-native-bundle-"),
      );
      await rm(target, { recursive: true, force: true });
    });
    const outfile = join(dir, "server.js");
    await buildNodeReplHostBundle({ outfile });
    const sources = await Promise.all(
      ["server", "executor", "executor-worker"].map((name) =>
        readFile(join(dir, name + ".js"), "utf8"),
      ),
    );
    for (const source of sources)
      assert.doesNotMatch(
        source,
        /koffi[\\/]build[\\/][^"'\s]+\.node/u,
        "platform binaries must not be embedded in JS",
      );
    // 当前入口可能 tree-shake 掉 Job Object；强制有原生调用的夹具仍使用同一生产构建器，防止漏测 external 边界。
    const fixtureRoot = join(dir, "fixture");
    await mkdir(join(fixtureRoot, "src"), { recursive: true });
    const nativeEntry = `export async function pid(){const {default:koffi}=await import("koffi");const lib=koffi.load(process.platform==="win32"?"kernel32.dll":process.platform==="darwin"?"/usr/lib/libSystem.B.dylib":"libc.so.6");return lib.func(process.platform==="win32"?"uint32_t GetCurrentProcessId(void)":"int getpid(void)")();}`;
    for (const name of ["server", "executor", "executor-worker"])
      await writeFile(join(fixtureRoot, "src", name + ".ts"), nativeEntry);
    const fixtureOut = join(dir, "native", "server.js");
    await buildNodeReplHostBundle({ packageRoot: fixtureRoot, outfile: fixtureOut });
    for (const name of ["server", "executor", "executor-worker"]) {
      const source = await readFile(join(dir, "native", name + ".js"), "utf8");
      assert.match(source, /import\("koffi"\)/u);
      assert.doesNotMatch(source, /koffi[\\/]build[\\/]/u);
    }
    await writeFile(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    await mkdir(join(dir, "node_modules"));
    const require = createRequire(import.meta.url),
      nativeRoot = dirname(require.resolve("koffi"));
    await symlink(
      nativeRoot,
      join(dir, "node_modules", "koffi"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const probe = join(dir, "probe.mjs");
    await writeFile(
      probe,
      `import assert from "node:assert/strict";
    await import(${JSON.stringify(pathToFileURL(outfile).href)});
    const fixture=await import(${JSON.stringify(pathToFileURL(fixtureOut).href)});
    assert.equal(await fixture.pid(),process.pid);process.stdout.write("native-runtime-ok");`,
    );
    const result = await run(process.execPath, [probe], { timeout: 30000, windowsHide: true });
    assert.match(result.stdout, /native-runtime-ok/u);
  },
);
