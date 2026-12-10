import { spawn } from "node:child_process";
import { resolve } from "node:path";

// 只使用离线夹具；真实 OOM 限于一次性执行进程，不接触用户会话或供应商。
const tests = [
  "packages/shared/src/node/runtimeMemoryBudget.test.ts",
  "packages/shared/src/node/runtimeMemorySnapshot.test.ts",
  "packages/shared/src/node/boundedWorker.test.ts",
  "packages/shared/src/node/runtimeMemoryTelemetry.test.ts",
  "packages/services/src/domains/session/agent-host/lcodeAgentMemoryBudget.test.ts",
  "packages/services/src/domains/session/agent-host/agentStderrTail.test.ts",
  "apps/lcode-cli/packages/adapters/src/fs/text-range-bounds.test.ts",
  "apps/lcode-cli/packages/adapters/src/fs/file-operations.test.ts",
  "apps/lcode-cli/packages/node-repl-host/src/server.cua-env.test.ts",
  "apps/lcode-cli/packages/node-repl-host/scripts/memory-isolation.test.mjs",
  "apps/lcode-cli/packages/core/src/tool/handlers/adaptive-read.test.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/read-session-context.test.ts",
];
const child = spawn(
  process.execPath,
  ["--import", "tsx", "--test", "--test-concurrency=4", ...tests],
  { cwd: resolve(import.meta.dirname, ".."), windowsHide: true, stdio: "inherit" },
);
child.once("error", () => {
  process.stderr.write("Memory regression entry failed to start.\n");
  process.exitCode = 1;
});
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
