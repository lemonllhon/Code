import assert from "node:assert/strict";
import test from "node:test";
import { runtimeMemoryBudget } from "@lcode/shared/node";
import { LCodeAgentProcessManager } from "./lcodeAgentProcessManager.js";
import {
  isWindowsLogoffInitFailureExitCode,
  isWindowsOsSessionShutdownExitCode,
  resolveAgentExitTermination,
  WINDOWS_DBG_TERMINATE_PROCESS_EXIT_CODE,
  WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF_EXIT_CODE,
} from "./windowsSessionShutdown.js";

test("Windows OS session shutdown exit codes are classified as expected on win32 only", () => {
  assert.equal(
    isWindowsOsSessionShutdownExitCode(WINDOWS_DBG_TERMINATE_PROCESS_EXIT_CODE, "win32"),
    true,
  );
  assert.equal(
    isWindowsOsSessionShutdownExitCode(WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF_EXIT_CODE, "win32"),
    true,
  );
  assert.equal(
    isWindowsOsSessionShutdownExitCode(WINDOWS_DBG_TERMINATE_PROCESS_EXIT_CODE, "linux"),
    false,
  );
  assert.equal(
    isWindowsLogoffInitFailureExitCode(WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF_EXIT_CODE, "win32"),
    true,
  );
  assert.equal(
    isWindowsLogoffInitFailureExitCode(WINDOWS_DBG_TERMINATE_PROCESS_EXIT_CODE, "win32"),
    false,
  );

  // 即使 stdout EOF 先触发导致 firstCleanupReason 记为 protocol-close，Windows 关机退出码也应归类为 expected
  assert.deepEqual(
    resolveAgentExitTermination({
      code: WINDOWS_DBG_TERMINATE_PROCESS_EXIT_CODE,
      firstCleanupReason: "protocol-close",
      platform: "win32",
    }),
    { terminationKind: "expected", terminationReason: "os-session-shutdown" },
  );
  assert.deepEqual(
    resolveAgentExitTermination({
      code: WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF_EXIT_CODE,
      firstCleanupReason: "protocol-close",
      platform: "win32",
    }),
    { terminationKind: "expected", terminationReason: "os-session-shutdown" },
  );

  // 显式 terminationIntent 始终优先
  assert.deepEqual(
    resolveAgentExitTermination({
      code: WINDOWS_DBG_TERMINATE_PROCESS_EXIT_CODE,
      terminationIntent: { kind: "expected", reason: "idle-timeout" },
      firstCleanupReason: "idle-timeout",
      platform: "win32",
    }),
    { terminationKind: "expected", terminationReason: "idle-timeout" },
  );

  // 普通非零退出或非 win32 平台保持 unexpected
  assert.deepEqual(
    resolveAgentExitTermination({
      code: 1,
      firstCleanupReason: "protocol-close",
      platform: "win32",
    }),
    { terminationKind: "unexpected", terminationReason: "protocol-close" },
  );
  assert.deepEqual(
    resolveAgentExitTermination({
      code: WINDOWS_DBG_TERMINATE_PROCESS_EXIT_CODE,
      firstCleanupReason: "protocol-close",
      platform: "darwin",
    }),
    { terminationKind: "unexpected", terminationReason: "protocol-close" },
  );
});

test(
  "LCodeAgentProcessManager suppresses error logs and latches disposed on win32 logoff exit",
  { skip: process.platform !== "win32", timeout: 15_000 },
  async (t) => {
    const errorLogs: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => errorLogs.push(args));
    t.mock.method(runtimeMemoryBudget, "acquire", async () => ({
      heapMb: 128,
      release: () => undefined,
    }));

    const exitEvents: Array<{ terminationKind: string; terminationReason?: string }> = [];
    const exited = Promise.withResolvers<void>();
    const manager = new LCodeAgentProcessManager({
      lane: "plugin",
      requestTimeoutMs: 5000,
      commandResolver: () => ({
        command: process.execPath,
        args: [
          "-e",
          `setTimeout(() => process.exit(${WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF_EXIT_CODE}), 30);`,
        ],
      }),
      processLifecycleReporter: {
        onSpawn: () => undefined,
        onExit: (event) => {
          exitEvents.push({
            terminationKind: event.terminationKind,
            terminationReason: event.terminationReason,
          });
          exited.resolve();
        },
      },
    });
    t.after(() => manager.disposeAllAndWait());

    await manager.getClient({
      workspacePath: process.cwd(),
      workspaceIdentity: "win32-logoff-test",
    });
    await exited.promise;

    const agentErrorLogs = errorLogs.filter((entry) =>
      JSON.stringify(entry).includes("[lcode-agent]"),
    );
    assert.deepEqual(agentErrorLogs, []);
    assert.deepEqual(exitEvents, [
      { terminationKind: "expected", terminationReason: "os-session-shutdown" },
    ]);
    await assert.rejects(
      () =>
        manager.getClient({
          workspacePath: process.cwd(),
          workspaceIdentity: "win32-logoff-test",
        }),
      /disposed/,
    );
  },
);
