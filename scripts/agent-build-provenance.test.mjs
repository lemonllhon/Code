import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, realpath, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  AGENT_CONTEXT_SOURCE_FILES,
  agentBuildProvenance,
  agentBuildMarker,
  verifyAgentBuildProvenance,
} from "./agent-build-provenance.mjs";
import { copyAgentProvenanceInputs } from "./agent-build-provenance.fixture.mjs";

test("Agent provenance rejects old and stale bundles, independently of platform and product version", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "lcode-provenance-"));
  t.after(async () => {
    assert.ok(root.startsWith(base + sep));
    await rm(root, { recursive: true, force: true });
  });
  await copyAgentProvenanceInputs(root);
  await assert.rejects(
    verifyAgentBuildProvenance(root, Buffer.from("old bundle")),
    /lacks current build provenance/,
  );
  const provenance = await agentBuildProvenance(root);
  const bundle = Buffer.from(`${agentBuildMarker(provenance)}\nfixture-code`);
  const verified = await verifyAgentBuildProvenance(root, bundle);
  assert.equal(verified.contextRevision, "background-compaction-v2");
  assert.match(verified.bundleSha256, /^[a-f0-9]{64}$/u);
  const changed = await verifyAgentBuildProvenance(
    root,
    Buffer.concat([bundle, Buffer.from("changed")]),
  );
  assert.notEqual(
    changed.bundleSha256,
    verified.bundleSha256,
    "copied bundle byte identity must detect mutation",
  );
  const source = join(root, AGENT_CONTEXT_SOURCE_FILES[0]);
  await writeFile(source, `${await readFile(source, "utf8")}\n// new context source\n`);
  await assert.rejects(verifyAgentBuildProvenance(root, bundle), /sources are stale/);
});

test("invocation, model and isolated search build changes invalidate staged Agent provenance", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "lcode-context-provenance-"));
  t.after(async () => {
    assert.ok(root.startsWith(base + sep));
    await rm(root, { recursive: true, force: true });
  });
  await copyAgentProvenanceInputs(root);
  const bundle = Buffer.from(agentBuildMarker(await agentBuildProvenance(root)));
  for (const path of [
    "apps/lcode-cli/packages/core/src/runtime/helpers/provider-assistant-history.ts",
    "apps/lcode-cli/packages/core/src/runtime/helpers/provider-request-messages.ts",
    "apps/lcode-cli/packages/core/src/context/assistant-paragraph-index.ts",
    "apps/lcode-cli/packages/core/src/context/assistant-prose.ts",
    "apps/lcode-cli/packages/core/src/context/source-authority.ts",
    "apps/lcode-cli/packages/core/src/runtime/methods/target-completion-verification.ts",
    "apps/lcode-cli/packages/contracts/src/model/invocation-context.ts",
    "apps/lcode-cli/packages/adapters/src/model/runner.ts",
    "apps/lcode-cli/packages/adapters/src/model/native-compaction-model.ts",
    "apps/lcode-cli/packages/adapters/src/fs/ripgrep-worker.ts",
    "apps/lcode-cli/packages/adapters/src/fs/ripgrep-worker-runtime.ts",
    "apps/lcode-cli/packages/cli/scripts/search-worker-bundle.mjs",
    "apps/lcode-cli/packages/cli/scripts/build.mjs",
  ]) {
    assert.ok(AGENT_CONTEXT_SOURCE_FILES.includes(path));
    const file = join(root, path);
    const original = await readFile(file, "utf8");
    await writeFile(file, `${original}\n// fixture invocation change\n`);
    await assert.rejects(verifyAgentBuildProvenance(root, bundle), /sources are stale/);
    await writeFile(file, original);
  }
});
