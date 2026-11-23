import assert from "node:assert/strict";
import test from "node:test";
import { projectContextForDefinition, type DirectoryInstruction } from "@lcode/shared";
import { SessionEventType, type MessagePart, type TurnInputIntentMetadata } from "@lcode/contracts";
import { TurnDirectoryInstructions } from "./turn-directory-instructions.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";

test("parallel tools wait until the newly discovered rule has reached a model request", async () => {
  let reads = 0;
  const scope = { memberRoot: "/work", workspaceIdentity: "device-A", memberId: "A" };
  const read = async (directory: string): Promise<DirectoryInstruction> => ({
    directory,
    status: "loaded",
    path: `${directory}/AGENTS.md`,
    revision: String(++reads),
    content: "Rules for this folder",
  });
  const turn = new TurnDirectoryInstructions();
  const first = await Promise.all([
    turn.load(scope, "/work/nested", read),
    turn.load(scope, "/work/nested", read),
  ]);
  assert.deepEqual(
    first.map((source) => turn.hasUnpublishedRules(source)),
    [true, true],
  );
  assert.equal(reads, 1);
  const published = turn.publish();
  assert.match(published.body, /Rules for this folder/);
  assert.equal(turn.hasUnpublishedRules(first[0]), false);
  const retry = new TurnDirectoryInstructions(published.snapshots);
  assert.equal((await retry.load(scope, "/work/nested", read))?.revision, "1");
  assert.equal(reads, 1);
  await retry.load({ ...scope, workspaceIdentity: "device-B" }, "/work/nested", read);
  assert.equal(reads, 2);
});

test("a member's rules enter the real model request before the first mutation can execute", async () => {
  const primary = "/fixture/web";
  const member = "/fixture/api";
  const loaded: string[] = [];
  const parts: MessagePart[] = [];
  const { runtime, model, storedEvents } = createMockRuntime(
    {
      workingDirectory: primary,
      userInstructions: { workingDirectory: primary },
      mode: "yolo",
      toolAllowlist: ["Write"],
    },
    undefined,
    undefined,
    {
      contextSourcePort: {
        inspectDirectoryInstructions: async ({ directory }: { directory: string }) => {
          loaded.push(directory);
          return {
            directory,
            path: `${directory}/AGENTS.md`,
            status: "loaded",
            revision: directory,
            content: `Rule unique to ${directory}`,
          };
        },
      } as never,
      fileSystemPort: { stat: async () => ({ kind: "directory" }) } as never,
      projectNativeCall: async () => {
        throw new Error("Same-host member should use the local adapter");
      },
    },
  );
  runtime.persistPart = async (part) => {
    parts.push(part);
    return part;
  };
  const projectContext = projectContextForDefinition(
    {
      id: "project-combination:fixture",
      name: "Fixture",
      primaryFolderPath: primary,
      sourceFolderPaths: [primary, member],
    },
    { workspacePath: primary },
  );
  let requests = 0;
  model.streamText = async function* (request) {
    const visible = JSON.stringify(request.messages);
    if (++requests === 1) {
      assert.match(visible, /Rule unique to \/fixture\/web/u);
      assert.doesNotMatch(visible, /Rule unique to \/fixture\/api/u);
      yield {
        type: "tool_call",
        toolCall: {
          id: "write",
          name: "Write",
          input: {
            projectMemberId: "legacy-1",
            file_path: `${member}/src/example.ts`,
            content: "example",
          },
        },
      };
      yield { type: "finish", finishReason: "tool-calls", usage: {} };
      return;
    }
    assert.match(visible, /Rule unique to \/fixture\/api\/src/u);
    assert.match(visible, /target directory instructions have just been loaded/u);
    yield { type: "text_delta", text: "Reviewed the target's rules first." };
    yield { type: "finish", finishReason: "stop", usage: {} };
  };
  await executeTurnCommand.call(runtime, "update both directories", undefined, {
    intent: { projectContext } as TurnInputIntentMetadata,
  });
  assert.deepEqual(loaded, [primary, `${member}/src`]);
  assert.equal(requests, 2);
  const snapshot = parts.find(
    (part) =>
      part.type === "step-start" &&
      part.directoryInstructionSnapshots?.[0]?.directory === `${member}/src`,
  );
  assert.ok(snapshot);
  const events = storedEvents.filter((event) => event.type === SessionEventType.ModelRequest);
  assert.doesNotMatch(JSON.stringify(events), /Rule unique to/u);
  assert.match(JSON.stringify(events), /directoryInstructions/u);
});
