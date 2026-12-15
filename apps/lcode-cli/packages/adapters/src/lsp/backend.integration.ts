import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import type { LspOperation } from "@lcode/shared";
import { bundledServers } from "./discovery.js";
import { optionalServers } from "./optional.js";
import { createLspManager } from "./index.js";
import { childEnvironment } from "./server.js";

async function project(t: TestContext, id: string, files: Record<string, string>) {
  const servers =
    id === "jdtls"
      ? await optionalServers(join(homedir(), ".lcode", "language-servers"), process.env)
      : await bundledServers(process.env);
  const server = servers.find((s) => s.id === id);
  if (!server) {
    t.skip("Missing " + id + " or toolchain");
    return;
  }
  const workspaceRoot = await realpath(await mkdtemp(join(tmpdir(), "lcode-backend-")));
  const manager = createLspManager([server]);
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5 });
  });
  for (const [name, text] of Object.entries(files)) {
    const path = join(workspaceRoot, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  return {
    run: (command: string, args: string[]) =>
      promisify(execFile)(command, args, {
        cwd: workspaceRoot,
        env: childEnvironment(server),
        windowsHide: true,
        timeout: 60000,
      }),
    async update(file: string, text: string) {
      const path = join(workspaceRoot, file);
      await writeFile(path, text);
      files[file] = text;
      manager.notifyFilesChanged?.([path], workspaceRoot);
    },
    query(operation: LspOperation, filePath: string, token = "", shift = 0) {
      const lines = files[filePath]!.split("\n");
      const line = lines.findLastIndex((row) => row.includes(token));
      assert.ok(line >= 0, token);
      const character = lines[line]!.lastIndexOf(token) + shift;
      return manager.query({ workspaceRoot, filePath, operation, position: { line, character } });
    },
  };
}

test("gopls follows embedded interfaces and generic calls across local modules", async (t) => {
  const app = "app/app.go";
  const api = "api/api.go";
  const f = await project(t, "gopls", {
    "go.work": "go 1.22\nuse (\n ./api\n ./app\n)\n",
    "api/go.mod": "module example.test/api\ngo 1.22\n",
    "app/go.mod": "module example.test/app\ngo 1.22\n",
    [api]: `package api
type Reader interface { Read() string }
type Store interface { Reader; Write(string) }
func RoundTrip[T Store](s T, v string) string { s.Write(v); return s.Read() }`,
    [app]: `package app
import "example.test/api"
type Mem struct{ v string }
func (m Mem) Read() string { return m.v }
func (m *Mem) Write(v string) { m.v = v }
var _ api.Store = (*Mem)(nil)
func Run() string { return api.RoundTrip(&Mem{}, "ok") }`,
    "app/noise.go":
      'package app\ntype Noise struct{}\nfunc (Noise) Read(int) string { return "" }\nfunc (Noise) Write(int) {}',
    "app/app_test.go": `package app
import ("testing"; "example.test/api")
func TestRoundTrip(t *testing.T) {
 if Run() != "ok" { t.Fatal("roundtrip") }
 if _, ok := any(Mem{}).(api.Store); ok { t.Fatal("unexpected value implementation") }
}`,
  });
  if (!f) return;
  await f.run("go", ["test", "./api/...", "./app/..."]);
  for (const [op, file, token, target, line] of [
    ["goToDefinition", app, "RoundTrip", api, 4],
    ["goToDefinition", api, "Read()", api, 2],
    ["goToImplementation", api, "Write(string)", app, 5],
    ["findReferences", api, "RoundTrip", app, 7],
  ] as const) {
    const result = await f.query(op, file, token);
    assert.ok(
      result.locations?.some((loc) => loc.file_path === target && loc.range?.start.line === line),
      JSON.stringify(result),
    );
    assert.ok(!result.locations?.some((loc) => loc.file_path.endsWith("noise.go")));
  }
});

test("rust-analyzer and offline Cargo agree on method, type and syntax errors and recovery", async (t) => {
  const file = "src/lib.rs";
  const good = "struct A; impl A { fn lookup(&self)->i32 { 1 } }\npub fn run()->i32 { A.lookup() }";
  const f = await project(t, "rust-analyzer", {
    "Cargo.toml": '[package]\nname="sample"\nversion="0.1.0"\nedition="2021"',
    [file]: good,
  });
  if (!f) return;
  for (const [text, code] of [
    [good.replace("A.lookup", "A.lookupp"), "E0599"],
    [good.replace("A.lookup()", "true"), "E0308"],
    [good + "}", "syntax"],
  ] as const) {
    await f.update(file, text);
    await assert.rejects(f.run("cargo", ["check", "--offline"]), {
      stderr: code === "syntax" ? /unexpected closing delimiter/ : new RegExp(code),
    });
    const result = await f.query("diagnostics", file);
    assert.ok(
      result.diagnostics?.some((row) =>
        code === "syntax"
          ? /syntax/i.test(row.message)
          : row.code === code && row.range.start.line === 2,
      ),
      JSON.stringify(result),
    );
  }
  await f.update(file, good);
  await f.run("cargo", ["check", "--offline"]);
  assert.deepEqual((await f.query("diagnostics", file)).diagnostics, []);
});

test("JDT uses nested Gradle sources without claiming a full classpath", async (t) => {
  const file = "inner/app/src/main/java/demo/Use.java";
  const source = "inner/api/src/main/java/demo/Reader.java";
  const f = await project(t, "jdtls", {
    "settings.gradle": "rootProject.name='outer'",
    "inner/settings.gradle.kts": 'include("api", "app")',
    "inner/app/build.gradle.kts": 'error("do not execute build scripts")',
    [source]: "package demo; public interface Reader { int lookup(int n); int lookup(String s); }",
    [file]: "package demo; public class Use { int use(Reader r) { return r.lookup(1); } }",
  });
  if (!f) return;
  const result = await f.query("goToDefinition", file, "lookup");
  assert.ok(
    result.locations?.some((loc) => loc.file_path === source),
    JSON.stringify(result),
  );
  assert.equal(result.status, "partial");
  assert.ok(result.reasons?.includes("workspace_incomplete"));
  const signature = await f.query("signatureHelp", file, "lookup(", 7);
  assert.match(signature.hover?.text ?? "", /lookup\(int/);
  const declaration = await f.query("goToDeclaration", file, "lookup");
  assert.equal(declaration.status, "partial");
  await f.update(
    file,
    "package demo; public class Use { int use(Reader r) { return r.lookupp(1); } }",
  );
  const actions = await f.query("codeActions", file, "lookupp");
  assert.match(actions.preview?.text ?? "", /\blookup\b/);
});

test("JDT retains local overload definitions when a Maven dependency is missing", async (t) => {
  const file = "src/main/java/demo/Use.java";
  const source = "src/main/java/demo/Reader.java";
  const f = await project(t, "jdtls", {
    "pom.xml": `<project>
      <modelVersion>4.0.0</modelVersion>
      <groupId>demo</groupId><artifactId>demo</artifactId><version>1</version>
      <dependencies><dependency>
        <groupId>example.invalid</groupId><artifactId>missing-p4</artifactId><version>1.0</version>
      </dependency></dependencies>
    </project>`,
    [source]:
      "package demo; public interface Reader {\n int lookup(String s);\n int lookup(int n);\n}",
    [file]:
      "package demo; public class Use { example.invalid.Missing field; int use(Reader r) { return r.lookup(1); } }",
  });
  if (!f) return;
  const diag = await f.query("diagnostics", file);
  assert.ok(
    diag.diagnostics?.some((row) => row.severity === 1 && row.message.includes("example")),
    JSON.stringify(diag),
  );
  assert.ok(diag.reasons?.includes("workspace_incomplete"));
  const definition = await f.query("goToDefinition", file, "lookup");
  assert.ok(
    definition.locations?.some((loc) => loc.file_path === source && loc.range?.start.line === 3),
    JSON.stringify(definition),
  );
  assert.equal(definition.status, "partial");
});
