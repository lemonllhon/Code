import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { nativeRequiredFiles, stageNativeServers } from "./index.mjs";
import { sourcesFor } from "./sources.mjs";
import { cachedFile, readNativeNotice } from "./cache.mjs";

const entries = [
  "phpantom/phpantom_lsp",
  "rust-analyzer/rust-analyzer",
  "gopls/gopls",
  "clangd/bin/clangd",
];
const ids = entries.map((path) => path.split("/")[0]);
const include = "clangd/lib/clang/23/include";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "native-lsp-"));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  return directory;
}

test("six native targets have explicit official inputs and relative bundle paths", () => {
  for (const platform of ["linux", "win32", "darwin"]) {
    for (const arch of ["x64", "arm64"]) {
      const target = `${platform}-${arch}`;
      const files = nativeRequiredFiles(target);
      assert.equal(files.length, new Set(files).size);
      for (const file of files) {
        assert.ok(!file.startsWith("/") && !file.includes("..") && !file.includes("\\"));
      }
      for (const entry of entries)
        assert.ok(files.includes(entry + (platform === "win32" ? ".exe" : "")));
      for (const header of ["stddef.h", "stdarg.h", "module.modulemap"]) {
        assert.ok(files.includes(`${include}/${header}`));
      }
      const sources = sourcesFor(target);
      assert.deepEqual(
        sources.map(({ id }) => id),
        ids,
      );
      for (const { id, source, digest, version, license } of sources) {
        assert.ok(version && license && source.includes(version));
        if (id === "gopls") {
          assert.match(source, /^https:\/\/proxy\.golang\.org\/golang\.org\/x\/tools\/gopls\//u);
          assert.match(digest, /^h1:.{44}$/u);
        } else {
          assert.match(source, /^https:\/\/github\.com\//u);
          assert.match(digest, /^[0-9a-f]{64}$/u);
          if (id !== "clangd") assert.ok(source.includes(arch === "arm64" ? "aarch64" : "x86_64"));
          else if (platform !== "darwin" && arch === "arm64")
            assert.match(source, /llvm-project.*(ARM64|aarch64)/u);
        }
      }
    }
  }
});

test("all six targets have pinned repository notices even when GitHub Raw returns 429", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 429 }));
  const inventory = JSON.parse(
    await readFile(join(import.meta.dirname, "../../third-party/inventory.json"), "utf8"),
  );
  for (const platform of ["linux", "win32", "darwin"]) {
    for (const arch of ["x64", "arm64"]) {
      const files = [];
      for (const { id, notices } of sourcesFor(`${platform}-${arch}`)) {
        for (const notice of notices) {
          const bytes = await readNativeNotice(notice);
          assert.equal(createHash("sha256").update(bytes).digest("hex"), notice.digest);
          assert.ok(Object.hasOwn(inventory.inputs, `third-party/upstream/${notice.digest}.txt`));
          files.push(`${id}/${notice.name}`);
        }
      }
      assert.deepEqual(files, [
        "phpantom/LICENSE",
        "rust-analyzer/LICENSE-MIT",
        "rust-analyzer/LICENSE-APACHE",
        "clangd/LICENSE.TXT",
        "clangd/LICENSE-CLANG.TXT",
      ]);
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("missing or altered license bytes fail without a network fallback", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 429 }));
  const notice = sourcesFor("darwin-arm64").find(({ id }) => id === "clangd").notices[1];
  await assert.rejects(readNativeNotice({ ...notice, digest: "0".repeat(64) }), /ENOENT/u);
  await assert.rejects(
    readNativeNotice(notice, async () => Buffer.from("changed")),
    /SHA-256 mismatch.*clang\/LICENSE\.TXT/u,
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test("invalid destinations or targets fail before network access", async () => {
  for (const invalid of [
    "linux",
    "linux-riscv64",
    "windows-x64",
    "darwin-arm64/..",
    "toString",
    undefined,
  ]) {
    assert.throws(() => nativeRequiredFiles(invalid), /target/iu);
    await assert.rejects(stageNativeServers(tmpdir(), invalid), /target/iu);
  }
  await assert.rejects(stageNativeServers("relative", "win32-x64"), /absolute/iu);
});

test("offline cache fails on absent or altered inputs and reuses verified bytes", async (t) => {
  const cache = await fixture(t);
  const source = "https://example.invalid/server.zip";
  const digest = createHash("sha256").update("original").digest("hex");
  const file = join(cache, digest);
  const load = () => cachedFile(cache, { source, digest }, true);
  await assert.rejects(load(), /offline.*server\.zip/iu);
  await writeFile(file, "original");
  assert.equal(await load(), file);
  await writeFile(file, "changed");
  await assert.rejects(load(), /SHA-256.*server\.zip/iu);
});

test("offline missing inputs abort before replacing previously staged servers", async (t) => {
  const root = await fixture(t);
  const cache = await fixture(t);
  const original = process.env;
  process.env = { ...original, LCODE_NATIVE_LSP_CACHE: cache, LCODE_NATIVE_LSP_OFFLINE: "1" };
  t.after(() => {
    process.env = original;
  });
  await mkdir(join(root, "phpantom"));
  const previous = join(root, "phpantom/phpantom_lsp.exe");
  await writeFile(previous, "previous");
  await assert.rejects(stageNativeServers(root, "win32-x64"), /phpantom: Offline cache missing/u);
  assert.equal(await readFile(previous, "utf8"), "previous");
  assert.equal(
    (await readdir(cache)).some((name) => name.startsWith("stage-")),
    false,
  );
});

const target = process.env.LCODE_NATIVE_LSP_TEST_TARGET;
test("stage real pinned services without touching siblings", { skip: !target }, async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, "unrelated"), "preserved");
  await mkdir(join(root, "clangd"));
  await writeFile(join(root, "clangd", "obsolete"), "old");
  const result = await stageNativeServers(root, target);
  assert.deepEqual(
    result.map(({ id }) => id),
    ids,
  );
  for (const file of nativeRequiredFiles(target))
    assert.ok((await stat(join(root, file))).size > 0, file);
  for (const { id, notices } of sourcesFor(target)) {
    for (const { name, digest } of notices) {
      assert.equal(
        createHash("sha256")
          .update(await readFile(join(root, id, name)))
          .digest("hex"),
        digest,
      );
    }
  }
  assert.equal(await readFile(join(root, "unrelated"), "utf8"), "preserved");
  await assert.rejects(stat(join(root, "clangd", "obsolete")), { code: "ENOENT" });
  const expectedHeaders = {
    "win32-x64": 332,
    "win32-arm64": 306,
    "linux-x64": 333,
    "linux-arm64": 327,
    "darwin-x64": 333,
    "darwin-arm64": 333,
  };
  const headers = await readdir(join(root, include), { recursive: true, withFileTypes: true });
  assert.equal(headers.filter((f) => f.isFile()).length, expectedHeaders[target]);
  for (const [index, { id, sha256, source, version, license }] of result.entries()) {
    assert.ok(source.includes(version) && license);
    const file = join(root, entries[index] + (target.startsWith("win32-") ? ".exe" : ""));
    assert.equal(
      sha256,
      createHash("sha256")
        .update(await readFile(file))
        .digest("hex"),
    );
    assert.ok((await readdir(join(root, id))).some((name) => name.startsWith("LICENSE")));
    if (process.platform !== "win32" && !target.startsWith("win32-")) {
      assert.equal((await stat(file)).mode & 0o111, 0o111);
    }
    if (target === `${process.platform}-${process.arch}`) {
      const { stdout, stderr } = await promisify(execFile)(
        file,
        [id === "gopls" ? "version" : "--version"],
        { timeout: 15000 },
      );
      // rust-analyzer 显示提交日期而不是发行日。2026-12-07 标签指向 ab4c80c6aa。
      const expected = id === "rust-analyzer" ? "ab4c80c6aa" : version;
      assert.ok((stdout + stderr).includes(expected), `${id}: ${stdout} ${stderr}`);
    }
  }
});
