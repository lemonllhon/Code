import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { buildRemoteWorkspaceIdentity } from "@lcode/shared";
import { createTeamChatService } from "./node.js";
import type { ITeamChatService } from "./contract.js";
import type {
  TeamMemberExecutionPort,
  TeamSessionCleanupPort,
  TeamSessionRecord,
} from "./app/ports.js";

const project = { workspaceKey: "/repo", workspacePath: "/repo", isolation: "worktree" as const };

const members = ["chief", "tester"].map((memberId) => ({
  memberId,
  roleName: memberId,
  displayName: memberId,
  isAdmin: memberId === "chief",
}));

function runner(runMemberTurn: TeamMemberExecutionPort["runMemberTurn"]): TeamMemberExecutionPort {
  return { runMemberTurn, async stopMemberSession() {}, async resolveMemberApproval() {} };
}

async function confirm(service: ITeamChatService, roomId: string) {
  const { confirmationToken } = await service.previewRoomDeletion({ roomId });
  return service.mutateRoom({ kind: "delete", roomId, confirmationToken });
}

test("a second window cannot stop or purge a live turn owned by the first window", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "team-window-"));
  const dbPath = join(tmp, "team.sqlite");
  const gate = Promise.withResolvers<void>();
  const owner = createTeamChatService({
    dbPath,
    memberRunner: runner(async (req) => {
      req.onSessionBound?.("owned");
      await gate.promise;
      return { text: "done" };
    }),
  });
  const effects: string[] = [];
  const other = createTeamChatService({
    dbPath,
    memberRunner: {
      ...runner(async () => ({ text: "" })),
      async stopMemberSession() {
        effects.push("stop");
      },
    },
    sessionCleanup: {
      async countMessages() {
        return 1;
      },
      async purge() {
        effects.push("purge");
      },
    },
  });
  t.after(async () => {
    gate.resolve();
    await setImmediate();
    owner.close();
    other.close();
    await rm(tmp, { recursive: true, force: true });
  });
  const {
    room: { roomId },
  } = await owner.service.createRoom({ name: "双窗口", members });
  await owner.service.sendMessage({ roomId, text: "执行任务" });
  await assert.rejects(confirm(other.service, roomId), /TEAM_DELETE_BUSY/);
  assert.deepEqual(effects, []);
  gate.resolve();
  await setImmediate();
  await confirm(other.service, roomId);
  assert.deepEqual(effects, ["purge"]);
});

test("deletion drains earlier overlapping turns even if the latest turn failed", async (t) => {
  const gate = Promise.withResolvers<void>();
  const events: string[] = [];
  const memberRunner = runner(async (req) => {
    if (req.member.boundSessionId) return { text: "", errorCode: "session_unavailable" };
    req.onSessionBound?.("bound");
    req.signal.addEventListener(
      "abort",
      () => {
        events.push("abort");
        gate.resolve();
      },
      { once: true },
    );
    await gate.promise;
    return { text: "done" };
  });
  memberRunner.stopMemberSession = async () => {
    events.push("stop");
  };
  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    memberRunner,
    sessionCleanup: {
      async countMessages() {
        return 1;
      },
      async purge() {
        events.push("purge");
      },
    },
  });
  t.after(async () => {
    gate.resolve();
    await setImmediate();
    close();
  });
  const {
    room: { roomId },
  } = await service.createRoom({ name: "插话", members });
  await service.sendMessage({ roomId, text: "原始任务" });
  await service.sendMessage({ roomId, text: "第二条" });
  await setImmediate();
  const deleting = confirm(service, roomId);
  await setImmediate();
  gate.resolve();
  await deleting;
  assert.deepEqual(events, ["abort", "stop", "purge"]);
});

