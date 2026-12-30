import assert from "node:assert/strict";
import test from "node:test";
import { buildRemoteWorkspaceIdentity } from "@lcode/shared";
import type {
  CommandAck,
  CommandEnvelope,
  CuaTakeoverState,
} from "@lcode/shared/lcode-protocol-v4";
import {
  assertLocalCuaTakeoverAllowed,
  createCuaTakeoverCoordinator,
} from "./cuaTakeoverCoordinator.js";
import { createLCodeAgentConnectionScope } from "./lcodeAgentConnectionScope.js";
import type { ILCodeAgentService } from "./lcodeAgent.js";

function makeTakeoverEnvelope(
  commandId: string,
  clientId: string,
  expectedTurnId: string,
  sessionId = "sess-1",
): CommandEnvelope {
  return {
    commandId,
    clientId,
    sessionId,
    type: "takeOverComputerUse",
    payload: { expectedTurnId },
    issuedAt: 1,
  };
}

test("coalesces concurrent main-ui and desktop-assistant takeovers into one CLI dispatch and syncs receipt", async () => {
  const coordinator = createCuaTakeoverCoordinator();
  const events: CuaTakeoverState[] = [];
  const sub = coordinator.onDidChange((e) => events.push(e));
  let dispatches = 0;
  const gate = Promise.withResolvers<CommandAck>();

  const p1 = coordinator.runCommand({
    workspaceKey: "/local/ws",
    envelope: makeTakeoverEnvelope("cmd-main", "renderer-main", "turn-1"),
    dispatch: () => {
      dispatches += 1;
      return gate.promise;
    },
  });
  const p2 = coordinator.runCommand({
    workspaceKey: "/local/ws",
    envelope: makeTakeoverEnvelope("cmd-dive", "desktop-assistant-1", "turn-1"),
    dispatch: () => {
      dispatches += 1;
      return Promise.resolve({ commandId: "cmd-dive", status: "accepted", revisionAtDecision: 2 });
    },
  });

  assert.equal(dispatches, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.state, "stopping");
  assert.equal(events[0]?.source, "main-ui");

  gate.resolve({ commandId: "cmd-main", status: "accepted", revisionAtDecision: 7 });
  const [ack1, ack2] = await Promise.all([p1, p2]);
  assert.deepEqual(ack1, { commandId: "cmd-main", status: "accepted", revisionAtDecision: 7 });
  assert.deepEqual(ack2, { commandId: "cmd-dive", status: "accepted", revisionAtDecision: 7 });
  assert.equal(dispatches, 1);
  assert.equal(events.length, 2);
  assert.equal(events[1]?.state, "released");
  assert.ok(events[1]!.seq > events[0]!.seq);

  // Subsequent request for the already-released turn must not dispatch again.
  const ack3 = await coordinator.runCommand({
    workspaceKey: "/local/ws",
    envelope: makeTakeoverEnvelope("cmd-repeat", "desktop-assistant-1", "turn-1"),
    dispatch: () => {
      dispatches += 1;
      return Promise.resolve({
        commandId: "cmd-repeat",
        status: "accepted",
        revisionAtDecision: 8,
      });
    },
  });
  assert.equal(ack3.status, "accepted");
  assert.equal(dispatches, 1);
  sub.dispose();
  coordinator.dispose();
});

test("unknown takeover receipt settles once and refuses re-dispatch across entries", async () => {
  const coordinator = createCuaTakeoverCoordinator();
  const events: CuaTakeoverState[] = [];
  coordinator.onDidChange((e) => events.push(e));
  let dispatches = 0;

  const first = await coordinator.runCommand({
    workspaceKey: "/local/ws",
    envelope: makeTakeoverEnvelope("cmd-1", "desktop-assistant-1", "turn-2"),
    dispatch: async () => {
      dispatches += 1;
      throw Object.assign(new Error("helper timeout"), {
        reasonCode: "fault.command.cuaReleaseUnconfirmed",
      });
    },
  });
  assert.equal(first.status, "failed");
  assert.equal(first.reasonCode, "fault.command.cuaReleaseUnconfirmed");
  assert.equal(events.map((e) => e.state).join(","), "stopping,unknown");

  const second = await coordinator.runCommand({
    workspaceKey: "/local/ws",
    envelope: makeTakeoverEnvelope("cmd-2", "renderer-main", "turn-2"),
    dispatch: async () => {
      dispatches += 1;
      return { commandId: "cmd-2", status: "accepted", revisionAtDecision: 1 };
    },
  });
  assert.equal(second.status, "failed");
  assert.equal(second.reasonCode, "fault.command.cuaReleaseUnconfirmed");
  assert.equal(dispatches, 1);
  coordinator.dispose();
});

