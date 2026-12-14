import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSummary } from "@lcode/shared";
import { getEnabledSpecialistRoles, isReadOnlyRoleAgent } from "./ConversationRoleTeamSection.js";
import { buildConversationStatusPanelModel } from "./conversationStatusPanelModel.js";

function makeAgent(patch: Partial<AgentSummary> & Pick<AgentSummary, "id" | "name">): AgentSummary {
  return {
    description: `${patch.name} role`,
    systemPrompt: "prompt",
    path: `/agents/${patch.name}.md`,
    scope: "user",
    source: "user",
    enabled: true,
    ...patch,
  };
}

test("getEnabledSpecialistRoles excludes built-in and disabled roles and prefers workspace scope", () => {
  const roles = getEnabledSpecialistRoles([
    makeAgent({ id: "built-in:Explore", name: "Explore", scope: "built-in", source: "built-in" }),
    makeAgent({ id: "user:user:reviewer", name: "reviewer", description: "user reviewer" }),
    makeAgent({
      id: "user:workspace:reviewer",
      name: "reviewer",
      scope: "workspace",
      description: "workspace reviewer",
    }),
    makeAgent({ id: "user:user:disabled_role", name: "disabled_role", enabled: false }),
    makeAgent({ id: "user:user:architect", name: "architect" }),
  ]);

  assert.deepEqual(
    roles.map((item) => ({ name: item.name, scope: item.scope, description: item.description })),
    [
      { name: "reviewer", scope: "workspace", description: "workspace reviewer" },
      { name: "architect", scope: "user", description: "architect role" },
    ],
  );
});

test("isReadOnlyRoleAgent detects write tool disallowlist and explicit read-only tool sets", () => {
  assert.equal(isReadOnlyRoleAgent({ disallowedTools: ["Edit", "Write", "NotebookEdit"] }), true);
  assert.equal(isReadOnlyRoleAgent({ tools: ["Read", "Grep", "Glob"] }), true);
  assert.equal(isReadOnlyRoleAgent({ tools: ["*"] }), false);
  assert.equal(isReadOnlyRoleAgent({}), false);
});

test("buildConversationStatusPanelModel replaces Todo with Roles and respects office mode", () => {
  const model = buildConversationStatusPanelModel({
    showRolesSection: true,
    autoRoleDelegation: false,
    roleAgents: [
      makeAgent({ id: "user:user:frontend", name: "frontend" }),
      makeAgent({ id: "user:user:backend", name: "backend" }),
    ],
    plan: {
      items: [{ id: "1", content: "duplicate todo", status: "inProgress" }],
      updatedAt: 1,
    },
  });

  assert.equal(model.hasContent, true);
  assert.deepEqual(model.roles, { enabledCount: 2, autoRoleDelegation: false });
  assert.equal("plan" in model, false);

  const officeModel = buildConversationStatusPanelModel({
    isOfficeMode: true,
    showRolesSection: true,
    roleAgents: [makeAgent({ id: "user:user:frontend", name: "frontend" })],
  });
  assert.equal(officeModel.roles, null);
  assert.equal(officeModel.hasContent, false);
});
