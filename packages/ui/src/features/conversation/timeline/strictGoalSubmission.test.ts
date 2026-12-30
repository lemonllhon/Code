import test from "node:test";
import assert from "node:assert/strict";
import { parseV4VisibleSlashCommand, strictGoalSubmission } from "./slashCommands.js";
import { pendingCommandReplayFor } from "../transport/pendingCommandReplay.js";
import { parseCommandEnvelope, type CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { StrictGoalDraft, goalCommandFields } from "./goalCommandSubmission.js";
const acceptance = {
  policy: "strict",
  requirements: [
    {
      id: "test",
      description: "check",
      source: "Bash",
      command: "npm test",
      inputPaths: ["example.ts"],
      artifactPaths: [],
    },
  ],
} as const;
test("strict submission cannot fall back to chat, queue or legacy goal", () => {
  const valid = parseV4VisibleSlashCommand("/goal finish");
  for (const mode of ["choice", "guide", "enqueue"])
    assert.equal(strictGoalSubmission(valid, acceptance, mode), null);
  for (const candidate of [
    null,
    parseV4VisibleSlashCommand("/goal"),
    parseV4VisibleSlashCommand("/goal finish", [{}]),
    parseV4VisibleSlashCommand("/goal strict a.json test"),
  ])
    assert.equal(strictGoalSubmission(candidate, acceptance, "startNow"), null);
  assert.equal(strictGoalSubmission(valid, {}, "startNow"), null);
  const strict = strictGoalSubmission(valid, acceptance, "startNow");
  assert.equal(strict?.type, "sendStrictGoalCommand");
  const record = pendingCommandReplayFor(strict as CommandEnvelope);
  assert.equal(record?.kind, "sensitiveDigest");
  assert.doesNotMatch(JSON.stringify(record), /npm test|example.ts/);
  const config = {
    mode: "build",
    modelSelection: { providerId: "demo", modelId: "model" },
    planEnabled: false,
    promptInstruction: { text: "private" },
    orchestration: { mode: "auto" },
  } as const;
  const payload = { ...strict?.payload, ...goalCommandFields(config) };
  const envelope = {
    ...strict,
    payload,
    sessionId: "test",
    commandId: "cmd",
    clientId: "ui",
    issuedAt: Date.now(),
  };
  assert.ok(parseCommandEnvelope(envelope).ok);
  assert.ok(!("promptInstruction" in payload) && !("orchestration" in payload));
  assert.equal(parseCommandEnvelope({ ...envelope, payload: { ...payload, ...config } }).ok, false);
});
test("worktree creation reuses only an authoritative duplicate and no unknown sends are replayed", async () => {
  const draft = new StrictGoalDraft();
  const events: string[] = [];
  const options = {
    scope: "scope",
    sessionId: null,
    prewarm: null,
    payload: { text: "check" },
    createPayload: {},
    isNotSent: () => false,
    dispatch: async (
      type: string,
      _payload: unknown,
      id: string | null,
      remember: (key: { sessionId: string | null; commandId: string }) => void,
    ) => {
      events.push(type);
      remember({ sessionId: id, commandId: type });
      if (type === "createSession")
        return {
          status: "duplicate" as const,
          commandId: type,
          revisionAtDecision: 1,
          result: { type: "createSession" as const, sessionId: "new-session" },
        };
      assert.equal(id, "new-session");
      if (events.length === 2)
        return { commandId: type, status: "rejected" as const, revisionAtDecision: 1 };
      throw new Error("connection lost");
    },
    promote: (id: string, message: string) => events.push("promote " + id + " " + message),
  };
  await assert.rejects(draft.submit(options), /rejected/);
  assert.equal(draft.waiting, false);
  await assert.rejects(draft.submit({ ...options, scope: "changed" }));
  await assert.rejects(draft.submit(options), /connection lost/);
  assert.equal(draft.waiting, true);
  await assert.rejects(draft.submit(options));
  const key = { sessionId: "new-session", commandId: "sendStrictGoalCommand" };
  const ack = { commandId: key.commandId, status: "accepted" as const, revisionAtDecision: 2 };
  const settle = () => events.push("settle");
  for (const item of [
    { key, result: "unknown" as const },
    {
      key,
      result: { ...ack, status: "failed" as const, reasonCode: "fault.command.queryUnavailable" },
    },
    { key: { ...key, sessionId: "other" }, result: ack },
  ]) {
    assert.equal(await draft.reconcile(async () => ({ results: [item] }), settle), "blocked");
    assert.equal(draft.waiting, true);
  }
  assert.equal(
    await draft.reconcile(async (params) => {
      assert.deepEqual(params, { commands: [key] });
      return { results: [{ key, result: ack }] };
    }, settle),
    "sent",
  );
  assert.deepEqual(events, [
    "createSession",
    "sendStrictGoalCommand",
    "sendStrictGoalCommand",
    "settle",
    "promote new-session sendStrictGoalCommand",
  ]);
  assert.equal(draft.waiting, false);
  const { goalCreatedSession } = await import("./goalCommandSubmission.js");
  assert.throws(() => goalCreatedSession({ status: "duplicate" }));
  for (const sessionId of [null, "existing"]) {
    const receipts: string[] = [];
    await new StrictGoalDraft().submit({
      ...options,
      sessionId,
      prewarm: {
        sessionId: "warm",
        beginPromotion: () => true,
        promote: () => receipts.push("warm"),
      },
      dispatch: async (type, _payload, id) => {
        assert.equal(id, sessionId ?? "warm");
        receipts.push(type);
        return ack;
      },
      promote: (id, message) => receipts.push(id + " " + message),
    });
    assert.deepEqual(
      receipts,
      sessionId
        ? ["sendStrictGoalCommand"]
        : ["sendStrictGoalCommand", "warm", "warm sendStrictGoalCommand"],
    );
  }
  assert.throws(() =>
    goalCreatedSession({ status: "failed", result: { type: "createSession", sessionId: "id" } }),
  );
});
