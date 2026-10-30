import assert from "node:assert/strict";
import test from "node:test";
import { prepareProtocolExecution } from "./worktree-execution.js";
import { buildWorkspaceRef } from "./workspace.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { createV4SessionHost } from "./v4-bridge-session-host.js";
import { projectContextForDefinition } from "@lcode/shared";

test("preparation repair claims the exact decision without retaining a failed managed environment or MCP", async () => {
  const calls: string[] = [];
  const repair = { bindingId: "binding", decisionId: "decision", issueRevision: 1 };
  const context = {
    requestClient: async (
      method: string,
      params: Record<string, unknown>,
      schema: { parse(value: unknown): unknown },
    ) => {
      calls.push(method);
      if (method === "worktree/preparationCapabilities") return schema.parse({ version: 1 });
      assert.equal(method, "worktree/claimPreparationRepair");
      assert.equal(params.sessionId, "repair-session");
      assert.equal(params.workspaceIdentity, "remote:test:/source");
      return schema.parse({
        ...repair,
        kind: "preparation",
        originWorkspacePath: "/source",
        originWorkspaceIdentity: "remote:test:/source",
        operationId: "decision",
        parentSessionId: "business",
        workspacePath: "/checkout",
        workspaceIdentity: "remote:test:/checkout",
        sourceHead: "base",
        targetHead: "base",
        conflictPaths: [],
      });
    },
  } as unknown as Pick<LCodeProtocolAgentServerContext, "requestClient">;
  const result = await prepareProtocolExecution(context, {
    workspace: {
      ...buildWorkspaceRef({ workspacePath: "/source", workspaceIdentity: "remote:test:/source" }),
      remoteSessionId: "attachment",
    },
    execution: {
      mode: "worktree",
      environmentPolicy: "managed",
      recoveryVersion: 1,
      preparationRepair: repair,
    },
    requestId: "repair-request",
    taskId: "repair-session",
  });
  assert.deepEqual(calls, ["worktree/preparationCapabilities", "worktree/claimPreparationRepair"]);
  assert.equal(result.workspace.workspacePath, "/checkout");
  assert.equal(result.workspace.environmentRef, undefined);
  assert.equal(result.workspace.remoteSessionId, "attachment");
  assert.equal(result.worktreeRepair?.bindingId, repair.bindingId);
  assert.deepEqual(result.mcpServers, []);
});

test("unsupported preparation decisions fail before creating or claiming a checkout", async () => {
  let calls = 0;
  const context = {
    requestClient: async () => {
      calls++;
      throw new Error("method unavailable");
    },
  } as unknown as Pick<LCodeProtocolAgentServerContext, "requestClient">;
  await assert.rejects(
    prepareProtocolExecution(context, {
      workspace: buildWorkspaceRef({ workspacePath: "/source" }),
      taskId: "business",
      requestId: "request",
      execution: { mode: "worktree", recoveryVersion: 1 },
    }),
    /unavailable/,
  );
  assert.equal(calls, 1);
});

test("CLI settles a repair independently of the UI and keeps its association when settlement is interrupted", async () => {
  const record = {
    workspace: { originWorkspacePath: "/source", originWorkspaceIdentity: "source-identity" },
    preparationRepair: {
      kind: "preparation",
      bindingId: "binding",
      issueRevision: 1,
      decisionId: "decision",
    },
  };
  let offline = true;
  const calls: Record<string, unknown>[] = [];
  const context = {
    sessions: new Map([["repair", record]]),
    logger: { warn() {} },
    requestClient: async (method: string, params: Record<string, unknown>) => {
      assert.equal(method, "worktree/settlePreparationRepair");
      calls.push(params);
      if (offline) throw new Error("disconnected");
      return {};
    },
  } as unknown as LCodeProtocolAgentServerContext;
  const host = createV4SessionHost(context, async () => {});
  await host.settlePreparationRepair!("repair", true);
  assert.ok(record.preparationRepair);
  offline = false;
  await host.settlePreparationRepair!("repair", true);
  assert.equal(record.preparationRepair, undefined);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0]?.success, true);
  assert.equal(calls[0]?.workspaceIdentity, "source-identity");
  await host.settlePreparationRepair!("repair", false);
  assert.equal(calls.length, 2);
});

test("an existing local collaboration set inherits its binding when the project default changes to managed", async () => {
  const origin = { workspacePath: "/source" };
  const executionSetId = "a".repeat(32);
  const project = projectContextForDefinition(
    {
      id: "project",
      name: "Project",
      primaryFolderPath: "/source",
      sourceFolderPaths: ["/source", "/other"],
    },
    origin,
  );
  project.execution = { workspacePath: "/checkout/frontend" };
  project.executionSetId = executionSetId;
  const reference = {
    executionSetId,
    origin,
    projectId: project.projectId,
    bindings: project.members.map((member, index) => ({
      repositoryId: String(index + 1).repeat(32),
      bindingId: String(index + 3).repeat(32),
      workspacePath: `/checkout/${index}`,
    })),
  };
  let calls = 0;
  const context = {
    requestClient: async (
      method: string,
      params: Record<string, unknown>,
      schema: { parse(value: unknown): unknown },
    ) => {
      calls++;
      assert.equal(method, "executionSet/prepareExecution");
      assert.equal(params.executionSetId, executionSetId);
      return schema.parse({ reference, context: project });
    },
  } as unknown as Pick<LCodeProtocolAgentServerContext, "requestClient">;
  const reused = await prepareProtocolExecution(context, {
    workspace: buildWorkspaceRef(origin),
    taskId: "reuse",
    requestId: "reuse",
    execution: { mode: "worktree", executionSetId, environmentPolicy: "managed" },
  });
  assert.equal(reused.workspace.executionSetRef?.executionSetId, executionSetId);
  assert.equal(reused.workspace.environmentRef, undefined);
  await assert.rejects(
    prepareProtocolExecution(context, {
      workspace: buildWorkspaceRef(origin),
      taskId: "new",
      requestId: "new",
      execution: { mode: "worktree", collaboration: true, environmentPolicy: "managed" },
    }),
    /managed environments must be prepared per repository/,
  );
  assert.equal(calls, 1);
});
