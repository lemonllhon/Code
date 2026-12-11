import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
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

test("a directory supplement can be created without replacing the inherited file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "exact-rules-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const child = join(root, "child");
  await mkdir(child);
  await mkdir(join(root, ".git"));
  const parent = join(root, "AGENTS.md");
  await writeFile(parent, "root rule");
  const files = createPromptFileOperations(join(root, "library.json"));
  const scope = { kind: "project", workingDirectory: child, target: "directory" } as const;
  const base = await files.readInstructionFile(scope);
  assert.equal(base.path, join(child, "AGENTS.md"));
  assert.equal(base.revision, null);
  const request = {
    scope,
    expectedPath: base.path,
    expectedRevision: null,
    content: "<!-- lcode:inherit -->\nchild rule",
  };
  const saved = await files.saveInstructionFile(request);
  await assert.rejects(files.saveInstructionFile(request));
  assert.equal(saved.content, request.content);
  assert.equal(
    (await files.readInstructionFile({ kind: "project", workingDirectory: root })).content,
    "root rule",
  );
});

test("a lost receipt can be recovered after reconnect and undo checks the post-save revision", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rule-receipts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "AGENTS.md"),
    library = join(root, "profile", "library.json");
  await writeFile(path, "original");
  const files = createPromptFileOperations(library);
  const scope = { kind: "project", workingDirectory: root, target: "directory" } as const;
  const base = await files.readInstructionFile(scope);
  const request = {
    scope,
    expectedPath: path,
    expectedRevision: base.revision,
    content: "updated",
    operationId: "a9e46d93-59f3-487c-af42-dc478ab511e1",
  };
  await files.saveInstructionFile(request);
  const fresh = createPromptFileOperations(library);
  assert.equal((await fresh.saveInstructionFile(request)).content, "updated");
  assert.equal((await fresh.readInstructionFile(scope)).lastOperationId, request.operationId);
  await writeFile(path, "external");
  await assert.rejects(
    fresh.undoInstructionFile({ scope, expectedPath: path, operationId: request.operationId }),
  );
  assert.equal((await fresh.readInstructionFile(scope)).content, "external");
  await writeFile(path, "updated");
  assert.equal(
    (
      await fresh.undoInstructionFile({
        scope,
        expectedPath: path,
        operationId: request.operationId,
      })
    ).content,
    "original",
  );
});

test("a replacement checkout with identical bytes rejects an old draft", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rule-checkout-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "repo");
  const path = join(directory, "AGENTS.md");
  await mkdir(directory);
  await writeFile(path, "same bytes");
  const files = createPromptFileOperations(join(root, "profile", "library.json"));
  const scope = { kind: "project", workingDirectory: directory } as const;
  const base = await files.readInstructionFile(scope);
  await rename(directory, join(root, "previous"));
  await mkdir(directory);
  await writeFile(path, "same bytes");
  await assert.rejects(
    files.saveInstructionFile({
      scope,
      expectedPath: path,
      expectedRevision: base.revision,
      targetId: base.targetId,
      operationId: crypto.randomUUID(),
      content: "wrong checkout",
    }),
    /checkout changed/i,
  );
  assert.equal((await files.readInstructionFile(scope)).content, "same bytes");
});

test("a unique unchanged rule can be replaced across an unrelated external edit and undone", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "rule-merge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "AGENTS.md");
  const files = createPromptFileOperations(join(dir, "profile", "library.json"));
  const scope = { kind: "project", workingDirectory: dir } as const;
  const base = "Heading\r\n- old\r\nTail\r\n";
  await writeFile(path, base);
  const current = await files.readInstructionFile(scope);
  const request = {
    scope,
    expectedPath: path,
    targetId: current.targetId,
    expectedRevision: current.revision,
    baseContent: base,
    content: base.replace("- old", "- new"),
    operationId: crypto.randomUUID(),
  };
  await writeFile(path, base.replace("Heading", "User heading"));
  const saved = await files.saveInstructionFile(request);
  assert.equal(saved.content, request.content.replace("Heading", "User heading"));
  assert.equal((await files.saveInstructionFile(request)).content, saved.content);
  assert.equal(
    (
      await files.undoInstructionFile({
        scope,
        expectedPath: path,
        operationId: request.operationId,
      })
    ).content,
    base.replace("Heading", "User heading"),
  );
  await writeFile(path, base.replace("- old", "- changed"));
  await assert.rejects(
    files.saveInstructionFile({ ...request, operationId: crypto.randomUUID() }),
    /changed/,
  );
});
