import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import test from "node:test";
import { NodeFileSystemAdapter } from "@lcode/adapters/fs";
import {
  builtInTools,
  createToolExecutor,
  createToolRegistry,
  PermissionService,
} from "@lcode/core";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(
    `${deliveryKind}: four and six mixed searches complete once through real executor and filesystem`,
    { timeout: 25_000 },
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), "lcode-search-capacity-"));
      t.after(async () => {
        assert.ok(basename(directory).startsWith("lcode-search-capacity-"));
        await rm(directory, { recursive: true, force: true });
      });
      await writeFile(join(directory, "target.ts"), "const needle = 1;\n");
      await writeFile(join(directory, "other.txt"), "other\n");
      const events: SessionEvent[] = [];
      const registry = createToolRegistry();
      for (const tool of builtInTools.filter((entry) =>
        ["Grep", "Glob"].includes(entry.metadata.name),
      ))
        registry.register(tool);
      const executor = createToolExecutor({
        registry,
        permissionService: new PermissionService(),
        sessionId: "fixture" as never,
        getMode: () => "yolo",
        workingDirectory: directory,
        workspaceRoot: directory,
        clientMode: deliveryKind,
        deliveryKind,
        fileSystemPort: new NodeFileSystemAdapter(),
        emitEvent: async (event) => {
          events.push(event);
        },
      });
      for (const count of [4, 6]) {
        const calls = Array.from({ length: count }, (_, index) => ({
          id: `search-${count}-${index}`,
          name: index % 2 ? "Grep" : "Glob",
          input:
            index % 2
              ? { path: directory, pattern: "needle", output_mode: "files_with_matches" }
              : { path: directory, pattern: "**/*.ts" },
        }));
        const results = await executor.executeBatch(calls);
        assert.equal(results.length, count);
        for (const result of results) {
          assert.equal(result.success, true, result.error?.message);
          assert.deepEqual((result.output as { filenames: string[] }).filenames, ["target.ts"]);
          assert.equal(
            events.filter(
              (event) =>
                event.type === SessionEventType.ToolCallResult &&
                (event.payload as { toolCallId?: string }).toolCallId === result.toolCallId,
            ).length,
            1,
          );
        }
      }
      assert.equal(
        events.filter((event) => event.type === SessionEventType.ToolCallError).length,
        0,
      );
    },
  );
}
