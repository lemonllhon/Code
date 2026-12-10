import { fileURLToPath } from "node:url";
import { spawnCommand, resolveRunCommand } from "./spawn-command.mjs";
import { withPinnedNodePath } from "./mise-toolchain-env.mjs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const env = withPinnedNodePath(process.env, process.execPath);
function run(command, args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnCommand(command, args, {
      cwd,
      env: { ...env, ...extraEnv },
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`Side chat verification exited ${code}`)),
    );
  });
}
const pnpm = resolveRunCommand("pnpm", { env, nodeExecutablePath: process.execPath });
const benchmark = process.argv.includes("--benchmark");
try {
  const packages = benchmark
    ? ["@lcode/contracts", "@lcode/core", "@lcode/adapters"]
    : ["@lcode/contracts"];
  await run(pnpm.command, [
    ...pnpm.args,
    "--dir",
    "apps/lcode-cli",
    ...packages.flatMap((name) => ["--filter", name]),
    "build",
  ]);
  if (benchmark) {
    await run(process.execPath, [
      "--expose-gc",
      "--import",
      "tsx",
      "apps/lcode-cli/packages/bootstrap/scripts/selection-context-benchmark.mjs",
    ]);
  } else {
    await run(
      process.execPath,
      [
        "--import",
        "tsx",
        "--test",
        "apps/lcode-cli/packages/adapters/src/storage/session-store/selection-context.test.ts",
        "apps/lcode-cli/packages/adapters/src/storage/session-store/selection-context-reference-parents.test.ts",
        "apps/lcode-cli/packages/adapters/src/storage/session-store/store-transactions.test.ts",
        "apps/lcode-cli/packages/adapters/src/storage/session-store/migration-runner.test.ts",
        "apps/lcode-cli/packages/core/src/runtime/methods/selection-side-context.test.ts",
        "apps/lcode-cli/packages/bootstrap/src/lcode-protocol/selection-side-registration.test.ts",
        "apps/lcode-cli/packages/bootstrap/src/lcode-protocol/selection-side-projection.test.ts",
        "packages/ui/src/features/conversation/model/selectionSideChatCreation.test.ts",
        "packages/ui/src/features/conversation/timeline/selectionSideChatRecovery.test.ts",
        "packages/ui/src/features/app-shell/side-pane/SidePaneToolNavigation.test.tsx",
        "packages/ui/src/features/app-shell/side-pane/sidePaneTabDescription.test.ts",
        "packages/web/test/side-chat-navigation.test.mjs",
        "packages/web/test/side-pane-tab-usability.test.mjs",
      ],
      { TSX_TSCONFIG_PATH: "packages/ui/tsconfig.json" },
    );
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
