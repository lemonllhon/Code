import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  AgentErrorCode,
  ESCALATE_TOOL_NAME,
  SUBMIT_RESULT_TOOL_NAME,
  type ToolOperationAdmissionPort,
} from "@lcode/contracts";
import { buildWorkflowActorIdentitySection } from "../context/sections/workflow-actor.js";
import { resolveBuiltInToolAllowlist } from "../runtime/helpers/tool-allowlist.js";
import { formatTaskNotification } from "../runtime-task/notification.js";
import {
  listBuiltinWorkflowTemplates,
  validateWorkflowArgs,
} from "../tool/handlers/saved-workflows/index.js";
import type { ReadFileStateMap } from "../tool/types.js";
import { createReadFileStateKey } from "../tool/read-file-state.js";
import { SubagentEvidenceIndex } from "./evidence-summary.js";
import {
  READ_ONLY_MUTATING_TOOLS,
  buildWorkflowSeedEvidenceFromRuntime,
  resolveWorkflowActorRuntimePolicy,
} from "./child-runtime-kernel.js";
import { WORKFLOW_ACTOR_ROLES, buildWorkflowActorRoleMixin } from "./policy-mixins.js";

test("resolveWorkflowActorRuntimePolicy enforces Explore readOnly, mandatory disallowances, and skipUserInstructions", () => {
  const policy = resolveWorkflowActorRuntimePolicy({
    actorId: "actor-explore",
    persona: { name: "scout", profile: "Explore", role: "investigate", system: "Trace auth." },
    mandatoryDisallowedTools: ["CreateWorkflow", "AskUserQuestion"],
    workingDirectory: "/repo",
    workspaceRoot: "/repo",
  });

  assert.equal(policy.effectiveReadOnly, true);
  assert.equal(policy.skipUserInstructions, true);
  assert.equal(policy.role, "investigate");
  assert.ok(policy.toolAllowlist && policy.toolAllowlist.includes("Read"));
  for (const tool of [...READ_ONLY_MUTATING_TOOLS, "CreateWorkflow", "AskUserQuestion"]) {
    assert.equal(policy.toolDisallowlist.includes(tool), true, `${tool} must be disallowed`);
  }
  assert.match(policy.personaPrompt ?? "", /Trace auth\./);
});

test("resolveWorkflowActorRuntimePolicy enforces writablePaths scope guard before parent admission lock", async () => {
  let parentLockAcquired = 0;
  const parentAdmission: ToolOperationAdmissionPort = {
    async acquire() {
      parentLockAcquired += 1;
      return () => {};
    },
  };

  const policy = resolveWorkflowActorRuntimePolicy({
    actorId: "actor-worker-1",
    persona: {
      name: "worker-1",
      role: "implement",
      writablePaths: ["src/allowed.ts"],
    },
    mandatoryDisallowedTools: ["CreateWorkflow"],
    workingDirectory: "/repo",
    workspaceRoot: "/repo",
    parentToolOperationAdmission: parentAdmission,
  });

  assert.equal(policy.effectiveReadOnly, false);
  assert.ok(policy.toolOperationAdmission);

  // 允许范围内的修改放行并进入共享父锁
  const release = await policy.toolOperationAdmission.acquire({
    toolName: "Edit",
    toolInput: { file_path: "src/allowed.ts" },
    workingDirectory: "/repo",
    workspaceRoot: "/repo",
  });
  release();
  assert.equal(parentLockAcquired, 1);

  // 越界修改在入父锁前以 WRITE_SCOPE_CONFLICT 阻断
  await assert.rejects(
    () =>
      policy.toolOperationAdmission!.acquire({
        toolName: "Edit",
        toolInput: { file_path: "src/forbidden.ts" },
        workingDirectory: "/repo",
        workspaceRoot: "/repo",
      }),
    (error: unknown) => {
      const ctx = (error as { context?: { code?: string } })?.context;
      return ctx?.code === AgentErrorCode.WRITE_SCOPE_CONFLICT;
    },
  );
  assert.equal(parentLockAcquired, 1, "blocked out-of-scope write must not acquire parent lock");
});

test("resolveBuiltInToolAllowlist preserves submit_result and escalate for allowlisted workflow_child", () => {
  const allowlist = resolveBuiltInToolAllowlist({
    taskType: "workflow_child",
    toolAllowlist: ["Read", "Grep", "Glob"],
  });
  assert.ok(allowlist);
  assert.equal(allowlist.includes("Read"), true);
  assert.equal(allowlist.includes(SUBMIT_RESULT_TOOL_NAME), true);
  assert.equal(allowlist.includes(ESCALATE_TOOL_NAME), true);
});

