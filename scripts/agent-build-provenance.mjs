import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const AGENT_CONTEXT_REVISION = "background-compaction-v2";
export const AGENT_CONTEXT_SOURCE_FILES = [
  "apps/lcode-cli/packages/contracts/src/model/invocation-context.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/compact.ts",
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
