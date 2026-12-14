import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { childEnvironment } from "./server.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

const run = promisify(execFile);
const source = (type: "int" | "string") => `package foo\n\nvar Value ${type}\n`;
const vendorFile = "vendor/example.test/foo/value.go";
const mismatch = /cannot use foo\.Value.*string.*as int/;

async function fixture(t: TestContext, library: string, version = "1.22") {
  const server = (await bundledServers(process.env)).find((entry) => entry.id === "gopls");
  if (!server) {
    t.skip("Missing bundled gopls or Go toolchain");
    return;
  }
  const root = await mkdtemp(join(tmpdir(), "lcode-go-deps-"));
  const manager = createLspManager([server], undefined, () => false);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });
  const app = join(root, "app");
  const dep = join(app, library);
  const local = join(dep, "value.go");
  const manifest = join(app, "go.mod");
  const mod = `module example.test/app

go ${version}

require example.test/foo v0.0.0
replace example.test/foo => ./${library}
`;
  await mkdir(dep, { recursive: true });
  await writeFile(manifest, mod);
  await writeFile(join(dep, "go.mod"), `module example.test/foo\n\ngo ${version}\n`);
  await writeFile(
    join(app, "app.go"),
    'package app\n\nimport "example.test/foo"\n\nvar Check int = foo.Value\n',
  );
  const work = () => writeFile(join(root, "go.work"), "go 1.22\n\nuse ./app\n");
  // 对照组只共享离线限制，不继承被测服务的选模参数。
  const env = { ...childEnvironment({ ...server, environment: undefined }), GOENV: "off" };
  const go = (...args: string[]) => run("go", args, { cwd: app, env, windowsHide: true });
  const target = {
    workspaceRoot: root,
    filePath: "app/app.go",
    position: { line: 4, character: 20 },
  };

  async function check(type: "int" | "string", definition: string, warm = false) {
    const build = go("build", ".");
    if (type === "int") await build;
    else await assert.rejects(build, { code: 1, stderr: mismatch });
    const diagnostics = await manager.query({ ...target, operation: "diagnostics" });
    if (type === "int") assert.equal(diagnostics.status, "empty", JSON.stringify(diagnostics));
    else
      assert.ok(
        diagnostics.diagnostics?.some((item) => mismatch.test(item.message)),
        JSON.stringify(diagnostics),
      );
    const hover = await manager.query({ ...target, operation: "hover" });
    assert.match(hover.hover?.text ?? "", new RegExp(`Value ${type}\\b`), JSON.stringify(hover));
    let reused: boolean | undefined;
    const location = await manager.query(
      { ...target, operation: "goToDefinition" },
      {
        onMeta: (meta) => {
          reused = meta.reused;
        },
      },
    );
    assert.equal(
      location.locations?.[0]?.file_path.split(sep).join("/"),
      definition,
      JSON.stringify(location),
    );
    if (warm && supportsRecursiveWatch()) assert.equal(reused, true);
    assert.equal(await readFile(manifest, "utf8"), mod);
  }
  return { app, dep, local, go, work, check };
}

for (const mode of ["mod", "work"] as const) {
  for (const [vendored, replacement] of [
    ["int", "string"],
    ["string", "int"],
    ["int", "removed"],
  ] as const) {
    test(`gopls follows offline go ${mode} vendor: vendor ${vendored}, replace ${replacement}`, async (t) => {
      const f = await fixture(t, "foo");
      if (!f) return;
      if (mode === "work") await f.work();
      await writeFile(f.local, source(vendored));
      await f.go(mode, "vendor");
      if (replacement === "removed") await rm(f.dep, { recursive: true });
      else await writeFile(f.local, source(replacement));
      await f.check(vendored, mode === "work" ? vendorFile : `app/${vendorFile}`);
    });
  }

  test(`gopls refreshes external edits in a node_modules replace (${mode})`, async (t) => {
    const f = await fixture(t, "node_modules/foo");
    if (!f) return;
    if (mode === "work") await f.work();
    const definition = "app/node_modules/foo/value.go";
    await writeFile(f.local, source("int"));
    await f.check("int", definition, true);
    await writeFile(f.local, source("string"));
    await f.check("string", definition);
    await writeFile(f.local, source("int"));
    await f.check("int", definition);
  });
}

test("gopls rechecks vendor mode after only vendor/modules.txt changes", async (t) => {
  const f = await fixture(t, "foo");
  if (!f) return;
  await writeFile(f.local, source("int"));
  await f.go("mod", "vendor");
  await writeFile(f.local, source("string"));
  const modules = join(f.app, "vendor", "modules.txt");
  const original = await readFile(modules, "utf8");
  await f.check("int", `app/${vendorFile}`, true);
  await writeFile(modules, "## workspace\n" + original);
  await f.check("string", "app/foo/value.go");
  await writeFile(modules, original);
  await f.check("int", `app/${vendorFile}`);
});

for (const mode of ["go 1.13", "go.work with only child vendor"] as const) {
  test(`gopls ignores inactive module vendor: ${mode}`, async (t) => {
    const f = await fixture(t, "foo", mode === "go 1.13" ? "1.13" : "1.22");
    if (!f) return;
    await writeFile(f.local, source("string"));
    await f.go("mod", "vendor");
    if (mode !== "go 1.13") await f.work();
    await writeFile(f.local, source("int"));
    await f.check("int", "app/foo/value.go");
  });
}