test("WorkflowActorIdentitySection adapts tool surface for readOnly, role mixins, write scope, and seedEvidence", () => {
  for (const role of WORKFLOW_ACTOR_ROLES) {
    assert.ok(buildWorkflowActorRoleMixin(role), `role ${role} must resolve a mixin`);
  }

  const readOnlySection = buildWorkflowActorIdentitySection({
    name: "reviewer",
    readOnly: true,
    role: "review",
    writablePaths: ["/repo/should-be-ignored.ts"],
    seedEvidence: {
      summary: "Parent already traced auth.ts",
      files: [
        { file_path: "/repo/src/auth.ts", source: "parent_read", excerpt: "export const a = 1;" },
      ],
      generatedAt: "2026-12-06T00:00:00.000Z",
    },
  });
  assert.match(readOnlySection.content, /File editing and writing tools are disabled/);
  assert.doesNotMatch(readOnlySection.content, /# Assigned write scope/);
  assert.match(readOnlySection.content, /# Role policy \(review\)/);
  assert.match(readOnlySection.content, /<workflow_seed_evidence>/);
  assert.match(readOnlySection.content, /does NOT grant edit freshness/);

  const writableSection = buildWorkflowActorIdentitySection({
    name: "worker",
    role: "implement",
    writablePaths: ["/repo/src/a.ts"],
  });
  assert.match(writableSection.content, /reading, searching, editing, running commands/);
  assert.match(writableSection.content, /# Assigned write scope/);
  assert.match(writableSection.content, /# Role policy \(implement\)/);
});

test("buildWorkflowSeedEvidenceFromRuntime reads parent snapshots and subagentEvidenceIndex without partial/write leaks", () => {
  const readFileState: ReadFileStateMap = new Map();
  const fullPath = "/repo/src/clean.ts";
  readFileState.set(createReadFileStateKey(fullPath), {
    path: fullPath,
    content: "export function ok() { return true; }",
    isPartialView: false,
    readAt: new Date("2026-12-06T00:00:00.000Z"),
    sourceTool: "Read",
    revisionId: "rev-1",
  });
  const writtenPath = "/repo/src/written.ts";
  readFileState.set(createReadFileStateKey(writtenPath), {
    path: writtenPath,
    content: "written",
    isPartialView: false,
    readAt: new Date("2026-12-06T00:00:00.000Z"),
    sourceTool: "Write",
  });

  const index = new SubagentEvidenceIndex();
  index.record("agent-1", "ws-1", [
    { file_path: "/repo/src/observed.ts", modified: true, revisionId: "rev-obs" },
  ]);

  const seed = buildWorkflowSeedEvidenceFromRuntime({
    seed: {
      summary: "Investigated auth pipeline",
      files: [{ file_path: "src/clean.ts" }, { file_path: "src/written.ts" }],
      include_subagent_evidence: true,
    },
    readFileState,
    subagentEvidenceIndex: index,
    workingDirectory: "/repo",
    workspaceRoot: "/repo",
    workspaceIdentity: "ws-1",
  });

  assert.ok(seed);
  assert.equal(seed.summary, "Investigated auth pipeline");
  assert.equal(seed.files.length, 2);
  assert.equal(seed.files[0]!.source, "parent_read");
  assert.equal(seed.files[0]!.file_path, fullPath);
  assert.equal(seed.files[1]!.source, "subagent_observed");
  assert.equal(seed.files[1]!.file_path, "/repo/src/observed.ts");
  assert.equal(seed.files[1]!.modified, true);
});

test("listBuiltinWorkflowTemplates discovers all lemon-workflow-plugin templates and validates args", () => {
  const templatesDir = resolve(
    import.meta.dirname,
    "../../../../plugins/lemon-workflow-plugin/templates",
  );
  const templates = listBuiltinWorkflowTemplates([
    { pluginName: "lemon-workflow", dir: templatesDir },
  ]);

  const names = templates.map((item) => item.name).sort();
  assert.deepEqual(names, ["arena", "deep-investigate", "plan-implement-verify", "review-diff"]);

  const reviewTemplate = templates.find((item) => item.name === "review-diff");
  assert.ok(reviewTemplate);
  const validated = validateWorkflowArgs(reviewTemplate.args, {});
  assert.equal(validated.ok, true);
});

test("formatTaskNotification renders <subagent_observed_files> on local_workflow notifications", () => {
  const xml = formatTaskNotification({
    taskId: "run_1",
    taskType: "local_workflow",
    status: "completed",
    runStatus: "completed",
    summary: 'Workflow "Review" completed.',
    result: "Done",
    observedFilesSummary: "- /repo/src/a.ts [modified] (rev:abc123)",
  });
  assert.match(
    xml,
    /<subagent_observed_files>\n- \/repo\/src\/a\.ts \[modified\] \(rev:abc123\)\n<\/subagent_observed_files>/,
  );
});