test("previews never delete, archive preserves all bindings, deletion requires fresh confirmation for this room", async (t) => {
  const purged: TeamSessionRecord[] = [];
  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    memberRunner: runner(async () => ({ sessionId: "chief-original", text: "ok" })),
    sessionCleanup: {
      async countMessages() {
        return 59;
      },
      async purge(record) {
        purged.push(record);
      },
    },
  });
  t.after(close);
  const {
    room: { roomId },
  } = await service.createRoom({ name: "小队", members, project });
  const empty = await service.previewRoomDeletion({ roomId });
  assert.equal(empty.sessionCount, 0);
  assert.equal(empty.messageCount, 0);
  await service.sendMessage({ roomId, text: "开始" });
  await setImmediate();
  await service.mutateRoom({ kind: "archive", roomId, archived: true });
  assert.deepEqual(await service.listRooms(), []);
  const archived = await service.listRooms({ includeArchived: true });
  assert.equal(archived[0]?.room.roomId, roomId);
  const restored = await service.mutateRoom({ kind: "archive", roomId, archived: false });
  assert.equal(restored?.room.archivedAt, undefined);
  assert.equal((await service.listRooms())[0]?.room.roomId, roomId);
  assert.equal(restored?.members.find((m) => m.isAdmin)?.boundSessionId, "chief-original");
  assert.ok(restored?.messages.some((m) => m.text === "开始"));
  await service.mutateRoom({ kind: "archive", roomId, archived: true });
  await assert.rejects(
    service.mutateRoom({ kind: "delete", roomId, confirmationToken: empty.confirmationToken }),
    /TEAM_DELETE_CHANGED/,
  );
  const preview = await service.previewRoomDeletion({ roomId });
  assert.equal(preview.memberCount, 2);
  assert.equal(preview.sessionCount, 1);
  assert.equal(preview.messageCount, 59);
  assert.equal(preview.hasWorktree, true);
  assert.equal(preview.pending, false);
  assert.equal(purged.length, 0);
  const other = await service.createRoom({ name: "其他", members });
  await assert.rejects(
    service.mutateRoom({
      kind: "delete",
      roomId: other.room.roomId,
      confirmationToken: preview.confirmationToken,
    }),
    /TEAM_DELETE_CHANGED/,
  );
  await confirm(service, other.room.roomId);
  assert.equal(purged.length, 0);
  assert.ok(await service.getRoomSnapshot({ roomId }));
  assert.equal(await confirm(service, roomId), null);
  assert.deepEqual(
    purged.map((p) => p.sessionId),
    ["chief-original"],
  );
  assert.equal(await service.getRoomSnapshot({ roomId }), null);
});

test("restoring an archived checkpoint keeps the original task and waits for explicit continuation", async (t) => {
  let runs = 0;
  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    memberRunner: runner(async (req) => {
      if (++runs === 1)
        return { sessionId: "limited", text: "", errorCode: "provider.rate_limited" };
      assert.equal(req.member.boundSessionId, "limited");
      return { text: "done" };
    }),
  });
  t.after(close);
  const {
    room: { roomId },
  } = await service.createRoom({ name: "断点", members });
  await service.sendMessage({ roomId, text: "开始" });
  await setImmediate();
  assert.equal((await service.getRoomSnapshot({ roomId }))?.room.status, "paused_rate_limit");
  await service.mutateRoom({ kind: "archive", roomId, archived: true });
  await service.controlRoom({ roomId, action: "resumeCheckpoint" });
  const restored = await service.mutateRoom({ kind: "archive", roomId, archived: false });
  assert.equal(runs, 1);
  assert.equal(restored?.room.status, "paused_rate_limit");
  assert.equal((await service.sendMessage({ roomId, text: "继续" })).resumedCheckpoint, true);
  await setImmediate();
  assert.equal(runs, 2);
  assert.equal((await service.getRoomSnapshot({ roomId }))?.room.status, "idle");
});

