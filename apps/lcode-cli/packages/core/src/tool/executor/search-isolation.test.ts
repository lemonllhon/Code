import assert from "node:assert/strict";
import test from "node:test";
import { CoreErrorType, createFileSystemError, type FileSystemPort } from "@lcode/contracts";
import { grepToolEntry } from "../handlers/grep.js";
import { ToolRegistryImpl } from "../registry.js";
import type { ExecutableToolCall } from "../types.js";
import { createToolExecutor } from "./impl.js";

for (const failure of ["failure", "deadline"] as const) {
  for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
    test(`Grep ${failure} preserves parallel and following tools (${deliveryKind})`, async () => {
      const registry = new ToolRegistryImpl();
      registry.register({
        ...grepToolEntry,
        timeout: { kind: "timed", allowCallOverride: false, defaultMs: 30, maxMs: 30 },
      });
      registry.register({
        ...grepToolEntry,
        metadata: { ...grepToolEntry.metadata, name: "Read" },
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        runtimeInputSchema: undefined,
        runtimeOutputSchema: undefined,
        handler: async () => ({ fixture: "read succeeded" }),
        formatModelContent: undefined,
      });
      const parent = new AbortController();
      const executor = createToolExecutor({
        registry,
        maxConcurrency: 2,
        deliveryKind,
        permissionService: {
          checkPermission: () => ({ allowed: true, decision: "allow" }),
        } as never,
        emitEvent: async () => {},
        sessionId: "fixture" as never,
        getMode: () => "yolo",
        workingDirectory: process.cwd(),
        workspaceRoot: process.cwd(),
        fileSystemPort: {
          searchText: async (
            _request: Parameters<FileSystemPort["searchText"]>[0],
            options: Parameters<FileSystemPort["searchText"]>[1],
          ) => {
            if (failure === "failure")
              throw createFileSystemError({
                code: "io_error",
                message: "fixture isolated search failed",
              });
            await new Promise<void>((_resolve, reject) => {
              const abort = () =>
                reject(
                  createFileSystemError({ code: "cancelled", message: "fixture own deadline" }),
                );
              options?.signal?.addEventListener("abort", abort, { once: true });
              if (options?.signal?.aborted) abort();
            });
            throw new Error("unreachable");
          },
        } as unknown as FileSystemPort,
      });
      const calls = [
        { id: "search", name: "Grep", input: { pattern: "needle" } },
        { id: "parallel", name: "Read", input: {} },
      ] as ExecutableToolCall[];
      const results = await executor.executeBatch(calls, { signal: parent.signal });
      assert.equal(results[0]?.success, false);
      if (failure === "deadline") assert.equal(results[0]?.error?.type, CoreErrorType.ToolTimeout);
      assert.equal(results[1]?.success, true);
      assert.equal(parent.signal.aborted, false);
      const following = await executor.execute(
        { id: "following", name: "Read", input: {} } as ExecutableToolCall,
        { signal: parent.signal },
      );
      assert.equal(following.success, true);
    });
  }
}
