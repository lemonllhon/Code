import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const AGENT_CONTEXT_REVISION = "background-compaction-v2";
export const AGENT_CONTEXT_SOURCE_FILES = [
  "packages/shared/src/node/runtimeMemoryBudget.ts",
  "packages/shared/src/node/runtimeHeapOptions.ts",
  "packages/shared/src/node/boundedWorker.ts",
  "packages/shared/src/node/boundedWorkerBootstrap.mjs",
  "packages/shared/src/node/runtimeMemoryTelemetry.ts",
  "apps/lcode-cli/packages/cli/src/main.ts",
  "apps/lcode-cli/packages/node-repl-host/src/server.ts",
  "apps/lcode-cli/packages/adapters/src/fs/text-range-reader.ts",
  "apps/lcode-cli/packages/cli/scripts/build.mjs",
  "apps/lcode-cli/packages/cli/package.json",
  "scripts/language-server-assets.mjs",
  "apps/lcode-cli/packages/cli/scripts/search-worker-bundle.mjs",
  "apps/lcode-cli/packages/adapters/src/fs/index.ts",
  "apps/lcode-cli/packages/adapters/src/fs/file-system-common.ts",
  "apps/lcode-cli/packages/adapters/src/fs/file-read.ts",
  "apps/lcode-cli/packages/adapters/src/fs/file-write.ts",
  "apps/lcode-cli/packages/adapters/src/fs/search-bounds.ts",
  "apps/lcode-cli/packages/adapters/src/fs/ripgrep-worker.ts",
  "apps/lcode-cli/packages/adapters/src/fs/ripgrep-worker-entry.ts",
  "apps/lcode-cli/packages/adapters/src/fs/ripgrep-worker-runtime.ts",
  "apps/lcode-cli/packages/adapters/src/fs/ripgrep-native.ts",
  "apps/lcode-cli/packages/adapters/src/fs/ripgrep-search.ts",
  "apps/lcode-cli/packages/adapters/src/fs/ripgrep-file-search.ts",
  "apps/lcode-cli/packages/adapters/src/fs/text-search-output.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/grep.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/glob.ts",
  "apps/lcode-cli/packages/contracts/src/model/invocation-context.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact.ts",
  "apps/lcode-cli/packages/core/src/runtime/helpers/compact.ts",
  "apps/lcode-cli/packages/core/src/runtime/helpers/provider-request-messages.ts",
  "apps/lcode-cli/packages/core/src/context/source-authority.ts",
  "apps/lcode-cli/packages/core/src/context/runtime-model-context.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/target-completion-verification.ts",
  "apps/lcode-cli/packages/core/src/compact/prompt.ts",
  "apps/lcode-cli/packages/core/src/memory/recall/project-memory-recall.ts",
  "apps/lcode-cli/packages/core/src/memory/review-generation.ts",
  "apps/lcode-cli/packages/core/src/memory/review-verification.ts",
  "apps/lcode-cli/packages/core/src/session-context/session-history-auto-recall.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-background.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-background-context.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-background-store.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-background-idle.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/resume.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/turn-complete.ts",
  "apps/lcode-cli/packages/core/src/compact/background-candidate.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/turn-loop.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/runtime-foreground-execution.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/rewind-message.ts",
  "apps/lcode-cli/packages/core/src/runtime/agent-runtime-close.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/runtime-model.ts",
  "apps/lcode-cli/packages/core/src/compact/background-admission.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-active-request.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-active-commit.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact-native-context.ts",
  "apps/lcode-cli/packages/core/src/compact/tool-result-folding.ts",
  "apps/lcode-cli/packages/core/src/compact/tool-result-reference.ts",
  "apps/lcode-cli/packages/core/src/runtime/helpers/compact-post-reminders.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/microcompact.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/microcompact-store.ts",
  "apps/lcode-cli/packages/core/src/runtime/helpers/archive-projection.ts",
  "apps/lcode-cli/packages/core/src/compact/microcompact.ts",
  "apps/lcode-cli/packages/core/src/agent/message-history-entries.ts",
  "apps/lcode-cli/packages/core/src/agent/session-history-hydrator.ts",
  "apps/lcode-cli/packages/core/src/agent/read-file-state-hydrator.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/tool-part-metadata.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/turn-tool-result-persistence.ts",
  "apps/lcode-cli/packages/core/src/session-context/archived-tool-results.ts",
  "apps/lcode-cli/packages/core/src/tool/handlers/read.ts",
  "apps/lcode-cli/packages/core/src/context/dynamic-sections.ts",
  "apps/lcode-cli/packages/core/src/tool/read-file-state.ts",
  "apps/lcode-cli/packages/contracts/src/tools/read-session-context.ts",
  "apps/lcode-cli/packages/contracts/src/tools/tool-result-metadata.ts",
  "apps/lcode-cli/packages/core/src/compact/tool-result-facts.ts",
  "apps/lcode-cli/packages/adapters/src/model/request-byte-budget.ts",
  "apps/lcode-cli/packages/adapters/src/model/model-execution.ts",
  "apps/lcode-cli/packages/adapters/src/model/runner.ts",
  "apps/lcode-cli/packages/adapters/src/model/native-compaction-model.ts",
  "apps/lcode-cli/packages/adapters/src/model/native-compaction-wire.ts",
];

export async function agentBuildProvenance(root) {
  const hash = createHash("sha256");
  for (const path of AGENT_CONTEXT_SOURCE_FILES) {
    hash
      .update(path)
      .update("\0")
      .update(await readFile(resolve(root, path)))
      .update("\0");
  }
  return { contextRevision: AGENT_CONTEXT_REVISION, contextSourceFingerprint: hash.digest("hex") };
}

export function agentBuildMarker(provenance) {
  return `/* LCODE_AGENT_BUILD:${Buffer.from(JSON.stringify(provenance)).toString("base64")} */`;
}

export function readAgentBuildMarker(bundle) {
  const match = bundle
    .subarray(0, 4096)
    .toString("utf8")
    .match(/LCODE_AGENT_BUILD:([A-Za-z0-9+/=]+)/u);
  if (!match)
    throw new Error(
      "Agent bundle lacks current build provenance; rebuild the Agent before staging",
    );
  const parsed = JSON.parse(Buffer.from(match[1], "base64").toString("utf8"));
  if (
    parsed.contextRevision !== AGENT_CONTEXT_REVISION ||
    !/^[a-f0-9]{64}$/u.test(parsed.contextSourceFingerprint)
  )
    throw new Error("Agent build provenance has an unsupported revision");
  return parsed;
}

export async function verifyAgentBuildProvenance(root, bundle) {
  const actual = readAgentBuildMarker(bundle);
  const expected = await agentBuildProvenance(root);
  if (actual.contextSourceFingerprint !== expected.contextSourceFingerprint)
    throw new Error("Agent bundle context sources are stale; rebuild before staging");
  return { ...actual, bundleSha256: createHash("sha256").update(bundle).digest("hex") };
}
