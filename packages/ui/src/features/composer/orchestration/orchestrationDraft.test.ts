import test from "node:test";
import assert from "node:assert/strict";
import {
  taskOrchestrationSchema,
  type OrchestrationTask,
  type TaskOrchestration,
} from "@lcode/shared/lcode-protocol-v4";
import {
  acceptDraft,
  buildPlanSummaryText,
  clearDraftPlan,
  editTask,
  extractTaskMentions,
  importOrchestrationDraft,
  moveTask,
  moveTaskToStage,
  promoteDraft,
  pruneAttachmentScopes,
  readDraft,
  removeTask,
  resetDraft,
  resolveOrchestrationForSubmission,
  saveDraft,
  scopeKey,
  setAttachmentScopeShared,
  toggleAttachmentScopeTask,
} from "./orchestrationDraft.js";
import { buildOrchestrationPresets } from "./orchestrationPresets.js";

const task = (id: string): OrchestrationTask => ({ id, task: id, kind: "agent", role: "backend" });
const plan: TaskOrchestration = { mode: "steps", stages: [[task("api")], [task("review")]] };

test("insert, fan out, split, move and drag-reorder tasks without mutating original snapshot", () => {
  const extended = editTask(plan, task("ui"), 0, true);
  assert.deepEqual(
    extended.stages[0]?.map((t) => t.id),
    ["api", "ui"],
  );
  assert.deepEqual(
    moveTask(extended, "ui", "split").stages.map((s) => s.length),
    [1, 1, 1],
  );
  const first = editTask(extended, { ...task("plan"), kind: "main", role: undefined }, 0);
  const moved = moveTask(first, "review", "up");
  assert.deepEqual(
    moved.stages.map((s) => s.map((t) => t.id)),
    [["plan"], ["review"], ["api", "ui"]],
  );
  const draggedParallel = moveTaskToStage(moved, "review", 2, "parallel");
  assert.deepEqual(
    draggedParallel.stages.map((s) => s.map((t) => t.id)),
    [["plan"], ["api", "ui", "review"]],
  );
  const draggedBefore = moveTaskToStage(draggedParallel, "review", 0, "before");
  assert.deepEqual(
    draggedBefore.stages.map((s) => s.map((t) => t.id)),
    [["review"], ["plan"], ["api", "ui"]],
  );
  // 同一阶段禁止并入第二个 main 任务
  const twoMains: TaskOrchestration = {
    mode: "steps",
    stages: [[{ id: "m1", kind: "main", task: "m1" }], [{ id: "m2", kind: "main", task: "m2" }]],
  };
  assert.equal(moveTaskToStage(twoMains, "m2", 0, "parallel"), twoMains);

  const edited = editTask(moved, { ...task("ui"), task: "UI change" }, 0);
  assert.equal(edited.stages[2]?.[1]?.task, "UI change");
  assert.deepEqual(
    removeTask(edited, "review").stages.map((s) => s.length),
    [1, 2],
  );
  assert.equal(buildPlanSummaryText(plan), "1. api\n2. review");
  assert.deepEqual(
    plan.stages.map((s) => s.length),
    [1, 1],
  );
});

test("draft isolation, autoExit default, opt-out stay-open, clearDraftPlan and stale ACK", () => {
  const key = scopeKey("/w", " host-a ", "new");
  assert.equal(key, scopeKey("/other", "host-a", "new"));
  assert.notEqual(key, scopeKey("/w", "host-b", "new"));
  importOrchestrationDraft("/w", "host-a", "new", plan);
  assert.equal(readDraft(key).enabled, true);
  assert.equal(readDraft(key).autoExit, true);
  const oldPlan = readDraft(key).plan;
  saveDraft(key, { ...readDraft(key), enabled: false });
  acceptDraft(key, undefined);
  assert.equal(readDraft(key).plan, oldPlan);
  saveDraft(key, { ...readDraft(key), enabled: true, plan: editTask(plan, task("docs"), 2) });
  acceptDraft(key, oldPlan);
  const next = readDraft(key).plan;
  assert.equal(next.stages.length, 3);
  promoteDraft("/w", "host-a", "new", "real");
  acceptDraft(key, next);
  assert.equal(readDraft(key).enabled, false);
  // 默认 autoExit=true：非空计划发送被接受后清空计划并退出编排模式
  const promotedKey = scopeKey("/w", "host-a", "real");
  const promoted = readDraft(promotedKey);
  assert.equal(promoted.enabled, false);
  assert.deepEqual(promoted.plan.stages, []);
  assert.equal(readDraft(scopeKey("/w", "host-b", "real")).enabled, false);

  // 关闭 autoExit 后，消费计划但模式留在当前会话
  saveDraft(promotedKey, {
    enabled: true,
    collapsed: false,
    autoExit: false,
    editingTarget: "goal",
    goalText: "",
    attachmentScopes: {},
    plan,
  });
  acceptDraft(promotedKey, plan);
  const continuous = readDraft(promotedKey);
  assert.equal(continuous.enabled, true);
  assert.equal(continuous.autoExit, false);
  assert.deepEqual(continuous.plan.stages, []);

  // clearDraftPlan 只清空计划条目，保留开启态与 autoExit 选择
  saveDraft(promotedKey, {
    enabled: true,
    collapsed: true,
    autoExit: false,
    editingTarget: "api",
    goalText: "keep goal",
    attachmentScopes: { img1: ["api"] },
    plan,
  });
  clearDraftPlan(promotedKey);
  const cleared = readDraft(promotedKey);
  assert.equal(cleared.enabled, true);
  assert.equal(cleared.collapsed, false);
  assert.equal(cleared.autoExit, false);
  assert.equal(cleared.editingTarget, "goal");
  assert.equal(cleared.goalText, "keep goal");
  assert.deepEqual(cleared.attachmentScopes, {});
  assert.deepEqual(cleared.plan.stages, []);
});

