import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeFileSystemAdapter, createSqliteSessionStore } from "@lcode/adapters";
import { denyProjectMemoryDirectory } from "./memory-preference.test-support.js";
import { AgentRuntime, resolveProjectMemoryRoot } from "@lcode/core";
import {
  createInMemorySessionEventStore,
  SessionEventType,
  type Model,
  type ModelRequest,
  type SessionId,
} from "@lcode/contracts";
import { listProtocolSlashCommands } from "../lcode-protocol/slash-commands.js";

for (const location of ["workspace", "profile", "fallback"] as const) {
  const fallback = location === "fallback";
  const storageLocation = fallback ? "workspace" : location;
  const actual = fallback ? "profile" : storageLocation;
  for (const { enabled, use } of [
    { enabled: true, use: true },
    { enabled: false, use: true },
    { enabled: true, use: false },
  ]) {
    if (fallback && (!enabled || !use)) continue;
    test(`submitted /memory inventories and maintains the selected ${location} root (enabled=${enabled}, use=${use})`, async (t) => {
      const root = await mkdtemp(join(await realpath(tmpdir()), "explicit-memory-"));
      if (fallback) denyProjectMemoryDirectory(t, root);
      const cliStorageRoot = join(root, "profile");
      const workspaceIdentity = "fixture-project";
      const memory = {
        enabled,
        use,
        storageLocation,
        cliStorageRoot,
        workspaceIdentity,
        observationEnabled: true,
      };
      const fileSystemPort = createNodeFileSystemAdapter();
      const active = resolveProjectMemoryRoot({
        ...memory,
        storageLocation: actual,
        workspacePath: root,
      });
      const alternate = resolveProjectMemoryRoot({
        ...memory,
        workspacePath: root,
        storageLocation: actual === "profile" ? "workspace" : "profile",
      });
      const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
      const sessionId = "sess_memory_command_fixture" as SessionId;
      const eventStore = createInMemorySessionEventStore();
      const receipt = "Verified release.md and MEMORY.md";
      const fragment = "Read the release manifest before publishing.";
      const finalBody = "Existing workflow\n\n" + fragment;
      let review = false;
      let inspectOnly = false;
      let step = 0;
      const model = {
        providerId: "fixture",
        modelId: "review",
        displayName: "Fixture",
        optionSpecs: { maxOutputTokens: { max: 16384 } },
        options: {},
        properties: {
          contextWindow: 100000,
          inputFormat: { supportsText: true },
          supportsMidConversationSystem: true,
        },
        bind: () => model,
        async generateText(req: ModelRequest) {
          if (!review) return { text: "Understood.", finishReason: "stop", usage: {} };
          const text = req.messages.map((m) => String(m.content)).join("\n");
          if (inspectOnly)
            return { text: "No changes requested.", finishReason: "stop", usage: {} };
          if (step === 0) {
            const system = req.messages
              .filter((m) => m.role === "system")
              .map((m) => m.content)
              .join("\n");
            assert.match(system, /automatic maintenance[^.]*never delete/i);
            assert.match(system, /\/memory[^.]*MemoryMaintenance/);
            assert.doesNotMatch(system, /never claim a memory was deleted/);
            assert.match(text, /activeMemoryRoot/);
            assert.match(text, /alternateMemoryRoot/);
            assert.match(text, /member-release/);
            assert.match(text, /发布流程/);
            assert.match(text, /EARLY_FACT/);
            assert.match(text, /retired-note\.md/);
            assert.match(text, /nested\/fragment\.md/);
            assert.match(text, /overlapCandidates/);
            assert.match(
              text,
              /"recallSummary":\{"status":"observed","turns":1,"entries":1,"characters":33/,
            );
            assert.doesNotMatch(text, /fixture-private-turn/);
            const openingEvents = await eventStore.getEvents(sessionId);
            assert.ok(
              openingEvents.some(
                (event) =>
                  event.type === SessionEventType.ModelStreaming &&
                  JSON.stringify(event.payload).includes("nested/fragment.md"),
              ),
            );
            const messages = await store.messages({ sessionID: sessionId });
            assert.ok(
              messages.some(
                (m) =>
                  m.info.role === "assistant" &&
                  m.parts.some(
                    (p) =>
                      p.type === "text" &&
                      p.text.includes("retired-note.md") &&
                      p.text.includes("nested/fragment.md") &&
                      p.text.includes("member-release"),
                  ),
              ),
              "Inventory must be visible before the first model request",
            );
            assert.doesNotMatch(text, /OLD_PRIVATE_BODY/);
            assert.ok(req.tools?.some((t) => t.name === "MemoryMaintenance"));
            assert.ok(!req.tools?.some((t) => t.name === "Bash" || t.name === "MemoryReview"));
          }
          if (step === 1) assert.match(text, /LATE_SESSION_FACT/);
          if (step === 7) {
            assert.match(text, /missing-topic\.md/);
            await assert.rejects(readFile(join(active, "MEMORY.md")), { code: "ENOENT" });
          }
          const calls = [
            { action: "session", offset: 16000 },
            { action: "write", fileName: "../AGENTS.md", content: "escape" },
            { action: "read", fileName: "release.md" },
            { action: "write", fileName: "release.md", content: finalBody },
            { action: "delete_empty", fileName: "release.md" },
            { action: "delete_empty", fileName: "release" },
            { action: "write", fileName: "MEMORY.md", content: "- [Missing](missing-topic.md)" },
            { action: "write", fileName: "MEMORY.md", content: "- [Release](release.md)" },
            { action: "read", fileName: "nested/fragment.md" },
            { action: "read", fileName: "release.md" },
            { action: "retire_merged", fileName: "nested/fragment.md", target: "release.md" },
            {
              action: "write",
              fileName: "MEMORY.md",
              content: "- [Release](release.md)\n- [Old][o]\n\n[o]: <obsolete.md>",
            },
            { action: "read", fileName: "obsolete.md" },
            { action: "retire_invalid", fileName: "obsolete.md", reason: "Out of date" },
            { action: "write", fileName: "MEMORY.md", content: "- [Release](release.md)" },
            {
              action: "retire_invalid",
              fileName: "obsolete.md",
              reason: "Superseded by the current release manifest",
            },
            { action: "read", fileName: "long-note.md" },
            { action: "retire_invalid", fileName: "long-note.md", reason: "Retired workflow" },
            { action: "read", fileName: "long-note.md", offset: 16000 },
            { action: "retire_invalid", fileName: "long-note.md", reason: "Retired workflow" },
          ];
          if (step === 18) assert.equal((await stat(join(active, "long-note.md"))).size, 16001);
          if (step === 14)
            assert.equal(
              await readFile(join(active, "obsolete.md"), "utf8"),
              "Old release checklist",
            );
          const input = calls[step++];
          return input
            ? {
                text: "",
                finishReason: "tool-calls",
                usage: {},
                toolCalls: [{ id: `fixture_${step}`, name: "MemoryMaintenance", input }],
              }
            : { text: receipt, finishReason: "stop", usage: {} };
        },
      } as unknown as Model;
      const runtime = new AgentRuntime(
        sessionId,
        {
          workingDirectory: root,
          workspacePath: root,
          language: "zh-CN",
          mode: "yolo",
          memory,
          modelSelection: { providerId: "fixture", modelId: "review" },
          modelStreaming: "off",
          compact: { enabled: false },
          mcp: { enabled: false },
          subagents: { enabled: false },
          titleGeneration: { enabled: false },
        },
        {
          sessionStore: store,
          fileSystemPort,
          modelFactory: () => model,
          eventStore,
        },
      );
      try {
        const catalog = await listProtocolSlashCommands({
          workingDirectory: root,
          homeDirectory: root,
          skipUserConfig: true,
        });
        assert.equal(
          catalog.filter((e) => e.name === "memory" && e.source === "builtin").length,
          1,
        );
        await assert.rejects(readFile(active), { code: "ENOENT" });
        await runtime.executeTurn(
          `EARLY_FACT: inspect the release manifest. ${"data ".repeat(3220)} LATE_SESSION_FACT`,
          undefined,
          {
            modelExecution: { memoryExtraction: "skip", selectionScope: "execution" },
          },
        );
        if (enabled && use) assert.ok((await stat(active)).isDirectory());
        else await assert.rejects(stat(active), { code: "ENOENT" });
        await mkdir(active, { recursive: true });
        await mkdir(alternate, { recursive: true });
        await writeFile(join(alternate, "retired-note.md"), "OLD_PRIVATE_BODY");
        await writeFile(join(active, "release.md"), "Existing workflow");
        await mkdir(join(active, "nested"));
        await writeFile(join(active, "nested", "fragment.md"), fragment);
        await writeFile(join(active, "unindexed.md"), "Keep this separate.");
        await writeFile(join(active, "obsolete.md"), "Old release checklist");
        await writeFile(join(active, "long-note.md"), "x".repeat(16001));
        await writeFile(join(active, "release"), "");
        await writeFile(join(root, "AGENTS.md"), "Fixture rules.");
        if (enabled && use) {
          const source = (await store.messages({ sessionID: sessionId })).find(
            (m) => m.info.role === "user",
          )!;
          await fileSystemPort.projectMemory!.effects!.recordTurn({
            rootDir: active,
            turn: {
              schemaVersion: 1,
              workspaceKey:
                "sha256:" + createHash("sha256").update(workspaceIdentity).digest("hex"),
              sessionId,
              sourceMessageId: source.info.id,
              turnId: "fixture-private-turn",
              observedAt: 123,
              status: "completed",
              verification: "unknown",
              entries: [
                {
                  fileName: "release.md",
                  sourceHash: null,
                  matchedTermCount: 1,
                  metadataMatchCount: 1,
                  injectedCharacters: 33,
                },
              ],
            },
          });
        }
        review = true;
        const { response } = await runtime.executeTurn("/memory 发布流程", undefined, {
          intent: {
            sourceCommandId: "fixture-command",
            queueItemId: "fixture-queue",
            clientId: "fixture",
            kind: "sendText",
            admissionSeq: 2,
            admittedAt: 2,
            requestedDelivery: "startNow",
            admittedDelivery: "startNow",
            projectContext: {
              version: 1,
              projectId: "fixture-project",
              revision: 5,
              name: "Release",
              description: "",
              origin: { workspacePath: root },
              execution: { workspacePath: root },
              members: [
                {
                  memberId: "member-release",
                  label: "Release",
                  role: "",
                  description: "",
                  workspacePath: root,
                  sourcePath: root,
                },
              ],
            },
          },
        });
        if (enabled && use) {
          assert.ok(response.includes(receipt));
          assert.match(response, /项目记忆复核/);
          assert.match(response, /nested\/fragment\.md.*→.*release\.md/);
          assert.match(response, /未索引 1.*unindexed\.md/);
          assert.equal(await readFile(join(active, "release.md"), "utf8"), finalBody);
          assert.match(await readFile(join(active, "MEMORY.md"), "utf8"), /\(release\.md\)/);
          for (const removed of ["release", "nested/fragment.md", "obsolete.md", "long-note.md"])
            await assert.rejects(readFile(join(active, removed)), { code: "ENOENT" });
        } else {
          assert.match(response, /禁用/);
          assert.equal(step, 0);
          assert.equal(await readFile(join(active, "release.md"), "utf8"), "Existing workflow");
        }
        assert.equal(
          await readFile(join(alternate, "retired-note.md"), "utf8"),
          "OLD_PRIVATE_BODY",
        );
        assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), "Fixture rules.");
        const messages = await store.messages({ sessionID: sessionId });
        const texts = messages.flatMap((m) =>
          m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])),
        );
        if (enabled && use) {
          const audit = texts.find((text) => text.includes("项目记忆复核"));
          assert.ok(audit && texts.includes(receipt));
          assert.equal(response, receipt + "\n\n" + audit);
          assert.ok(texts.some((text) => text.includes("累计 33 字符")));
          const events = await eventStore.getEvents(sessionId);
          assert.ok(
            events.some(
              (event) =>
                event.type === SessionEventType.ModelStreaming &&
                JSON.stringify(event.payload).includes("项目记忆复核"),
            ),
          );
          inspectOnly = true;
          const rerun = await runtime.executeTurn("/memory");
          assert.match(rerun.response, /已核验变更 0/);
          assert.match(rerun.response, /未索引 1.*unindexed\.md/);
          assert.equal(await readFile(join(active, "release.md"), "utf8"), finalBody);
        } else assert.ok(texts.includes(response));
      } finally {
        runtime.beginShutdown();
        await store.close();
        await rm(root, { recursive: true, force: true });
      }
    });
  }
}
