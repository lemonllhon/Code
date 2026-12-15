import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRootTraceContext, createSessionId } from "@lcode/contracts";
import {
  buildRoleTeamRosterOverlay,
  createBuiltInExploreAgentProfile,
  createBuiltInGeneralPurposeAgentProfile,
  createExploreSubagentPort,
  type AgentProfile,
} from "./index.js";
import { systemReminderAttachmentEntry } from "../agent/message-history.js";
import { buildRuntimeModeReminderBody } from "../runtime/helpers/runtime-reminders.js";
import { filterTurnRecallOverlayEntries } from "../runtime/methods/turn-loop-state.js";

test("buildRoleTeamRosterOverlay keeps direct handling even in fresh sessions with no specialists", () => {
  const builtIns = [createBuiltInGeneralPurposeAgentProfile(), createBuiltInExploreAgentProfile()];
  for (const autoRoleDelegation of [true, false]) {
    const body = buildRoleTeamRosterOverlay({ profiles: builtIns, autoRoleDelegation });
    assert.match(body, /Handle tasks directly/u);
    assert.doesNotMatch(body, /auto-delegation enabled/u);
  }
});

test("buildRoleTeamRosterOverlay includes built-in specialist roles, reflects auto/manual modes, and uses writable_paths", () => {
  const profiles: AgentProfile[] = [
    createBuiltInGeneralPurposeAgentProfile(),
    {
      name: "reviewer",
      description: "代码审查专家",
      source: "built-in",
      permissionMode: "plan",
      systemPrompt: "只读审查",
      disallowedTools: ["Edit", "Write", "NotebookEdit"],
    },
    {
      name: "frontend",
      description: "前端工程师",
      source: "project",
      tools: ["Bash", "ApplyPatch"],
      systemPrompt: "实现页面与组件",
    },
  ];

  const autoBody = buildRoleTeamRosterOverlay({ profiles, autoRoleDelegation: true });
  assert.ok(autoBody);
  assert.match(autoBody, /auto-delegation enabled/u);
  assert.match(autoBody, /2 or more independent/u);
  assert.match(autoBody, /single-agent/u);
  assert.doesNotMatch(autoBody, /CreateWorkflow/u);
  assert.match(autoBody, /Routing discipline:/u);
  assert.doesNotMatch(autoBody, /`(?:tester|architect|researcher)`/u);
  assert.match(autoBody, /writable_paths/u);
  assert.match(autoBody, /- reviewer \[read-only\]: 代码审查专家/u);
  assert.match(autoBody, /- frontend: 前端工程师/u);

  const manualBody = buildRoleTeamRosterOverlay({ profiles, autoRoleDelegation: false });
  assert.ok(manualBody);
  assert.match(manualBody, /manual mode/u);
  assert.match(manualBody, /frontend, reviewer/u);
});

test("createExploreSubagentPort resolves newly added user roles dynamically via getProfiles", async () => {
  const dynamicProfiles: AgentProfile[] = [];
  const seenAgentTypes: string[] = [];
  const outputRootDir = await mkdtemp(join(tmpdir(), "lcode-role-roster-test-"));

  try {
    const port = createExploreSubagentPort({
      outputRootDir,
      getProfiles: () => dynamicProfiles,
      emitParentEvent: async () => {},
      runExploreAgent: async (request) => {
        seenAgentTypes.push(request.profile.name);
        return {
          response: `handled by ${request.profile.name}`,
          traceId: request.traceContext.traceId,
          events: [],
        };
      },
    });

    // 启动后动态新增用户自定义角色，无需重建 port
    dynamicProfiles.push({
      name: "product_manager",
      description: "产品经理",
      source: "user",
      systemPrompt: "梳理需求与验收标准",
      disallowedTools: ["Edit", "Write", "NotebookEdit"],
    });

    const output = await port.run({
      sessionId: createSessionId("sess_role_roster"),
      parentToolCallId: "tool_role_roster_1",
      agentType: "product_manager",
      description: "review acceptance criteria",
      prompt: "Review requirements",
      workingDirectory: process.cwd(),
      workspaceRoot: process.cwd(),
      trace: createRootTraceContext(),
    });

    assert.equal(output.status, "completed");
    assert.deepEqual(seenAgentTypes, ["product_manager"]);
  } finally {
    await rm(outputRootDir, { recursive: true, force: true });
  }
});

test("filterTurnRecallOverlayEntries keeps canonical role_team_roster for KV-Cache while excluding turn_budget_wrapup", () => {
  const userEntry = {
    kind: "message" as const,
    message: { role: "user" as const, content: "implement feature" },
  };
  const rosterEntry = systemReminderAttachmentEntry("role_team_roster", "Active specialist roles");
  const wrapUpEntry = systemReminderAttachmentEntry("turn_budget_wrapup", "Final turn budget");

  const filtered = filterTurnRecallOverlayEntries([userEntry, rosterEntry, wrapUpEntry]);
  assert.deepEqual(filtered, [userEntry, rosterEntry]);
});

test("buildRuntimeModeReminderBody emits concise read-only reminder for child runtimes without ExitPlanMode workflow", () => {
  const childReminder = buildRuntimeModeReminderBody([], "build", true, true);
  assert.ok(childReminder);
  assert.match(childReminder, /Read-only plan permission mode is active for this subagent/u);
  assert.doesNotMatch(childReminder, /ExitPlanMode|AskUserQuestion|Launch up to/u);

  const mainReminder = buildRuntimeModeReminderBody([], "build", true, false);
  assert.ok(mainReminder);
  assert.match(mainReminder, /ExitPlanMode/u);
});
