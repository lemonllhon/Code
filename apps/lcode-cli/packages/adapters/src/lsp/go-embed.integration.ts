import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { childEnvironment } from "./server.js";
import { SlotFileChangeTracker, supportsRecursiveWatch } from "./workspace-watcher.js";

const run = promisify(execFile);
const writeConcurrency = 16;
const noMatch = /no matching files/;

async function padSnapshot(root: string, count: number) {
  // testdata 参与文件监视快照，但不会给 go list 增加数千个编译单元。
  const dir = join(root, "testdata");
  await mkdir(dir);
  for (let i = 0; i < count; i += writeConcurrency) {
    const writes = Array.from({ length: Math.min(writeConcurrency, count - i) }, (_, j) =>
      writeFile(join(dir, `pad${i + j}.go`), "package padding\n"),
    );
    const results = await Promise.allSettled(writes);
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
  }
}

for (const [fileCount, pattern] of [
  [4096, "assets/a.go"],
  [4097, "assets/a.go"],
  [1, "node_modules/app/a.go"],
] as const) {
  test(`gopls and offline go build agree on //go:embed ${pattern} with ${fileCount} initial .go files`, async (t) => {
    const server = (await bundledServers(process.env)).find((entry) => entry.id === "gopls");
    if (!server) return t.skip("Missing bundled gopls or Go toolchain");
    const root = await mkdtemp(join(tmpdir(), "lcode-go-embed-"));
    const manager = createLspManager([server], undefined, () => false);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true });
    });
    const source = join(root, "main.go");
    const template = join(root, pattern);
    const body = `package demo
import _ "embed"
//go:embed ${pattern}
var data string
`;
    await mkdir(dirname(template), { recursive: true });
    await writeFile(join(root, "go.mod"), "module example.test/demo\n\ngo 1.22\n");
    await writeFile(source, body);
    if (fileCount > 1) await padSnapshot(root, fileCount - 1);

    await t.test("explicit notification does not depend on fs.watch", async () => {
      let invalidations = 0;
      const tracker = new SlotFileChangeTracker(
        { ...server, reuse: true, watchMode: "didChangeWatchedFiles" },
        root,
        root,
        () => false,
        () => invalidations++,
      );
      try {
        await tracker.prepareForNewConnection(root, new AbortController().signal);
        if (fileCount <= 4096) assert.equal(tracker.notifyFilesChanged([source], true), false);
        assert.equal(tracker.notifyFilesChanged([template], true), true);
        assert.equal(invalidations, 1);
      } finally {
        tracker.stop();
      }
    });

    const check = async (present: boolean, expectReuse = false) => {
      let reused: boolean | undefined;
      const result = await manager.query(
        {
          workspaceRoot: root,
          filePath: "main.go",
          operation: "diagnostics",
          position: { line: 0, character: 0 },
        },
        {
          onMeta: (meta) => {
            reused = meta.reused;
          },
        },
      );
      const build = run("go", ["build", "-mod=readonly", "."], {
        cwd: root,
        env: childEnvironment(server),
        windowsHide: true,
      });
      if (present) {
        await build;
        assert.equal(result.status, "empty", JSON.stringify(result));
      } else {
        await assert.rejects(build, { code: 1, stderr: noMatch });
        assert.ok(
          result.diagnostics?.some(
            (item) => noMatch.test(item.message) && item.message.includes(pattern),
          ),
          JSON.stringify(result),
        );
      }
      if (expectReuse && supportsRecursiveWatch()) assert.equal(reused, true);
    };

    await check(false);
    if (fileCount === 4096) {
      await writeFile(source, body + "// edited\n");
      manager.notifyFilesChanged?.([source], root);
      await check(false, true);
    }
    await writeFile(template, "package asset\n");
    await check(true);
    await unlink(template);
    await check(false);
    await writeFile(template, "package asset\n");
    manager.notifyFilesChanged?.([template], root);
    await check(true);
    await unlink(template);
    manager.notifyFilesChanged?.([template], root);
    await check(false);
  });
}
