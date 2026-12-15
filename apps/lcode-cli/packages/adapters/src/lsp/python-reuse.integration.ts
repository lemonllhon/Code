import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import assert from "node:assert/strict";

const server = (await bundledServers(process.env)).find((s) => s.id === "basedpyright");
assert.ok(server);
const root = await mkdtemp(join(tmpdir(), "lcode-python-"));
try {
  await writeFile(join(root, "a.py"), "def read(): return 123");
  await writeFile(join(root, "b.py"), "from a import read\nx=read()");
  const benchmark = process.argv.includes("--bench");
  for (let round = 0; round < (benchmark ? 3 : 1); round++) {
    for (const reuse of [false, true]) {
      const times: number[] = [];
      const cold: number[] = [];
      for (let sample = 0; sample < (benchmark ? 10 : 1); sample++) {
        const manager = createLspManager([{ ...server, reuse }]);
        try {
          const files = benchmark
            ? Array.from({ length: sample === 0 && reuse ? 51 : 1 }, (_, i) =>
                i % 2 ? "b.py" : "a.py",
              )
            : ["a.py", "b.py", "a.py", "a.py", "a.py"];
          for (const [i, filePath] of files.entries()) {
            const start = Date.now();
            const result = await manager.query(
              {
                workspaceRoot: root,
                operation: "findReferences",
                filePath,
                position:
                  filePath === "a.py" ? { line: 0, character: 4 } : { line: 1, character: 2 },
              },
              { signal: AbortSignal.timeout(6000) },
            );
            const paths = result.locations?.map((location) => location.file_path).sort();
            (i ? times : cold).push(Date.now() - start);
            assert.deepEqual(paths, ["a.py", "b.py", "b.py"]);
          }
          if (benchmark) continue;
          await writeFile(join(root, "b.py"), "x = 3");
          const latest = await manager.query({
            workspaceRoot: root,
            filePath: "a.py",
            position: { line: 0, character: 4 },
            operation: "findReferences",
          });
          assert.equal(latest.locations?.length, 1);
          await writeFile(join(root, "b.py"), "from a import read\nx=read()");
        } finally {
          await manager.close();
        }
      }
      const summary = (values: number[]) => {
        values.sort((a, b) => a - b);
        return {
          n: values.length,
          p50: values[Math.ceil(values.length * 0.5) - 1],
          p95: values[Math.ceil(values.length * 0.95) - 1],
        };
      };
      console.info({
        round,
        reuse,
        cold: summary(cold),
        repeat: summary(times),
        rss: process.memoryUsage().rss,
      });
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
