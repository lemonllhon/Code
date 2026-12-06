import assert from "node:assert/strict";
import test from "node:test";
import {
  createSessionId,
  type PermissionBrokerPort,
  type PermissionBrokerRequest,
} from "@lcode/contracts";
import { buildExploreAgentPrompt } from "../../subagent/explore.js";
import { buildSubagentCommonNotes } from "../../subagent/system-prompt.js";
import { createSubagentInteractionBroker } from "./subagent-interaction-broker.js";

test("root subagent interaction broker serializes concurrent prompts FIFO and aborts queued waiters cleanly", async () => {
  const parentSessionId = createSessionId();
  const child1SessionId = createSessionId();
  const child2SessionId = createSessionId();
  const child3SessionId = createSessionId();

  const started: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const resolvers = new Map<string, () => void>();

  const rootBroker: PermissionBrokerPort = {
    requestPermission(request: PermissionBrokerRequest) {
      assert.equal(request.sessionId, parentSessionId);
      const agentId = request.origin?.agentId ?? "unknown";
      started.push(agentId);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => {
        resolvers.set(agentId, () => {
          inFlight -= 1;
          resolve({ decision: "allow" });
        });
      });
    },
  };

  const broker1 = createSubagentInteractionBroker(rootBroker, {
    agentId: "agent-1",
    agentType: "general-purpose",
    childSessionId: child1SessionId,
    description: "Worker 1",
    parentSessionId,
  });
  const broker2 = createSubagentInteractionBroker(rootBroker, {
    agentId: "agent-2",
    agentType: "general-purpose",
    childSessionId: child2SessionId,
    description: "Worker 2",
    parentSessionId,
  });
  const broker3 = createSubagentInteractionBroker(rootBroker, {
    agentId: "agent-3",
    agentType: "general-purpose",
    childSessionId: child3SessionId,
    description: "Worker 3",
    parentSessionId,
  });

  const makeReq = (sessionId: ReturnType<typeof createSessionId>) =>
    ({
      sessionId,
      toolCallId: "tc-1",
      toolName: "Bash",
      input: { command: "echo hi" },
    }) as unknown as PermissionBrokerRequest;

  const p1 = broker1.requestPermission(makeReq(child1SessionId));
  const cancel2 = new AbortController();
  const p2 = broker2.requestPermission(makeReq(child2SessionId), { signal: cancel2.signal });
  const p3 = broker3.requestPermission(makeReq(child3SessionId));

  await Promise.resolve();
  assert.deepEqual(started, ["agent-1"]);
  assert.equal(maxInFlight, 1);

  // 取消排队中的 agent-2：立即退出，不阻塞 agent-1 或 agent-3。
  cancel2.abort(new Error("agent-2 cancelled"));
  await assert.rejects(p2, /agent-2 cancelled/u);

  resolvers.get("agent-1")!();
  assert.equal((await p1).decision, "allow");

  await Promise.resolve();
  assert.deepEqual(started, ["agent-1", "agent-3"]);
  assert.equal(maxInFlight, 1);

  resolvers.get("agent-3")!();
  assert.equal((await p3).decision, "allow");
});

test("nested subagent interaction broker serializes once at root without deadlocking and preserves inner origin", async () => {
  const rootSessionId = createSessionId();
  const midSessionId = createSessionId();
  const leafSessionId = createSessionId();
  let seenRequest: PermissionBrokerRequest | undefined;

  const rootBroker: PermissionBrokerPort = {
    async requestPermission(request) {
      seenRequest = request;
      return { decision: "allow" };
    },
  };

  const midBroker = createSubagentInteractionBroker(rootBroker, {
    agentId: "mid-agent",
    agentType: "general-purpose",
    childSessionId: midSessionId,
    description: "Mid",
    parentSessionId: rootSessionId,
  });
  const leafBroker = createSubagentInteractionBroker(midBroker, {
    agentId: "leaf-agent",
    agentType: "Explore",
    childSessionId: leafSessionId,
    description: "Leaf",
    parentSessionId: midSessionId,
  });

  const result = await leafBroker.requestPermission({
    sessionId: leafSessionId,
    toolCallId: "tc-nested",
    toolName: "Read",
    input: { file_path: "/a" },
  } as unknown as PermissionBrokerRequest);

  assert.equal(result.decision, "allow");
  assert.equal(seenRequest?.sessionId, rootSessionId);
  assert.equal(seenRequest?.origin?.agentId, "leaf-agent");
});

test("subagent prompts enforce structured findings and coordinator-first escalation", () => {
  const common = buildSubagentCommonNotes();
  assert.match(common, /Coordinator-first escalation/u);
  assert.match(common, /RespondToCoordinator/u);
  assert.match(common, /AskUserQuestion/u);
  assert.match(common, /path:line/u);

  const explore = buildExploreAgentPrompt({ embeddedSearchEnabled: false });
  assert.match(explore, /Conclusion first/u);
  assert.match(explore, /Key Files/u);
});
