import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPromptFileOperations } from "./promptFiles.js";

test("prompt settings resolve the effective project rule and reject conflicting saves", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-prompt-settings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const child = join(project, "src");
  await mkdir(child, { recursive: true });
  await mkdir(join(project, ".git"));
  const path = join(project, "AGENTS.md");
  await writeFile(path, "Original");
  const files = createPromptFileOperations(join(root, "profile", "prompt-library.json"));
  const scope = { kind: "project" as const, workingDirectory: child };
  const first = await files.readInstructionFile(scope);
  assert.equal(first.path, path);
  await writeFile(path, "External edit");
  await assert.rejects(
    files.saveInstructionFile({
      scope,
      expectedPath: path,
      expectedRevision: first.revision,
      content: "Stale editor",
    }),
    /changed/u,
  );
  const current = await files.readInstructionFile(scope);
  assert.equal(current.content, "External edit");
  const saved = await files.saveInstructionFile({
    scope,
    expectedPath: path,
    expectedRevision: current.revision,
    content: "Saved",
  });
  assert.equal(saved.content, "Saved");
});

test("a prompt library write is atomic across two stale editors", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-prompt-library-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "prompt-library.json");
  const left = createPromptFileOperations(path);
  const right = createPromptFileOperations(path);
  const results = await Promise.allSettled(
    [left, right].map((service, index) =>
      service.changePromptLibrary({
        expectedRevision: 0,
        change: {
          kind: "savePrompt",
          title: `Prompt ${index}`,
          folders: [],
          content: "Check the result.",
        },
      }),
    ),
  );
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const library = await right.readPromptLibrary();
  assert.equal(library.revision, 1);
  assert.equal(library.prompts.length, 1);
});

test(
  "an open host observes atomic prompt changes from another host",
  { timeout: 5_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "lcode-prompt-watch-"));
    const path = join(directory, "profile", "prompt-library.json");
    const reader = createPromptFileOperations(path);
    const writer = createPromptFileOperations(path);
    const firstChange = Promise.withResolvers<void>();
    const secondChange = Promise.withResolvers<void>();
    const subscription = reader.onDidChangePromptLibrary(() => {
      void reader.readPromptLibrary().then((library) => {
        if (library.revision === 1) firstChange.resolve();
        if (library.revision === 2) secondChange.resolve();
      }, firstChange.reject);
    });
    t.after(async () => {
      subscription.dispose();
      await rm(directory, { recursive: true, force: true });
    });
    assert.equal((await reader.readPromptLibrary()).revision, 0);
    const saved = await writer.changePromptLibrary({
      expectedRevision: 0,
      change: { kind: "savePrompt", title: "Review", folders: [], content: "Check the diff." },
    });
    await firstChange.promise;
    await writer.changePromptLibrary({
      expectedRevision: saved.revision,
      change: {
        kind: "savePrompt",
        id: saved.prompts[0]!.id,
        title: "Review",
        folders: [],
        content: "Check the tests.",
      },
    });
    await secondChange.promise;
    assert.equal(
      (await reader.readPromptLibrary()).prompts[0]?.versions.at(-1)?.content,
      "Check the tests.",
    );
  },
);
