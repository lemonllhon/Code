import assert from "node:assert/strict";
import test from "node:test";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parse } from "yaml";
import {
  CONTEXT_COMPRESSION_TESTS,
  runContextCompressionTests,
} from "./test-context-compression.mjs";

const root = resolve(import.meta.dirname, "..");
test("acceptance entry covers real persistence and first send with explicit existing test files", async () => {
  assert.equal(new Set(CONTEXT_COMPRESSION_TESTS).size, CONTEXT_COMPRESSION_TESTS.length);
  for (const path of CONTEXT_COMPRESSION_TESTS) await access(resolve(root, path));
  assert.ok(
    CONTEXT_COMPRESSION_TESTS.some((path) =>
      path.endsWith("background-compact-durable.integration.test.ts"),
    ),
  );
  assert.ok(
    CONTEXT_COMPRESSION_TESTS.some((path) => path.endsWith("background-first-send.test.ts")),
  );
  await assert.rejects(runContextCompressionTests(["--api"]), /Only --list/);
});

test("cross-platform workflow is manual and uses locked toolchain without provider secrets", async () => {
  const source = await readFile(resolve(root, ".github/workflows/context-compression.yml"), "utf8");
  const workflow = parse(source);
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.jobs.context.strategy.matrix.os, [
    "windows-2025",
    "macos-15",
    "ubuntu-24.04",
  ]);
  const steps = workflow.jobs.context.steps;
  const toolchain = await readFile(resolve(root, "mise.toml"), "utf8");
  assert.ok(
    toolchain.includes(
      `node = "${steps.find((step) => step.uses?.startsWith("actions/setup-node@")).with["node-version"]}"`,
    ),
  );
  assert.ok(
    toolchain.includes(
      `pnpm = "${steps.find((step) => step.uses?.startsWith("pnpm/action-setup@")).with.version}"`,
    ),
  );
  assert.ok(steps.some((step) => step.run === "pnpm install --frozen-lockfile"));
  assert.ok(
    steps.findIndex((step) => step.run === "pnpm --dir apps/lcode-cli typecheck") <
      steps.findIndex((step) => step.run === "node scripts/test-context-compression.mjs"),
  );
  assert.ok(!source.includes("secrets."));
});