test("new task clears the unsent scope while keeping existing sessions", () => {
  const key = scopeKey("/w", undefined, "new");
  importOrchestrationDraft("/w", undefined, "new", plan);
  importOrchestrationDraft("/w", undefined, "active", plan);
  resetDraft(key);
  assert.equal(readDraft(key).enabled, false);
  assert.deepEqual(readDraft(key).plan.stages, []);
  assert.deepEqual(readDraft(scopeKey("/w", undefined, "active")).plan, plan);
});

test("buildOrchestrationPresets generates schema-valid plans adapted to available capabilities", () => {
  const roles = new Map([
    ["backend", "后端工程师"],
    ["frontend", "前端工程师"],
    ["reviewer", "代码审查专家"],
  ]);
  const presetsWithWf = buildOrchestrationPresets({
    t: (k) => k,
    roles,
    workflows: true,
    choices: [],
  });
  assert.equal(presetsWithWf.length, 3);
  for (const preset of presetsWithWf) {
    const built = preset.build();
    assert.equal(taskOrchestrationSchema.safeParse(built).success, true);
  }
  assert.equal(presetsWithWf[0]!.build().stages[2]?.[0]?.kind, "workflow");

  const presetsNoWf = buildOrchestrationPresets({
    t: (k) => k,
    roles,
    workflows: false,
    choices: [],
  });
  for (const preset of presetsNoWf) {
    const built = preset.build();
    assert.equal(taskOrchestrationSchema.safeParse(built).success, true);
    assert.equal(
      built.stages.flat().some((item) => item.kind === "workflow"),
      false,
    );
  }
});

test("multi-step attachment scoping, mention extraction, and goal inheritance resolve cleanly", () => {
  assert.deepEqual(extractTaskMentions("Check @DESIGN.md and @src/app.tsx and @DESIGN.md"), [
    "@DESIGN.md",
    "@src/app.tsx",
  ]);

  let scopes: Record<string, string[]> = {};
  scopes = toggleAttachmentScopeTask(scopes, "img-1", "ui");
  scopes = toggleAttachmentScopeTask(scopes, "img-1", "review");
  assert.deepEqual(scopes["img-1"], ["ui", "review"]);
  scopes = toggleAttachmentScopeTask(scopes, "img-1", "review");
  assert.deepEqual(scopes["img-1"], ["ui"]);
  scopes = setAttachmentScopeShared(scopes, "img-1");
  assert.equal("img-1" in scopes, false);

  const pruned = pruneAttachmentScopes(
    { "img-1": ["ui", "deleted"], "img-2": ["api"] },
    new Set(["ui", "api"]),
    new Set(["img-1"]),
  );
  assert.deepEqual(pruned, { "img-1": ["ui"] });

  const draftPlan = {
    mode: "steps" as const,
    stages: [
      [
        { id: "ui", kind: "agent" as const, role: "frontend", task: "" },
        { id: "api", kind: "agent" as const, role: "backend", task: "Build API" },
      ],
    ],
  };
  const resolved = resolveOrchestrationForSubmission({
    plan: draftPlan,
    goalText: "Rebuild settings page using mockup",
    attachments: [
      { id: "img-1", filename: "mockup.png", isImage: true },
      { id: "doc-1", filename: "spec.md", isImage: false },
    ],
    attachmentScopes: { "img-1": ["ui", "api"] },
    formatInheritedTask: (item) => `Inherit as ${item.role ?? item.kind}`,
    formatAttachmentRef: (files) => `[Attached: ${files.join(", ")}]`,
  });
  assert.deepEqual(resolved.emptyTaskIds, []);
  assert.equal(resolved.plan.stages[0]?.[0]?.task, "Inherit as frontend\n[Attached: mockup.png]");
  assert.equal(resolved.plan.stages[0]?.[1]?.task, "Build API\n[Attached: mockup.png]");
  assert.equal(taskOrchestrationSchema.safeParse(resolved.plan).success, true);

  const missingGoal = resolveOrchestrationForSubmission({
    plan: draftPlan,
    goalText: "",
    attachments: [],
    attachmentScopes: {},
    formatInheritedTask: () => "unused",
    formatAttachmentRef: () => "",
  });
  assert.deepEqual(missingGoal.emptyTaskIds, ["ui"]);
});
