import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LspQuery } from "@lcode/contracts";
import { createLspManager, type InstalledLspServer } from "./index.js";
import { queryDocument } from "./query-document.js";

const require = createRequire(new URL("../../../cli/package.json", import.meta.url));
const server: InstalledLspServer = {
  id: "typescript",
  command: process.execPath,
  args: [require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
  tsserverPath: require.resolve("lcode-typescript-sdk/lib/tsserver.js"),
  extensions: { ".mjs": "javascript", ".js": "javascript", ".ts": "typescript" },
};
const api = "scripts/api.mjs";
const text = "export function load() { return 1; }";
const caller = 'import { load } from "./api.mjs";\nexport function run() { return load(); }';

async function workspace(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lcode-inferred-")));
  const root = join(base, "workspace");
  const manager = createLspManager([server]);
  t.after(async () => {
    await manager.close();
    await rm(base, { recursive: true, force: true });
  });
  const put = async (name: string, content: string | Buffer) => {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  await put(api, text);
  const request = (operation: LspQuery["operation"]): LspQuery => ({
    operation,
    workspaceRoot: root,
    filePath: api,
    position: { line: 0, character: text.indexOf("load") },
  });
  const trace: string[] = [];
  const controller = new AbortController();
  const probe = (operation: LspQuery["operation"], installed = server, onRequest = () => {}) =>
    queryDocument(
      {
        notify(method: string, { textDocument }: { textDocument: { uri: string } }) {
          const path = relative(root, fileURLToPath(textDocument.uri)).replaceAll("\\", "/");
          trace.push(`${method.split("/")[1]}:${path}`);
        },
        async request() {
          trace.push("request");
          onRequest();
          return [];
        },
      } as never,
      { referencesProvider: true, definitionProvider: true },
      installed,
      request(operation),
      { root, uri: pathToFileURL(join(root, api)).href, text },
      1,
      controller.signal,
    );
  return { root, manager, put, request, probe, trace, controller };
}

test("inferred JS: cold references, impact and incoming calls see unopened consumers and later edits", async (t) => {
  const { root, manager, put, request } = await workspace(t);
  await put("scripts/a.mjs", caller);
  await put("other/b.mjs", caller.replace("./api", "../scripts/api"));
  await put("scripts/unrelated.mjs", `${text}\nload();`);
  const sites = async (query: LspQuery) => {
    const result = await manager.query(query);
    assert.equal(result.status, "ok");
    return result.locations?.map((l) => `${l.file_path}:${l.range?.start.line}`).sort();
  };
  const expected = [
    "other/b.mjs:1",
    "other/b.mjs:2",
    "scripts/a.mjs:1",
    "scripts/a.mjs:2",
    `${api}:1`,
  ];
  assert.deepEqual(await sites(request("findReferences")), expected);
  assert.deepEqual(await sites(request("impact")), expected);
  assert.deepEqual(await sites(request("incomingCalls")), ["other/b.mjs:2", "scripts/a.mjs:2"]);
  assert.deepEqual(
    await sites({
      ...request("findReferences"),
      filePath: "scripts/a.mjs",
      position: { line: 1, character: 31 },
    }),
    expected,
  );
  await put("scripts/a.mjs", "export const a = 1;");
  await rm(join(root, "other/b.mjs"));
  await put("scripts/c.mjs", caller);
  assert.deepEqual(await sites(request("findReferences")), [
    `${api}:1`,
    "scripts/c.mjs:1",
    "scripts/c.mjs:2",
  ]);
  assert.deepEqual((await readdir(root)).sort(), ["other", "scripts"]);
});

test("inferred project respects config boundaries and excludes links, dependencies and generated sources", async (t) => {
  const { root, put, probe, trace } = await workspace(t);
  await put("scripts/a.mjs", caller);
  await put("nested/tsconfig.json", "{}");
  for (const dir of ["nested", "node_modules", "dist", ".hidden", "vendor", "../outside"])
    await put(`${dir}/b.mjs`, caller);
  await put("scripts/generated.min.js", caller);
  await symlink(
    join(root, "../outside"),
    join(root, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await probe("findReferences");
  assert.deepEqual(trace, [
    `didOpen:${api}`,
    "didOpen:scripts/a.mjs",
    "request",
    "didClose:scripts/a.mjs",
    `didClose:${api}`,
  ]);
  const { tsserverPath: _sdk, ...custom } = server;
  for (const run of [
    () => probe("goToDefinition"),
    () => probe("findReferences", custom),
    async () => {
      await put("jsconfig.json", "{}");
      return probe("findReferences");
    },
    async () => {
      await rm(join(root, "jsconfig.json"));
      await put("scripts/tsconfig.json", "{}");
      return probe("findReferences");
    },
  ]) {
    trace.length = 0;
    await run();
    assert.deepEqual(trace, [`didOpen:${api}`, "request", `didClose:${api}`]);
  }
});

test("inferred project stops at the nearest package or repository and skips independent siblings", async (t) => {
  const { root, put, probe, trace } = await workspace(t);
  await put("scripts/local.mjs", caller);
  await put("outer.mjs", caller);
  await put("scripts/pkg/package.json", "{}");
  await put("scripts/pkg/b.mjs", caller);
  await put("scripts/repo/.git", "gitdir: ../hidden");
  await put("scripts/repo/c.mjs", caller);
  for (const marker of ["package.json", ".git"]) {
    await put(`scripts/${marker}`, "{}");
    trace.length = 0;
    assert.equal((await probe("findReferences")).status, "empty");
    assert.deepEqual(
      trace.filter((s) => s.startsWith("didOpen")),
      [`didOpen:${api}`, "didOpen:scripts/local.mjs"],
    );
    await rm(join(root, "scripts", marker));
  }
  await put("scripts/package.json", "{}");
  await put("tsconfig.json", "{}");
  trace.length = 0;
  await probe("findReferences");
  assert.deepEqual(trace, [`didOpen:${api}`, "request", `didClose:${api}`]);
});

test("a non-file config cannot silently suppress coverage", async (t) => {
  const { root, put, probe, trace } = await workspace(t);
  await mkdir(join(root, "jsconfig.json"));
  await put("scripts/use.mjs", caller);
  const result = await probe("findReferences");
  assert.equal(result.status, "partial");
  assert.deepEqual(result.reasons, ["scope_filtered"]);
  assert.equal(result.truncated, false);
  assert.deepEqual(trace, [`didOpen:${api}`, "request", `didClose:${api}`]);
});

test("inferred project preserves existing partial reasons, never estimates omitted references", async (t) => {
  const { put, probe, trace } = await workspace(t);
  await put("broken.js", Buffer.from([0xff]));
  await put("large.js", Buffer.alloc(2 * 1024 * 1024 + 1, 32));
  await put("scripts/a.mjs", caller);
  const result = await probe("impact");
  assert.equal(result.status, "partial");
  assert.deepEqual(
    new Set(result.reasons),
    new Set(["unsupported", "scope_filtered", "request_limit"]),
  );
  assert.equal(result.truncated, true);
  assert.equal(result.omitted, 0);
  assert.deepEqual(
    trace.filter((s) => s.startsWith("didOpen")),
    [`didOpen:${api}`, "didOpen:scripts/a.mjs"],
  );
});

test("inferred project bounds open documents and distinguishes incomplete empty results", async (t) => {
  const { put, probe, trace } = await workspace(t);
  await Promise.all(Array.from({ length: 70 }, (_, i) => put(`scripts/file-${i}.mjs`, caller)));
  const result = await probe("findReferences");
  assert.equal(result.status, "partial");
  assert.deepEqual(result.reasons, ["request_limit"]);
  assert.equal(result.truncated, true);
  assert.equal(trace.filter((s) => s.startsWith("didOpen")).length, 65);
  assert.equal(trace.filter((s) => s.startsWith("didClose")).length, 65);
});

test("inferred project closes all documents on request failure and cancellation", async (t) => {
  const { put, probe, trace, controller } = await workspace(t);
  await put("scripts/a.mjs", caller);
  for (const cancel of [false, true]) {
    trace.length = 0;
    const error = new Error("stopped");
    await assert.rejects(
      probe("findReferences", server, () => {
        if (cancel) controller.abort(error);
        else throw error;
      }),
      error,
    );
    assert.deepEqual(trace, [
      `didOpen:${api}`,
      "didOpen:scripts/a.mjs",
      "request",
      "didClose:scripts/a.mjs",
      `didClose:${api}`,
    ]);
  }
});

test("inferred project marks targets inside excluded directories as scope_filtered instead of silent ok/empty", async (t) => {
  const { root, put } = await workspace(t);
  await put("dist/gen.mjs", "export const gen = 1;\n");
  const { openInferredProject, withCoverage } = await import("./inferred-project.js");
  const reasons = await openInferredProject(
    server,
    { root, uri: pathToFileURL(join(root, "dist", "gen.mjs")).href },
    new AbortController().signal,
    () => {},
  );
  assert.equal(reasons.has("scope_filtered"), true);
  const downgraded = withCoverage(
    { operation: "findReferences", status: "empty", locations: [], omitted: 0, truncated: false },
    reasons,
  );
  assert.equal(downgraded.status, "partial");
  assert.deepEqual(downgraded.reasons, ["scope_filtered"]);
});
