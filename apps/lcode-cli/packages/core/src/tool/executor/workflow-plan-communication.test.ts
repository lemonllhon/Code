import assert from "node:assert/strict";
import test from "node:test";
import { createSessionId, createToolCallId } from "@lcode/contracts";
import { defaultPermissionConfig, PermissionService } from "../../permission/service.js";
import { resolveRuntimeDisallowedTools } from "../../runtime/helpers/tool-allowlist.js";
import { resolveWorkflowActorRuntimePolicy } from "../../subagent/child-runtime-kernel.js";
import { registerBuiltInTools } from "../handlers/index.js";
import { submitResultToolEntry } from "../handlers/submit-result.js";
import { createToolRegistry } from "../registry.js";
import { createToolExecutor } from "./impl.js";
import { resolveRuntimePermissionCapability } from "./permission-capability.js";
import { validateInitialModelToolInput, validateInput } from "./validation.js";

const workspace = { workingDirectory: ".", workspaceRoot: "." };
const strictPlan = new PermissionService({ ...defaultPermissionConfig, strictPlanReadOnly: true });

test("generic submission requires a result and preserves every JSON value kind", () => {
  assert.deepEqual(submitResultToolEntry.inputSchema.required, ["result"]);
  assert.ok(validateInput({}, submitResultToolEntry));
  for (const result of [null, false, 0, "", [], {}]) {
    assert.equal(validateInput({ result }, submitResultToolEntry), undefined);
    assert.equal(validateInitialModelToolInput({ result }, submitResultToolEntry), undefined);
  }
});

for (const mode of ["build", "yolo", "plan"] as const) {
  for (const typed of [true, false]) {
    test(`plan-enabled ${mode} actor can repair then complete a ${typed ? "typed" : "generic"} submission`, async () => {
      const actor = resolveWorkflowActorRuntimePolicy({
        ...workspace,
        actorId: "scout",
        persona: { profile: "Explore" },
        mandatoryDisallowedTools: [],
      });
      assert.equal(actor.effectiveReadOnly, true);
      const registry = createToolRegistry();
      registerBuiltInTools(registry, {
        includeSubmitResult: true,
        submitResultSchema: typed ? { type: "string" } : undefined,
        disallowedTools: resolveRuntimeDisallowedTools({
          taskType: "workflow_child",
          toolDisallowlist: actor.toolDisallowlist,
        }),
      });
      assert.equal(registry.has("ResolveWorkflowQuestion"), false);
      assert.equal(registry.has("Edit"), false);
      const submitted: unknown[] = [];
      const executor = createToolExecutor({
        registry,
        mode,
        sessionId: createSessionId(),
        emitEvent: async () => {},
        permissionService: strictPlan,
        toolOperationAdmission: actor.toolOperationAdmission,
        sessionModePort: {
          getMode: () => mode,
          isPlanEnabled: () => true,
          getPrePlanMode: () => undefined,
          enterPlanMode: async () => assert.fail("unexpected plan change"),
          exitPlanMode: async () => assert.fail("unexpected plan change"),
        },
        workflowSubmitPort: {
          async respond({ result }) {
            submitted.push(result);
            if (result === "ok") return { accept: true };
            return { accept: false, violations: [{ path: "$", expected: "ok", got: "wrong" }] };
          },
        },
      });
      const submit = (input: Record<string, unknown>) =>
        executor.execute({ id: createToolCallId(), name: "submit_result", input });
      assert.equal((await submit({})).success, false);
      const rejected = await submit({ result: "wrong" });
      assert.equal(rejected.success, false);
      assert.equal(rejected.turnControl, undefined);
      const accepted = await submit({ result: "ok" });
      assert.deepEqual(submitted, ["wrong", "ok"]);
      assert.equal(accepted.success, true);
      assert.deepEqual(accepted.turnControl, {
        reason: "subagent_terminal",
        stopTurnAfterResult: true,
      });
    });
  }
}

test("workflow plan communication respects registration, project vetoes and write restrictions", () => {
  const registry = createToolRegistry();
  registerBuiltInTools(registry);
  assert.equal(registry.has("submit_result"), false);
  assert.equal(registry.has("escalate"), false);
  registerBuiltInTools(registry, {
    includeSubmitResult: true,
    includeEscalate: true,
    allowedTools: ["submit_result", "escalate"],
  });
  for (const toolName of ["submit_result", "escalate", "ResolveWorkflowQuestion"]) {
    const entry = registry.get(toolName)!;
    const capability = resolveRuntimePermissionCapability(
      entry,
      {},
      { ...workspace, runtimeScope: "main" },
    );
    const context = { toolName, mode: "plan", riskLevel: "low", input: {} } as const;
    const deny = { deny: [{ toolName }] };
    assert.equal(strictPlan.checkPermission(context, capability, deny).ruleId, "rule.project.deny");
    assert.equal(
      strictPlan.checkPermission(context, capability).ruleId,
      "mode.plan.explicitSessionCapability",
    );
    assert.equal(
      strictPlan.checkPermission(context, { ...capability, allowedInPlanMode: false }).decision,
      "deny",
    );
  }
  for (const toolName of ["Edit", "Write", "ResumeWorkflowRun"]) {
    const entry = registry.get(toolName)!;
    const capability = resolveRuntimePermissionCapability(
      entry,
      {},
      { ...workspace, runtimeScope: "main" },
    );
    const decision = strictPlan.checkPermission(
      { toolName, mode: "plan", riskLevel: "low", input: {} },
      capability,
    );
    assert.equal(decision.decision, "deny", toolName);
  }
});