test("partial deletion survives restart, keeping historical ownership across project switches and member removal", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "team-delete-"));
  const dbPath = join(tmp, "team.sqlite");
  let closeRemaining: (() => void) | undefined;
  t.after(async () => {
    closeRemaining?.();
    await rm(tmp, { recursive: true, force: true });
  });
  const purged: TeamSessionRecord[] = [];
  let offline = true;
  const sessionCleanup: TeamSessionCleanupPort = {
    async countMessages(record) {
      if (offline && record.project?.remoteSessionId) throw new Error("offline");
      return 12;
    },
    async purge(record) {
      if (offline && record.project?.remoteSessionId) throw new Error("TEAM_DELETE_UNAVAILABLE");
      purged.push(record);
    },
  };
  const memberRunner = runner(async ({ room, member }) => ({
    sessionId: room.partIndex + "-" + member.memberId,
    text: "done",
  }));
  const first = createTeamChatService({ dbPath, memberRunner, sessionCleanup });
  const { service } = first;
  const {
    room: { roomId },
  } = await service.createRoom({ name: "跨项目", members, project });
  const workspaceIdentity = buildRemoteWorkspaceIdentity("/repo", { kind: "wsl", distro: "test" });
  try {
    await service.sendMessage({ roomId, text: "@所有人 任务" });
    await setImmediate();
    await service.mutateRoom({ roomId, kind: "removeMember", memberId: "tester" });
    await service.mutateRoom({
      roomId,
      kind: "bindProject",
      project: {
        ...project,
        workspaceKey: workspaceIdentity,
        workspaceIdentity,
        remoteSessionId: "wsl-conn",
      },
    });
    await service.sendMessage({ roomId, text: "远端任务" });
    await setImmediate();
    const preview = await service.previewRoomDeletion({ roomId });
    assert.equal(preview.memberCount, 1);
    assert.equal(preview.sessionCount, 3);
    assert.equal(preview.messageCount, null);
    await assert.rejects(confirm(service, roomId), /TEAM_DELETE_UNAVAILABLE/);
    assert.equal(purged.length, 2);
    assert.equal((await service.getRoomSnapshot({ roomId }))?.room.deletionPending, true);
    await assert.rejects(service.sendMessage({ roomId, text: "不能再发送" }));
    await assert.rejects(service.controlRoom({ roomId, action: "resumeCheckpoint" }));
    await assert.rejects(service.mutateRoom({ roomId, kind: "bindProject", project }));
  } finally {
    first.close();
  }
  offline = false;
  const second = createTeamChatService({ dbPath, memberRunner, sessionCleanup });
  closeRemaining = second.close;
  const remaining = await second.service.previewRoomDeletion({ roomId });
  assert.equal(remaining.completedCount, 2);
  assert.equal(remaining.pending, true);
  assert.equal(remaining.messageCount, 12);
  await confirm(second.service, roomId);
  assert.deepEqual(purged.map((record) => record.sessionId).sort(), [
    "1-chief",
    "1-tester",
    "2-chief",
  ]);
  assert.equal(purged.at(-1)?.project?.workspaceIdentity, workspaceIdentity);
  assert.equal(await second.service.getRoomSnapshot({ roomId }), null);
});

test("stopping ongoing work drains the turn before purge, simultaneous confirmations never dispatch twice", async (t) => {
  const events: string[] = [];
  const completing = Promise.withResolvers<void>();
  const memberRunner = runner(async (req) => {
    req.onSessionBound?.("busy");
    await completing.promise;
    events.push("settled");
    return { sessionId: "busy", text: "", cancelled: req.signal.aborted };
  });
  memberRunner.stopMemberSession = async ({ sessionId }) => {
    events.push("stop-" + sessionId);
    completing.resolve();
  };
  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    memberRunner,
    sessionCleanup: {
      async countMessages() {
        return 8;
      },
      async purge(record) {
        events.push("purge-" + record.sessionId);
      },
    },
  });
  t.after(close);
  const {
    room: { roomId },
  } = await service.createRoom({ name: "执行", members });
  await service.sendMessage({ roomId, text: "开始" });
  const preview = await service.previewRoomDeletion({ roomId });
  assert.equal(preview.hasActive, true);
  const drop = () =>
    service.mutateRoom({ kind: "delete", roomId, confirmationToken: preview.confirmationToken });
  const results = await Promise.allSettled([drop(), drop()]);
  assert.ok(results.some((r) => r.status === "fulfilled"));
  assert.deepEqual(events, ["stop-busy", "settled", "purge-busy"]);
  assert.equal(await service.getRoomSnapshot({ roomId }), null);
});

test("a binding arriving during stop must be previewed before deleting it", async (t) => {
  const gate = Promise.withResolvers<void>();
  const purged: string[] = [];
  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    memberRunner: runner(async (req) => {
      await gate.promise;
      req.onSessionBound?.("late");
      return { sessionId: "late", text: "", cancelled: true };
    }),
    sessionCleanup: {
      async countMessages() {
        return 0;
      },
      async purge(r) {
        purged.push(r.sessionId);
      },
    },
  });
  t.after(close);
  const {
    room: { roomId },
  } = await service.createRoom({ name: "创建中", members });
  await service.sendMessage({ roomId, text: "开始" });
  await assert.rejects(service.mutateRoom({ roomId, kind: "bindProject", project }));
  await assert.rejects(service.mutateRoom({ roomId, kind: "removeMember", memberId: "chief" }));
  const { confirmationToken } = await service.previewRoomDeletion({ roomId });
  const deletion = service.mutateRoom({ roomId, kind: "delete", confirmationToken });
  gate.resolve();
  await assert.rejects(deletion, /TEAM_DELETE_CHANGED/);
  assert.equal(purged.length, 0);
  assert.equal((await service.previewRoomDeletion({ roomId })).sessionCount, 1);
  await confirm(service, roomId);
  assert.deepEqual(purged, ["late"]);
});
