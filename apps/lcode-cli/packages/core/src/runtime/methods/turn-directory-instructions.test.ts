import assert from "node:assert/strict";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DIRECTORY_INSTRUCTION_MAX_SOURCES,
  projectContextForDefinition,
  type DirectoryInstruction,
} from "@lcode/shared";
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
  const deferredEvent = storedEvents.find((event) => event.type === SessionEventType.ToolCallError);
  assert.equal(
    (deferredEvent?.payload as { error?: { type?: string } })?.error?.type,
    "directory_instructions_deferred",
  );
  const attempt = parts.find((part) => part.type === "tool" && part.state.status === "error");
  assert.ok(attempt?.type === "tool" && attempt.state.status === "error");
  assert.equal(attempt.state.metadata?.errorType, "directory_instructions_deferred");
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

test("a verified descendant reuses the published ancestor without growing model input", async () => {
  for (const [root, child] of [
    ["/repo", "/repo/specs"],
    ["C:\\repo", "C:\\repo\\specs"],
  ] as const) {
    const turn = new TurnDirectoryInstructions();
    const scope = { memberRoot: root };
    const read = async (directory: string): Promise<DirectoryInstruction> => ({
      directory,
      path: root + "/AGENTS.md",
      revision: "r1",
      status: "loaded",
      content: "Fixture rules",
    });
    const parent = await turn.load(scope, root, read);
    assert.equal(turn.hasUnpublishedRules(parent), true);
    const original = turn.publish();
    const inherited = await turn.load(scope, child, read);
    assert.equal(turn.hasUnpublishedRules(inherited), false);
    const next = turn.publish();
    assert.equal(next.body, original.body);
    assert.deepEqual(
      next.snapshots.map((s) => s.directory),
      [child],
    );
    assert.deepEqual(
      next.sources.map((s) => s.directory),
      [child],
    );
  }
});

test("the first descendant Edit writes once with its existing read observation", async () => {
  const root = join(tmpdir(), "directory-rule-fixture");
  const target = join(root, "specs", "guide.md");
  const revision = { id: "read-v1", sizeBytes: 3 };
  const writes: string[] = [];
  const inspections: string[] = [];
  const { runtime, model, storedEvents } = createMockRuntime(
    {
      workingDirectory: root,
      userInstructions: { workingDirectory: root },
      mode: "yolo",
      toolAllowlist: ["Edit"],
    },
    undefined,
    undefined,
    {
      contextSourcePort: {
        inspectDirectoryInstructions: async ({ directory }: { directory: string }) => {
          inspections.push(directory);
          return {
            directory,
            path: join(root, "AGENTS.md"),
            status: "loaded",
            revision: "rule-v1",
            content: "Use fixture conventions",
          };
        },
      } as never,
      fileSystemPort: {
        stat: async () => ({ path: target, kind: "file", sizeBytes: 3 }),
        readTextFile: async () => ({
          path: target,
          content: "old",
          bytesRead: 3,
          sizeBytes: 3,
          encoding: "utf8",
          truncated: false,
          revision,
        }),
        writeTextFile: async (request: {
          path: string;
          content: string;
          expectedRevision: unknown;
        }) => {
          assert.equal(request.path, target);
          assert.deepEqual(request.expectedRevision, revision);
          writes.push(request.content);
          return { path: target, bytesWritten: 3, revision: { id: "write-v2" } };
        },
      } as never,
    },
  );
  runtime.readFileState.set(target, {
    path: target,
    content: "old",
    revisionId: revision.id,
    isPartialView: false,
    readAt: new Date(),
  });
  let requests = 0;
  model.streamText = async function* (request) {
    if (++requests === 1) {
      assert.match(JSON.stringify(request.messages), /Use fixture conventions/);
      yield {
        type: "tool_call",
        toolCall: {
          id: "edit",
          name: "Edit",
          input: { file_path: target, old_string: "old", new_string: "new" },
        },
      };
      yield { type: "finish", finishReason: "tool-calls", usage: {} };
      return;
    }
    yield { type: "text_delta", text: "Done." };
    yield { type: "finish", finishReason: "stop", usage: {} };
  };
  await executeTurnCommand.call(runtime, "Update the guide");
  assert.deepEqual(inspections, [root, join(root, "specs")]);
  assert.deepEqual(writes, ["new"]);
  assert.equal(requests, 2);
  assert.equal(
    storedEvents.some((event) => event.type === SessionEventType.ToolCallError),
    false,
  );
});

