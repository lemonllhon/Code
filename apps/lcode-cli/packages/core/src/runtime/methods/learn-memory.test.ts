import assert from "node:assert/strict";
import test from "node:test";
import { parseSessionMemoryCommand } from "../helpers/commands.js";
import { projectLearnMemoryTools } from "./learn-memory-tools.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ModelToolContract, FileSystemPort, TraceContext } from "@lcode/contracts";

test("joint learning can only be requested by a real, standalone user command", () => {
  const raw = "/learn --memory";
  assert.deepEqual(parseSessionMemoryCommand(raw), { kind: "learn", focus: "" });
  assert.deepEqual(parseSessionMemoryCommand("prompt", { displayInput: raw + " CI" }), {
    kind: "learn",
    focus: "CI",
  });
  assert.deepEqual(parseSessionMemoryCommand("/memory --memory"), {
    kind: "memory",
    focus: "--memory",
  });
  for (const input of ["/learn", raw + "-extra", raw + " --apply", "/learn --review --memory"])
    assert.equal(parseSessionMemoryCommand(input), undefined);
  for (const options of [
    { inputSource: "background_task" },
    { inputVisibility: "model-only" },
    { automationId: "job" },
  ])
    assert.equal(parseSessionMemoryCommand(raw, options), undefined);
});

test("joint tool limits follow the routed member and cannot be widened in plan mode", async () => {
  const entry = {};
  const runtime = {
    config: { mode: "yolo", planEnabled: false },
    registry: { get: () => entry },
    memoryRoot: "/project/private-notes",
  };
  const scope = projectLearnMemoryTools(
    runtime as unknown as AgentRuntimeInternal,
    ["Read", "Write", "Edit", "ManagePromptConfig", "MemoryMaintenance", "Bash"].map(
      (name) => ({ name }) as ModelToolContract,
    ),
  );
  const check = (file_path: string, root = "/project") =>
    scope.allowFile!({
      name: "Write",
      input: { file_path },
      workspaceRoot: root,
      workingDirectory: root,
      trace: {} as TraceContext,
      fs: {
        stat: async ({ path }: { path: string }) => ({
          kind: path.endsWith("AGENTS.md")
            ? "missing"
            : path.endsWith("link")
              ? "symlink"
              : "directory",
          symlinkChecked: true,
        }),
      } as unknown as FileSystemPort,
    });
  for (const file of [
    "../other/AGENTS.md",
    "/project/private-notes/AGENTS.md",
    ".lcode/memory/AGENTS.md",
    "link/AGENTS.md",
    "/server/AGENTS.md",
  ])
    assert.equal(await check(file), false, file);
  assert.equal(await check("sub/AGENTS.md"), true);
  assert.equal(await check("/server/AGENTS.md", "/server"), true);
  assert.equal(await check("..\\elsewhere\\AGENTS.md", "D:\\work"), false);
  assert.equal(await check("D:\\work\\client\\AGENTS.md", "D:\\work"), true);
  assert.equal(scope.admit("Bash", {}), "not_exposed");
  assert.equal(scope.admit("MemoryMaintenance", { action: "delete_empty" }), "not_exposed");
  assert.equal(scope.admit("MemoryMaintenance", { action: "retire_invalid" }), "not_exposed");
  assert.equal(
    scope.admit("ManagePromptConfig", { action: "apply", target: "binding" }),
    "not_exposed",
  );
  runtime.config.planEnabled = true;
  assert.equal(
    scope.admit("ManagePromptConfig", { action: "apply", target: "personalRule" }),
    "not_exposed",
  );
  assert.equal(scope.admit("MemoryMaintenance", { action: "write" }), "not_exposed");
  assert.equal(scope.admit("Edit", { file_path: "AGENTS.md" }), "not_exposed");
  assert.equal(scope.admit("MemoryMaintenance", { action: "session" }), undefined);
  assert.equal(scope.admit("ManagePromptConfig", { action: "inspect" }), undefined);
});
