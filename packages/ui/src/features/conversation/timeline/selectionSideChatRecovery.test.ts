import assert from "node:assert/strict";
import test from "node:test";
import type { CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { pendingCommandRegistry } from "@/features/conversation/transport/pendingCommandRegistry.js";
import { queryPendingSelectionSideChatResult } from "./pendingSelectionSideChat.js";
import { subscribeSelectionSideChatCreation } from "@/features/conversation/model/selectionSideChatCreation.js";

test("side creation survives unknown query without replay and delivers accepted child before settling", () => {
  const envelope: CommandEnvelope = {
    commandId: "creation-recovery",
    clientId: "fixture",
    sessionId: "parent",
    type: "createSelectionSideSession",
    payload: {},
    issuedAt: Date.now(),
  };
  const events: string[] = [];
  const unsubscribe = subscribeSelectionSideChatCreation((event) => {
    events.push(`${event.status}:${event.childSessionId ?? ""}`);
    return true;
  });
  const key = { sessionId: "parent", commandId: envelope.commandId };
  try {
    pendingCommandRegistry.record(envelope, {
      workspace: {
        workspacePath: "/fixture",
        workspaceIdentity: "host-a",
        remoteSessionId: "attachment-a",
      },
    });
    assert.equal(pendingCommandRegistry.consumeReplay(key), null);
    pendingCommandRegistry.applyQuery({ results: [{ key, result: "unknown" }] });
    assert.equal(pendingCommandRegistry.list("parent").length, 1);
    assert.deepEqual(events, ["creating:", "unconfirmed:"]);
    pendingCommandRegistry.applyQuery({
      results: [
        {
          key,
          result: {
            commandId: envelope.commandId,
            status: "accepted",
            revisionAtDecision: 0,
            result: { type: "createSelectionSideSession", sessionId: "child" },
          },
        },
      ],
    });
    assert.equal(events.at(-1), "resolved:child");
    assert.equal(pendingCommandRegistry.list("parent").length, 0);
  } finally {
    unsubscribe();
    pendingCommandRegistry.settle("parent", envelope.commandId);
  }
});

test("a confirmed pre-admission rejection becomes failed before its query hint is removed", () => {
  const envelope: CommandEnvelope = {
    commandId: "pre-admission-failure",
    clientId: "fixture",
    sessionId: "parent",
    type: "createSelectionSideSession",
    payload: {},
    issuedAt: Date.now(),
  };
  const events: string[] = [];
  const unsubscribe = subscribeSelectionSideChatCreation((event) => {
    events.push(event.status);
    return true;
  });
  try {
    pendingCommandRegistry.record(envelope, { workspace: { workspacePath: "/fixture" } });
    pendingCommandRegistry.markCreationFailed("parent", envelope.commandId);
    pendingCommandRegistry.settle("parent", envelope.commandId);
    assert.deepEqual(events, ["creating", "failed"]);
    assert.equal(pendingCommandRegistry.list("parent").length, 0);
  } finally {
    unsubscribe();
    pendingCommandRegistry.settle("parent", envelope.commandId);
  }
});

test("query recovery returns the same child to a waiting reference without replaying creation", async () => {
  const envelope: CommandEnvelope = {
    commandId: "reference-recovery",
    clientId: "fixture",
    sessionId: "parent",
    type: "createSelectionSideSession",
    payload: {},
    issuedAt: Date.now(),
  };
  const entry = pendingCommandRegistry.record(envelope, {
    workspace: { workspacePath: "/fixture", workspaceIdentity: "host-a" },
  })!;
  const unsubscribe = subscribeSelectionSideChatCreation(() => true);
  try {
    const child = await queryPendingSelectionSideChatResult(entry, () =>
      pendingCommandRegistry.reconcileSession(
        "parent",
        async ({ commands }) => ({
          results: commands.map((key) => ({
            key,
            result: {
              commandId: key.commandId,
              status: "accepted",
              revisionAtDecision: 0,
              result: { type: "createSelectionSideSession", sessionId: "original-child" },
            },
          })),
        }),
        "host-a",
      ),
    );
    assert.equal(child, "original-child");
    assert.equal(pendingCommandRegistry.list("parent").length, 0);
  } finally {
    unsubscribe();
    pendingCommandRegistry.settle("parent", envelope.commandId);
  }
});

test("side creation queries stay on the original workspace identity when paths and session IDs match", async () => {
  const parent = "same-parent";
  const commandIds = ["identity-a-command", "identity-b-command"];
  for (const [index, commandId] of commandIds.entries()) {
    pendingCommandRegistry.record(
      {
        commandId,
        clientId: "fixture",
        sessionId: parent,
        type: "createSelectionSideSession",
        payload: {},
        issuedAt: Date.now(),
      },
      {
        workspace: {
          workspacePath: "/same-path",
          workspaceIdentity: `host-${index}`,
          remoteSessionId: `attachment-${index}`,
        },
      },
    );
  }
  const queried: string[] = [];
  try {
    await pendingCommandRegistry.reconcileSession(
      parent,
      async ({ commands }) => {
        queried.push(...commands.map((command) => command.commandId));
        return { results: commands.map((key) => ({ key, result: "unknown" as const })) };
      },
      "host-1",
    );
    assert.deepEqual(queried, ["identity-b-command"]);
    assert.equal(pendingCommandRegistry.list(parent).length, 2);
  } finally {
    for (const id of commandIds) pendingCommandRegistry.settle(parent, id);
  }
});
