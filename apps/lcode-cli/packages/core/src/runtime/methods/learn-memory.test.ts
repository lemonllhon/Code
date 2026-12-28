import assert from "node:assert/strict";
import test from "node:test";
import { parseSessionMemoryCommand } from "../helpers/commands.js";
import { learnMemoryInstructions, projectLearnMemoryTools } from "./learn-memory-tools.js";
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

test("joint tool hints route memory to the active inventory and never suggest discovery", () => {
  const entry = {};
  const runtime = {
    config: { mode: "yolo", planEnabled: false, language: "en-US" },
    registry: { get: () => entry },
    memoryRoot: "D:\\repo\\.lcode\\memory",
  } as unknown as AgentRuntimeInternal;
  const generic = {
    name: "Read",
    description: "Reads any file.",
    inputSchema: {
      type: "object",
      properties: { file_path: { type: "string" }, projectMemberId: { type: "string" } },
    },
  };
  const scope = projectLearnMemoryTools(runtime, [generic], "C:\\profile\\memory");
  const read = scope.tools[0]!;
  assert.match(read.description!, /AGENTS\.md/);
  assert.match(read.description!, /MemoryMaintenance/);
  assert.doesNotMatch(read.description!, /Reads any file/);
  assert.equal(generic.description, "Reads any file.");
  const properties = read.inputSchema.properties as Record<string, { pattern?: string }>;
  assert.deepEqual(properties.projectMemberId, { type: "string" });
  const pattern = new RegExp(properties.file_path!.pattern!);
  assert.ok(pattern.test("D:\\repo\\AGENTS.md") && pattern.test("/repo/AGENTS.md"));
  assert.ok(!pattern.test("/repo/MEMORY.md") && !pattern.test("NOT_AGENTS.md"));
  assert.equal(scope.admit("Read", { file_path: "D:\\repo\\AGENTS.md" }), undefined);
  for (const file_path of ["D:\\repo\\.lcode\\memory\\MEMORY.md", "C:\\profile\\memory\\note.md"]) {
    assert.equal(scope.admit("Read", { file_path }), "not_exposed");
    const hint = scope.explainRejection!("Read", { file_path });
    assert.doesNotMatch(hint, /ToolSearch|not exposed|profile\\|repo\\/);
    if (file_path.startsWith("C:")) {
      assert.match(hint, /alternateDiff/);
      assert.doesNotMatch(hint, /MemoryMaintenance/);
    } else {
      assert.match(hint, /MemoryMaintenance/);
      assert.match(hint, /fileName/);
    }
  }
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
      (name): ModelToolContract => ({ name, inputSchema: {} }),
    ),
    "/project/profile/memory",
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
    "/project/profile/memory/AGENTS.md",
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
  const plan = projectLearnMemoryTools(runtime as unknown as AgentRuntimeInternal, scope.tools);
  const tool = plan.tools.find((item) => item.name === "MemoryMaintenance")!;
  assert.match(tool.description!, /relative fileName/);
  assert.match(JSON.stringify(tool.inputSchema), /"session"/);
  assert.doesNotMatch(JSON.stringify(tool.inputSchema), /"write"|retire_merged/);
  assert.deepEqual(
    plan.tools.map((tool) => tool.name),
    ["Read", "ManagePromptConfig", "MemoryMaintenance"],
  );
  assert.match(learnMemoryInstructions(true), /plan mode.*read-only/i);
  assert.doesNotMatch(
    learnMemoryInstructions(true),
    /request the actual change|use Edit|retire_merged/,
  );
  assert.match(learnMemoryInstructions(false), /request the actual change/);
  assert.equal(
    scope.admit("ManagePromptConfig", { action: "apply", target: "personalRule" }),
    "not_exposed",
  );
  assert.equal(scope.admit("MemoryMaintenance", { action: "write" }), "not_exposed");
  assert.equal(scope.admit("Edit", { file_path: "AGENTS.md" }), "not_exposed");
  assert.equal(scope.admit("MemoryMaintenance", { action: "session" }), undefined);
  assert.equal(scope.admit("ManagePromptConfig", { action: "inspect" }), undefined);
});
