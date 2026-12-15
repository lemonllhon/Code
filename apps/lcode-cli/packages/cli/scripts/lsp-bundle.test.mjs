import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { build } from "esbuild";
import { createCjsModuleLocationPlugin } from "./search-worker-bundle.mjs";

for (const entry of ["src/lsp/discovery.ts", "dist/lsp/discovery.js"]) {
  test(`LSP locates resources relative to the CJS bundle or ESM module: ${entry}`, async () => {
    const compile = (format) =>
      build({
        entryPoints: [resolve(import.meta.dirname, "../../adapters", entry)],
        format,
        platform: "node",
        target: "node24",
        plugins: [createCjsModuleLocationPlugin()],
        logLevel: "silent",
        write: false,
      });
    const cjs = await compile("cjs");
    assert.deepEqual(cjs.warnings, []);
    assert.match(cjs.outputFiles[0].text, /\b__dirname\b/);
    assert.doesNotMatch(cjs.outputFiles[0].text, /cli\/dist|import_meta/);
    const esm = await compile("esm");
    assert.match(esm.outputFiles[0].text, /import\.meta\./);
    assert.match(esm.outputFiles[0].text, /cli\/dist/);
  });
}

test("status command reads only target LSP settings without disclosing server commands", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-status-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const dir = join(root, ".lcode", "cli");
  await mkdir(dir, { recursive: true });
  const check = (path) =>
    promisify(execFile)(
      process.execPath,
      [resolve(import.meta.dirname, "../dist/lcode.cjs"), "--lsp-status", path],
      { cwd: root, timeout: 12000, env: { ...process.env, LCODE_DATA_BASE_DIR: root } },
    );
  await assert.rejects(check("."));
  const lsp = { enabled: true, trustedRoots: [root] };
  await writeFile(join(dir, "config.json"), JSON.stringify({ lsp }));
  const status = JSON.parse((await check(root)).stdout);
  assert.equal(status.enabled, true);
  assert.equal(status.trusted, true);
  assert.equal(status.source, "automatic");
  assert.ok(status.servers.some((item) => item.id === "typescript" && item.status === "available"));
  assert.ok(status.servers.some((item) => item.id === "react" && item.status === "available"));
  for (const id of ["json", "css", "toml", "tailwind", "markdown", "bash"]) {
    assert.ok(
      status.servers.some((item) => item.id === id && item.status === "available"),
      id,
    );
  }
  assert.ok(status.servers.some((item) => item.id === "dart" && item.packInstalled !== undefined));
  const servers = [
    {
      id: "fake",
      command: process.execPath,
      args: ["not-for-ui"],
      extensions: { ".ts": "typescript" },
    },
  ];
  await writeFile(join(dir, "config.json"), JSON.stringify({ lsp: { ...lsp, servers } }));
  const { stdout } = await check(root);
  assert.equal(JSON.parse(stdout).source, "explicit");
  assert.doesNotMatch(stdout, /not-for-ui|"command"/);
});