test("inheritance requires complete delivery, matching identity and the same observed revision", async () => {
  const scope = {
    memberRoot: "/repo",
    memberId: "app",
    bindingId: "checkout-1",
    workspaceIdentity: "host-1",
  };
  const base = {
    path: "/repo/AGENTS.md",
    revision: "r1",
    status: "loaded" as const,
    content: "Base rules",
  };
  const turn = new TurnDirectoryInstructions();
  const load = (
    directory: string,
    observation: Partial<DirectoryInstruction> = {},
    target = scope,
  ) => turn.load(target, directory, async () => ({ ...base, ...observation, directory }));
  await load("/repo");
  const first = await load("/repo/first");
  assert.equal(turn.hasUnpublishedRules(first), true);
  turn.publish();
  for (const target of [
    { ...scope, memberId: "other" },
    { ...scope, bindingId: "checkout-2" },
    { ...scope, workspaceIdentity: "host-2" },
  ]) {
    assert.equal(turn.hasUnpublishedRules(await load("/repo/sub", {}, target)), true);
  }
  for (const [directory, observation] of [
    ["/repo/no-revision", { revision: undefined }],
    ["/repo/limited", { status: "limited" }],
    ["/repo/override", { path: "/repo/override/AGENTS.md" }],
  ] as const) {
    assert.equal(turn.hasUnpublishedRules(await load(directory, observation)), true);
  }
  const revised = await load("/repo/new", { revision: "r2", content: "Updated rules" });
  assert.equal(turn.hasUnpublishedRules(revised), true);
  assert.match(turn.publish().body, /Updated rules/);
  assert.equal(
    turn.hasUnpublishedRules(
      await load("/repo/new/deeper", { revision: "r2", content: "Updated rules" }),
    ),
    false,
  );
  assert.equal(turn.hasUnpublishedRules(await load("/repo/new/deeper/old")), true);
  const limitedTurn = new TurnDirectoryInstructions();
  await limitedTurn.load(scope, "/repo", async (directory) => ({
    ...base,
    directory,
    status: "limited",
  }));
  limitedTurn.publish();
  const child = await limitedTurn.load(scope, "/repo/specs", async (directory) => ({
    ...base,
    directory,
  }));
  assert.equal(limitedTurn.hasUnpublishedRules(child), true);
});

test("shared and budget-limited rules publish every newly affected target before mutation", async () => {
  const turn = new TurnDirectoryInstructions();
  const scope = { memberRoot: "/work" };
  const inspect = async (directory: string): Promise<DirectoryInstruction> => ({
    directory,
    path: "/work/AGENTS.md",
    status: "loaded",
    content: "shared text",
  });
  await turn.load(scope, "/work/a", inspect);
  turn.publish();
  const sibling = await turn.load(scope, "/work/b", inspect);
  assert.equal(turn.hasUnpublishedRules(sibling), true);
  const shared = turn.publish().body;
  assert.equal(shared.split("shared text").length, 2);
  assert.match(shared, /\/work\/b/u);
  for (let i = 0; i < 4; i++)
    await turn.load(scope, "/work/" + i, async (directory) => ({
      directory,
      path: directory + "/AGENTS.md",
      status: "loaded",
      content: "x".repeat(32768),
    }));
  turn.publish();
  const last = await turn.load(scope, "/work/last", async (directory) => ({
    directory,
    path: directory + "/AGENTS.md",
    status: "loaded",
    content: "last rule".repeat(200),
  }));
  assert.equal(turn.hasUnpublishedRules(last), true);
  assert.equal(last?.status, "limited");
  const body = turn.publish().body;
  assert.match(body, /last\/AGENTS.md/u);
  assert.match(body, /last rule/u);
  assert.match(body, /Read the source file/u);
  assert.equal(turn.hasUnpublishedRules(last), false);
});

test("a limited descendant of a blank version publishes its notice once", async () => {
  const turn = new TurnDirectoryInstructions();
  const scope = { memberRoot: "/repo" };
  const base = { path: "/repo/AGENTS.md", revision: "r1" };
  await turn.load(scope, "/repo", async (directory) => ({
    ...base,
    directory,
    status: "loaded",
    content: " ",
  }));
  assert.equal(turn.publish().body, "");
  const limited = await turn.load(scope, "/repo/specs", async (directory) => ({
    ...base,
    directory,
    status: "limited",
  }));
  assert.equal(turn.hasUnpublishedRules(limited), true);
  assert.match(turn.publish().body, /Read the source file/);
  assert.equal(turn.hasUnpublishedRules(limited), false);
});

test("an empty limited rule and the target ceiling each release mutation after delivery", async () => {
  const turn = new TurnDirectoryInstructions();
  const scope = { memberRoot: "/work" };
  const inspect = async (directory: string): Promise<DirectoryInstruction> => ({
    directory,
    path: directory + "/AGENTS.md",
    status: "limited",
  });
  const first = await turn.load(scope, "/work/0", inspect);
  assert.equal(turn.hasUnpublishedRules(first), true);
  assert.match(turn.publish().body, /\/work\/0\/AGENTS.md/u);
  assert.equal(turn.hasUnpublishedRules(first), false);
  for (let index = 1; index < DIRECTORY_INSTRUCTION_MAX_SOURCES; index++)
    await turn.load(scope, "/work/" + index, inspect);
  const overflow = await turn.load(scope, "/work/overflow", inspect);
  assert.equal(overflow, undefined);
  assert.equal(turn.hasUnpublishedRules(overflow), true);
  assert.match(turn.publish().body, /source limit/u);
  assert.equal(turn.hasUnpublishedRules(overflow), false);
});
