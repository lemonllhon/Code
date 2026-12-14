import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { childEnvironment } from "./server.js";

for (const mode of ["single", "batch"] as const) {
  test(`gopls ${mode} resolves the first request after an unannounced go.work change during eviction`, async (t) => {
    const server = (await bundledServers(process.env)).find((s) => s.id === "gopls");
    if (!server) return t.skip("Missing bundled gopls or Go toolchain");
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-go-handoff-")));
    const app = join(root, "sub", "app");
    const launches: string[] = [];
    // 只在首个进程退出、旧监视器已停后写入；不能提前靠管理器失效通知纠正工程根。
    const manager = createLspManager(
      [
        {
          ...server,
          reuse: true,
          watchMode: undefined,
          async prepare(dir) {
            const first = launches.length === 0;
            launches.push(dir);
            return {
              args: server.args,
              async cleanup() {
                if (first)
                  await writeFile(
                    join(root, "sub/go.work"),
                    "go 1.22\nuse (\n ./app\n ../innerlib\n)\n",
                  );
              },
            };
          },
        },
      ],
      undefined,
      () => false,
      undefined,
      undefined,
      undefined,
      { maxServers: 1 },
    );
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    await mkdir(app, { recursive: true });
    await writeFile(join(root, "go.work"), "go 1.22\nuse (\n ./sub/app\n ./outerlib\n)\n");
    for (const [lib, value] of [
      ["innerlib", '"oops"'],
      ["outerlib", "42"],
    ] as const) {
      await mkdir(join(root, lib));
      await writeFile(join(root, lib, "go.mod"), "module example.test/lib\n\ngo 1.22\n");
      await writeFile(join(root, lib, "value.go"), `package lib\nconst Num = ${value}\n`);
    }
    await writeFile(join(app, "go.mod"), "module example.test/app\n\ngo 1.22\n");
    await writeFile(
      join(app, "app.go"),
      'package app\nimport "example.test/lib"\nvar x int = lib.Num\n',
    );
    const target = { workspaceRoot: root, filePath: "sub/app/app.go" };
    const position = { line: 2, character: 17 };
    const definition = { operation: "goToDefinition", position } as const;
    const diagnostics = { operation: "diagnostics", position } as const;
    const initial = await manager.query({ ...target, ...definition, workspaceIdentity: "first" });
    assert.match(initial.locations?.[0]?.file_path ?? "", /outerlib/);
    const results =
      mode === "single"
        ? [await manager.query({ ...target, ...definition })]
        : (await manager.queryBatch!({ ...target, items: [definition, diagnostics] })).map(
            (item) => {
              assert.ok(item.ok);
              return item.result;
            },
          );
    await assert.rejects(
      promisify(execFile)("go", ["build", "."], {
        cwd: app,
        env: childEnvironment(server),
        windowsHide: true,
      }),
      { stderr: /cannot use lib.Num/ },
    );
    assert.deepEqual(launches, [root, join(root, "sub")]);
    assert.match(results[0]?.locations?.[0]?.file_path ?? "", /innerlib/);
    if (mode === "batch")
      assert.ok(results[1]?.diagnostics?.some((d) => d.code === "IncompatibleAssign"));
  });
}
