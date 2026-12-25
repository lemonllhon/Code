import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const CONTEXT_COMPRESSION_TESTS = Object.freeze([
  "scripts/workflow-continuation-recovery.test.mjs",
  "scripts/workflow-transcript-recovery.test.mjs",
  "scripts/context-compression-diagnostics.test.mjs",
  "scripts/context-compression-acceptance.test.mjs",
  "scripts/agent-build-provenance.test.mjs",
  "scripts/bench-context-compression.test.mjs",
  "apps/lcode-cli/packages/contracts/src/model/invocation-context.test.ts",
  "apps/lcode-cli/packages/core/src/compact/background-candidate.test.ts",
  "apps/lcode-cli/packages/core/src/compact/tool-result-folding.test.ts",
  "apps/lcode-cli/packages/core/src/compact/tool-result-reference.test.ts",
  "apps/lcode-cli/packages/core/src/agent/message-history.test.ts",
  "apps/lcode-cli/packages/core/src/session-context/archived-tool-results.test.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/bash-model-content.test.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/bash-read.test.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/adaptive-read.test.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/edit-read-recovery.test.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/read-session-context.test.ts",
  "apps/lcode-cli/packages/core/src/tool/project-routing.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/edit-read-recovery.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/turn-read-budget.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/turn-todo-review.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/todo-completion.integration.test.ts",
  "apps/lcode-cli/packages/core/src/session-context/context-capsule.integration.test.ts",
  "apps/lcode-cli/packages/core/src/session-context/session-history-search.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/background-first-send.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/runtime-model-context.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/helpers/historical-runtime-context.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/helpers/historical-assistant-projection.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/helpers/assistant-history-boundaries.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/helpers/assistant-history-recovery.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/helpers/compact-post-reminders.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/assistant-history.integration.test.ts",
  "apps/lcode-cli/packages/core/src/memory/historical-runtime-review.test.ts",
  "apps/lcode-cli/packages/core/src/memory/recall/recall-presentation.test.ts",
  "apps/lcode-cli/packages/core/src/session-context/session-history-auto-recall.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/model-runtime-headers.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/context-compression.integration.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/turn-memory-recall.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/turn-memory-policy.integration.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/turn-directory-instructions.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-cold-retry.integration.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-native-background.integration.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-failure-policy.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/media-offload-and-model-switch-compact.test.ts",
  "apps/lcode-cli/packages/adapters/src/model/background-retry-budget.test.ts",
  "apps/lcode-cli/packages/adapters/src/model/native-compaction.test.ts",
  "apps/lcode-cli/packages/adapters/src/model/native-compaction-context.test.ts",
  "apps/lcode-cli/packages/adapters/src/model/runner-runtime-headers.test.ts",
  "apps/lcode-cli/packages/adapters/src/model/runner-failover-yield.test.ts",
  "apps/lcode-cli/packages/adapters/src/model/runner-event-order.test.ts",
  "apps/lcode-cli/packages/adapters/src/model/request-byte-budget.test.ts",
  "apps/lcode-cli/packages/adapters/src/model/cache-usage-wire.test.ts",
  "apps/lcode-cli/packages/adapters/src/model/cache-usage-evidence.test.ts",
  "apps/lcode-cli/packages/bootstrap/integration-tests/background-compact-durable.integration.test.ts",
  "apps/lcode-cli/packages/bootstrap/integration-tests/microcompact-durable.integration.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/local-ttft-preparation.test.ts",
  "packages/shared/src/domains/session/localTtftPreparation.test.ts",
  "packages/desktop/src/main/telemetry/localTtftSummary.test.ts",
]);

export async function runContextCompressionTests(args = []) {
  if (args.length && !(args.length === 1 && args[0] === "--list"))
    throw new Error("Only --list is supported");
  const root = resolve(import.meta.dirname, "..");
  await Promise.all(CONTEXT_COMPRESSION_TESTS.map((path) => access(resolve(root, path))));
  if (args[0] === "--list") {
    process.stdout.write(`${JSON.stringify(CONTEXT_COMPRESSION_TESTS, null, 2)}\n`);
    return 0;
  }
  return await new Promise((resolveCode, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--test", "--test-concurrency=4", ...CONTEXT_COMPRESSION_TESTS],
      { cwd: root, windowsHide: true, stdio: "inherit" },
    );
    child.once("error", reject);
    child.once("exit", (code) => resolveCode(code ?? 1));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = await runContextCompressionTests(process.argv.slice(2));
  } catch {
    process.stderr.write("Context regression entry failed; verify dependencies and test paths.\n");
    process.exitCode = 1;
  }
}
