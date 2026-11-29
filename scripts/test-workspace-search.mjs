import { spawn } from "node:child_process";
import { resolve } from "node:path";

// 固定的离线回归入口，不调用供应商 API，不依赖桌面正在运行。
const tests = [
  "apps/lcode-cli/packages/cli/scripts/search-worker-bundle.test.mjs",
  "apps/lcode-cli/packages/adapters/src/fs/search.test.ts",
  "apps/lcode-cli/packages/adapters/src/fs/search-bounds.test.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/scoped-search.test.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/path-recovery.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/path-tool-recovery.test.ts",
  "apps/lcode-cli/packages/core/src/tool/executor/search-isolation.test.ts",
  "apps/lcode-cli/packages/core/src/tool/executor/concurrency.test.ts",
  "scripts/agent-build-provenance.test.mjs",
];
const child = spawn(
  process.execPath,
  ["--import", "tsx", "--test", "--test-concurrency=4", ...tests],
  {
    cwd: resolve(import.meta.dirname, ".."),
    windowsHide: true,
    stdio: "inherit",
  },
);
child.once("error", () => {
  process.stderr.write("Search regression entry failed to start.\n");
  process.exitCode = 1;
});
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