test("old turn late resolution never overwrites a newer turn and stale takeover is rejected", async () => {
  const coordinator = createCuaTakeoverCoordinator();
  const events: CuaTakeoverState[] = [];
  coordinator.onDidChange((e) => events.push(e));
  const pendingOld = Promise.withResolvers<CommandAck>();

  coordinator.onOperationEvent("/local/ws", {
    eventId: "e1",
    sequenceNumber: 1,
    timestamp: 1,
    sessionId: "sess-1",
    turnId: "turn-old",
    kind: "turn-started",
  });
  const oldPromise = coordinator.runCommand({
    workspaceKey: "/local/ws",
    envelope: makeTakeoverEnvelope("cmd-old", "renderer-main", "turn-old"),
    dispatch: () => pendingOld.promise,
  });

  // New turn starts before old takeover settles.
  coordinator.onOperationEvent("/local/ws", {
    eventId: "e2",
    sequenceNumber: 2,
    timestamp: 2,
    sessionId: "sess-1",
    turnId: "turn-new",
    kind: "turn-started",
  });
  pendingOld.resolve({ commandId: "cmd-old", status: "accepted", revisionAtDecision: 3 });
  await oldPromise;

  // Late old-turn settlement must not broadcast after turn-new started.
  assert.equal(events.length, 1);
  assert.equal(events[0]?.turnId, "turn-old");
  assert.equal(events[0]?.state, "stopping");

  // Direct stale takeover for an even older turn is rejected immediately without dispatch.
  let staleDispatched = false;
  const staleAck = await coordinator.runCommand({
    workspaceKey: "/local/ws",
    envelope: makeTakeoverEnvelope("cmd-ancient", "desktop-assistant-1", "turn-ancient"),
    dispatch: async () => {
      staleDispatched = true;
      return { commandId: "cmd-ancient", status: "accepted", revisionAtDecision: 1 };
    },
  });
  assert.equal(staleDispatched, false);
  assert.equal(staleAck.status, "rejected");
  assert.equal(staleAck.reasonCode, "fault.command.cuaStaleTurn");

  // New turn takes over cleanly and broadcasts independently.
  const newAck = await coordinator.runCommand({
    workspaceKey: "/local/ws",
    envelope: makeTakeoverEnvelope("cmd-new", "desktop-assistant-1", "turn-new"),
    dispatch: async () => ({ commandId: "cmd-new", status: "accepted", revisionAtDecision: 4 }),
  });
  assert.equal(newAck.status, "accepted");
  assert.deepEqual(
    events.slice(1).map((e) => [e.turnId, e.state, e.source]),
    [
      ["turn-new", "stopping", "desktop-assistant"],
      ["turn-new", "released", "desktop-assistant"],
    ],
  );
  coordinator.dispose();
});

test("takeover events and commands are isolated from web-remote-replayable and remote workspaces", async () => {
  const remoteId = buildRemoteWorkspaceIdentity("/repo", {
    kind: "ssh",
    host: "example.com",
    port: 22,
    username: "u",
  });
  assert.throws(() => assertLocalCuaTakeoverAllowed({ clientMode: "web-remote-replayable" }));
  assert.throws(() =>
    assertLocalCuaTakeoverAllowed({ clientMode: "desktop-continuous", remoteSessionId: "r1" }),
  );
  assert.throws(() =>
    assertLocalCuaTakeoverAllowed({
      clientMode: "desktop-continuous",
      workspaceIdentity: remoteId,
    }),
  );
  assert.doesNotThrow(() => assertLocalCuaTakeoverAllowed({ clientMode: "desktop-continuous" }));

  const coordinator = createCuaTakeoverCoordinator();
  const base = {
    onDynamicCuaTakeoverState: () => coordinator.onDidChange,
  } as unknown as ILCodeAgentService;

  const desktopScope = createLCodeAgentConnectionScope(base, {
    connectionId: "conn-desktop",
    clientMode: "desktop-continuous",
    role: "terminal-client",
  });
  const mobileScope = createLCodeAgentConnectionScope(base, {
    connectionId: "conn-mobile",
    clientMode: "web-remote-replayable",
    role: "terminal-client",
  });

  const desktopSeen: CuaTakeoverState[] = [];
  const mobileSeen: CuaTakeoverState[] = [];
  desktopScope.service.onDynamicCuaTakeoverState?.()((e) => desktopSeen.push(e));
  mobileScope.service.onDynamicCuaTakeoverState?.()((e) => mobileSeen.push(e));

  await coordinator.runCommand({
    workspaceKey: "/local/ws",
    envelope: makeTakeoverEnvelope("cmd-1", "renderer-main", "turn-1"),
    dispatch: async () => ({ commandId: "cmd-1", status: "accepted", revisionAtDecision: 1 }),
  });
  assert.equal(desktopSeen.length, 2);
  assert.equal(mobileSeen.length, 0);

  let dispatchedRemote = false;
  await assert.rejects(
    () =>
      coordinator.dispatchCommand({
        workspaceKey: "/local/ws",
        clientMode: "web-remote-replayable",
        target: { envelope: makeTakeoverEnvelope("cmd-remote", "mobile-1", "turn-2") },
        dispatch: async () => {
          dispatchedRemote = true;
          return { commandId: "cmd-remote", status: "accepted", revisionAtDecision: 1 };
        },
      }),
    /fault\.command\.cuaLocalOnly/,
  );
  assert.equal(dispatchedRemote, false);

  let passthroughCount = 0;
  const passthroughAck = await coordinator.dispatchCommand({
    workspaceKey: "/local/ws",
    clientMode: "web-remote-replayable",
    target: {
      envelope: {
        commandId: "cmd-send",
        clientId: "mobile-1",
        sessionId: "sess-1",
        type: "sendText",
        payload: { text: "hello" },
        issuedAt: 2,
      },
    },
    dispatch: async () => {
      passthroughCount += 1;
      return { commandId: "cmd-send", status: "accepted", revisionAtDecision: 2 };
    },
  });
  assert.equal(passthroughCount, 1);
  assert.equal(passthroughAck.status, "accepted");

  await desktopScope.dispose();
  await mobileScope.dispose();
  coordinator.dispose();
});