test(
  "built app-server loads offline language assets, invalidates writes and releases its owner",
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-lsp-bundle-"));
    const config = join(root, ".lcode", "cli");
    await mkdir(config, { recursive: true });
    await writeFile(
      join(config, "config.json"),
      JSON.stringify({ lsp: { enabled: true, trustedRoots: [root] } }),
    );
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );
    await writeFile(join(root, "lib.ts"), "export const value = 123;");
    await writeFile(join(root, "use.ts"), "import {value} from './lib';\nconst item = value;");
    await writeFile(join(root, "lib.py"), "def source() -> int: return 123");
    await writeFile(join(root, "use.py"), "from lib import source\nitem = source()");
    const child = spawn(
      process.execPath,
      [resolve(import.meta.dirname, "../dist/lcode.cjs"), "app-server", "--stdio"],
      { cwd: root, windowsHide: true, env: { ...process.env, LCODE_DATA_BASE_DIR: root } },
    );
    const exit = once(child, "exit");
    t.after(async () => {
      child.stdin.end();
      if (child.exitCode === null) child.kill();
      await exit;
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const ownerId = "offline-bundle";
    async function call(port, method, ...args) {
      const id = crypto.randomUUID();
      child.stdin.write(
        JSON.stringify({
          id,
          method: "project/native",
          params: {
            workspace: { workspacePath: root, workspaceKey: root },
            request: {
              routeToken: "fixture",
              callId: id,
              ownerId,
              operation: { port, method, args },
            },
          },
        }) + "\n",
      );
      for (;;) {
        const line = await lines.next();
        assert.ok(!line.done, "Agent exited before replying");
        const message = JSON.parse(line.value);
        if (message.id !== id) continue;
        assert.equal(message.error, undefined, JSON.stringify(message.error));
        assert.ok(!message.result?.$nativeFailure, JSON.stringify(message.result));
        return message.result;
      }
    }
    const advertised = await call("lsp", "capabilities");
    assert.equal(advertised.supportsAgentQueries, undefined);
    const negotiated = await call("lsp", "capabilities", {
      negotiate: true,
      acceptAgentQueries: true,
    });
    assert.equal(negotiated.supportsAgentQueries, true);
    assert.ok(
      advertised.extensions.includes(".ts") &&
        advertised.extensions.includes(".tsx") &&
        advertised.extensions.includes(".jsx") &&
        advertised.extensions.includes(".py"),
    );
    for (const extension of [".php", ".cpp", ".vue"])
      assert.ok(advertised.extensions.includes(extension), extension);
    assert.ok(!advertised.extensions.includes(".cs") && !advertised.extensions.includes(".java"));
    const hover = (filePath, line, character) =>
      call("lsp", "query", { operation: "hover", filePath, position: { line, character } });
    const legacy = await hover("use.ts", 1, 6);
    assert.match(legacy.hover.text, /123/);
    assert.ok(!("sourceHash" in legacy));
    const revisioned = await call("lsp", "query", {
      operation: "hover",
      filePath: "use.ts",
      position: { line: 1, character: 6 },
      includeSourceHash: true,
    });
    assert.match(revisioned.sourceHash, /^[a-f0-9]{64}$/);
    const saveEnabled = (enabled) =>
      writeFile(
        join(config, "config.json"),
        JSON.stringify({ lsp: { enabled, trustedRoots: [root] } }),
      );
    await saveEnabled(false);
    assert.deepEqual((await call("lsp", "capabilities")).extensions, []);
    await saveEnabled(true);
    assert.ok((await call("lsp", "capabilities")).extensions.includes(".ts"));
    const impact = await call("lsp", "query", {
      operation: "impact",
      filePath: "lib.ts",
      position: { line: 0, character: 14 },
    });
    assert.ok(impact.locations.some((item) => item.file_path === "use.ts"));
    const rename = await call("lsp", "query", {
      operation: "previewRename",
      filePath: "lib.ts",
      position: { line: 0, character: 14 },
      query: "answer",
    });
    assert.equal(rename.status, "ok");
    assert.equal(rename.preview.files.length, 2);
    assert.match(rename.preview.patch, /item = answer/);
    assert.match((await hover("use.ts", 1, 6)).hover.text, /123/);
    const inspect = () =>
      call("lsp", "query", {
        operation: "diagnostics",
        filePath: "lib.ts",
        position: { line: 0, character: 0 },
      });
    await call("filesystem", "writeTextFile", {
      path: join(root, "lib.ts"),
      content: "export const value: string = 123;",
    });
    const broken = await inspect();
    assert.ok(broken.diagnostics.some((item) => item.code === "2322"));
    await call("filesystem", "writeTextFile", {
      path: join(root, "lib.ts"),
      content: "export const value = 456;",
    });
    assert.match((await hover("use.ts", 1, 6)).hover.text, /456/);
    const clean = await inspect();
    assert.deepEqual(clean.diagnostics, []);
    assert.equal(clean.status, "empty");
    assert.notEqual(broken.sourceHash, clean.sourceHash);
    await writeFile(join(root, "lib.ts"), "export const value = 789;");
    const externalTs = await hover("use.ts", 1, 6);
    assert.match((await hover("use.py", 1, 0)).hover.text, /int/);
    await writeFile(join(root, "lib.py"), "def source() -> str: return 'new'");
    const externalPy = await hover("use.py", 1, 0);
    assert.match(externalTs.hover.text, /789/);
    assert.match(externalPy.hover.text, /str/);
    await writeFile(
      join(root, "reader.py"),
      "from typing import Protocol\nclass Reader(Protocol):\n    def read(self) -> str: ...\n",
    );
    await writeFile(
      join(root, "concrete.py"),
      "from reader import Reader\nclass Local(Reader):\n    def read(self) -> str: return 'local'\n",
    );
    const implementations = await call("lsp", "query", {
      operation: "goToImplementation",
      filePath: "reader.py",
      position: { line: 2, character: 8 },
    });
    assert.deepEqual(
      implementations.locations.map((item) => [item.file_path, item.range.start]),
      [["concrete.py", { line: 3, character: 9 }]],
    );
    await call("execution", "close");
    child.stdin.end();
    assert.equal((await exit)[0], 0);
  },
);
