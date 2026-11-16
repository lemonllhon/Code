import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { projectContextForDefinition } from "@lcode/shared";
import { executionSetFixture } from "./adapters/testFixture.js";
import { createProjectExecutionSetService } from "./node.js";
import { createWorktreeService } from "../worktree/node.js";

async function setup(
  t: Parameters<typeof executionSetFixture>[0],
  beforePrepare?: (f: Awaited<ReturnType<typeof executionSetFixture>>) => Promise<void>,
) {
  const f = await executionSetFixture(t);
  await beforePrepare?.(f);
  const origin = { workspacePath: f.repositories[0]! };
  const context = (paths = f.repositories, revision = 1) =>
    projectContextForDefinition(
      {
        id: "project",
        name: "Project",
        revision,
        primaryFolderPath: origin.workspacePath,
        sourceFolderPaths: paths,
        members: paths.map((path, i) => ({
          id: `member-${i}`,
          path,
          label: "",
          description: "",
          role: "",
          enabled: true,
        })),
      },
      origin,
    );
  const options = {
    dataDir: join(f.root, "sets"),
    worktrees: f.worktrees,
    stopSessions: async (s: { sessions: Array<{ sessionId: string }> }) => ({
      stopped: true as const,
      sessionIds: s.sessions.map((s) => s.sessionId),
    }),
  };
  const owner = createProjectExecutionSetService(options);
  const set = await owner.prepare({
    operationId: "create",
    name: "Feature",
    projectContext: context(),
    baseRefs: Object.fromEntries(context().members.map((member) => [member.memberId, "main"])),
  });
  assert.equal(set.status, "ready", set.error);
  const target = { ...origin, executionSetId: set.id, sessionId: "old" };
  const scope = { ...origin, executionSetId: set.id };
  await owner.attachSession({ ...target, operationId: "old" });
  await owner.attachSession({ ...target, sessionId: "sibling", operationId: "sibling" });
  const addRepository = async () => {
    await f.command(f.root, "init", "--initial-branch=main", "edge");
    const edge = join(f.root, "edge");
    await f.command(edge, "config", "user.name", "Fixture");
    await f.command(edge, "config", "user.email", "fixture@example.invalid");
    await writeFile(join(edge, "edge.txt"), "edge");
    await f.command(edge, "add", ".");
    await f.command(edge, "commit", "-m", "edge");
    return edge;
  };
  return {
    ...f,
    worktreeOptions: f.options,
    origin,
    context,
    options,
    owner,
    set,
    target,
    scope,
    addRepository,
  };
}

test("old and new chats transparently gain a third worktree without touching existing edits", async (t) => {
  const f = await setup(t);
  const frozen = await f.owner.resolveContext(f.target);
  const first = frozen.reference.bindings[0]!;
  await writeFile(join(first.workspacePath, "user-edit.txt"), "keep my edit");
  const leases = await f.owner.acquireExecution({ ...f.target, ownerId: "running-old-input" });
  t.after(async () => {
    for (const l of leases)
      await f.worktrees.releaseCheckout({ token: l.token, ownerId: l.ownerId });
  });
  const edge = await f.addRepository();
  await f.command(f.repositories[0]!, "commit", "--allow-empty", "-m", "source main advanced");
  const input = { ...f.target, projectContext: f.context([...f.repositories, edge], 2) };
  const other = createProjectExecutionSetService(f.options);
  const [a, b] = await Promise.all([
    f.owner.synchronizeProject(input),
    other.synchronizeProject(input),
  ]);
  assert.equal(a.projectContext.revision, 2);
  assert.equal(b.projectContext.revision, 2);
  assert.equal(a.repositories.length, 3);
  assert.equal(a.projectUpdate, undefined);
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        a.repositories.filter((r) => f.set.repositories.some((old) => old.id === r.id)),
      ),
    ),
    JSON.parse(JSON.stringify(f.set.repositories)),
  );
  assert.equal(await readFile(join(first.workspacePath, "user-edit.txt"), "utf8"), "keep my edit");
  assert.equal(frozen.context.members.length, 2, "already accepted input stays frozen");
  for (const sessionId of ["old", "sibling", "new"]) {
    if (sessionId === "new")
      await other.attachSession({ ...f.target, sessionId, operationId: "new" });
    const next = await other.resolveContext({ ...f.target, sessionId });
    assert.equal(next.context.members.length, 3);
    for (const m of next.context.members) assert.notEqual(m.workspacePath, m.sourcePath);
  }
  const views = await other.bindings(f.scope);
  for (const view of views)
    for (const id of ["old", "sibling", "new"])
      assert.ok(
        view.binding!.consumers?.some(
          (c) => c.owner.kind === "session" && c.owner.sessionId === id,
        ),
      );
  assert.equal((await f.worktrees.list({ workspacePath: edge })).length, 1);
  assert.equal(await f.command(edge, "branch", "--show-current"), "main");
  assert.equal(
    (await other.synchronizeProject({ ...input, projectContext: f.context() })).projectContext
      .revision,
    2,
  );
  const replay = await other.prepare({
    operationId: "create",
    name: "Feature",
    projectContext: f.context(),
    baseRefs: Object.fromEntries(f.context().members.map((member) => [member.memberId, "main"])),
  });
  assert.equal(replay.repositories.length, 3, "original preparation replay cannot drop additions");
});

test("lost new checkout ACK resumes after restart and archive covers candidate resources", async (t) => {
  const f = await setup(t);
  const edge = await f.addRepository();
  const worktrees = Object.create(f.worktrees) as typeof f.worktrees;
  let created: string | undefined;
  worktrees.prepareOwnedBinding = async (request) => {
    const b = await f.worktrees.prepareOwnedBinding(request);
    created = b.id;
    throw new Error("Lost new checkout ACK");
  };
  const faulty = createProjectExecutionSetService({ ...f.options, worktrees });
  const input = { ...f.target, projectContext: f.context([...f.repositories, edge], 2) };
  await assert.rejects(faulty.synchronizeProject(input), /Lost new checkout ACK/);
  assert.equal((await f.owner.resolveContext(f.target)).context.members.length, 2);
  const pending = (await f.owner.get(f.scope))!;
  assert.ok(pending.projectUpdate);
  const archived = await f.owner.archive({ ...f.scope, operationId: "archive" });
  assert.equal(archived.status, "archived", archived.error);
  assert.equal(
    (await f.worktrees.list({ workspacePath: edge })).find((b) => b.id === created)?.status,
    "archived",
  );
  const restored = await f.owner.restore({ ...f.scope, operationId: "restore" });
  assert.equal(restored.status, "ready", restored.error);
  await f.owner.attachSession({ ...f.target, operationId: "reattach" });
  const next = await createProjectExecutionSetService(f.options).synchronizeProject(input);
  assert.equal(next.repositories.length, 3);
  assert.equal(next.repositories.find((r) => r.repositoryRoot === edge)?.bindingId, created);
});

test("same-repository additions reuse binding and missing or changed members never publish half scope", async (t) => {
  const f = await setup(t);
  const front = f.repositories[0]!;
  const child = join(front, "shared");
  await mkdir(child);
  await writeFile(join(child, "schema.txt"), "schema");
  await f.command(front, "add", ".");
  await f.command(front, "commit", "-m", "later directory");
  await assert.rejects(
    f.owner.synchronizeProject({
      ...f.target,
      projectContext: f.context([...f.repositories, child], 2),
    }),
    /absent|directory/,
  );
  assert.equal((await f.owner.get(f.scope))!.projectContext.revision, 1);
  const moved = f.context([front, join(f.root, "moved")], 3);
  await assert.rejects(
    f.owner.synchronizeProject({ ...f.target, projectContext: moved }),
    /changed|moved|directory/,
  );
  const foreign = f.context();
  foreign.projectId = "other";
  await assert.rejects(
    f.owner.synchronizeProject({ ...f.target, projectContext: foreign }),
    /project|scope/,
  );
  const edge = await f.addRepository();
  const next = await f.owner.synchronizeProject({
    ...f.target,
    projectContext: f.context([...f.repositories, edge], 4),
  });
  assert.equal(next.repositories.length, 3);
  const member = next.projectContext.members.find((m) => m.sourcePath === edge)!;
  await access(edge);
  assert.ok(member);
});

test("tracked subfolder additions reuse original worktree and project removal does not drop prior members", async (t) => {
  const f = await setup(t, async (f) => {
    const repo = f.repositories[0]!;
    await mkdir(join(repo, "shared"));
    await writeFile(join(repo, "shared", "schema.txt"), "schema");
    await f.command(repo, "add", ".");
    await f.command(repo, "commit", "-m", "shared baseline");
  });
  const child = join(f.repositories[0]!, "shared");
  const next = await f.owner.synchronizeProject({
    ...f.target,
    projectContext: f.context([...f.repositories, child], 2),
  });
  assert.equal(next.repositories.length, 2);
  assert.equal(next.projectContext.members.length, 3);
  const resolved = await f.owner.resolveContext(f.target);
  const member = resolved.context.members.find((m) => m.sourcePath === child)!;
  const parent = resolved.context.members.find((m) => m.sourcePath === f.repositories[0])!;
  assert.equal(member.bindingId, parent.bindingId);
  await access(join(member.workspacePath, "schema.txt"));
  const removed = await f.owner.synchronizeProject({
    ...f.target,
    projectContext: f.context([f.repositories[0]!], 3),
  });
  assert.equal(removed.projectContext.members.length, 3);
  assert.deepEqual(
    removed.repositories.map((r) => r.bindingId),
    next.repositories.map((r) => r.bindingId),
  );
  const mixed = f.context([...f.repositories, child], 4);
  mixed.members[2]!.workspaceIdentity = "foreign-device";
  await assert.rejects(
    f.owner.synchronizeProject({ ...f.target, projectContext: mixed }),
    /changed|device|Mixed/,
  );
  assert.equal((await f.owner.get(f.scope))!.projectContext.revision, 3);
});

test("failed new dependency preparation never reruns without existing explicit retry authorization", async (t) => {
  const f = await setup(t);
  const edge = await f.addRepository();
  let executions = 0,
    allowSuccess = false;
  const runner = createWorktreeService({
    ...f.worktreeOptions,
    validate: async () => {
      executions++;
      return { exitCode: allowSuccess ? 0 : 1, output: "fixture dependency failure" };
    },
  });
  const worktrees = Object.create(f.worktrees) as typeof f.worktrees;
  const prepared: string[] = [];
  worktrees.prepareOwnedBinding = async (request) => {
    prepared.push(request.workspacePath);
    return runner.prepareOwnedBinding({ ...request, setupCommands: ["fixture-setup"] });
  };
  const owner = createProjectExecutionSetService({ ...f.options, worktrees });
  const input = { ...f.target, projectContext: f.context([...f.repositories, edge], 2) };
  await assert.rejects(
    owner.synchronizeProject({ ...input, sessionId: "unknown" }),
    /not attached/,
  );
  await assert.rejects(owner.synchronizeProject(input), /fixture dependency failure/);
  assert.equal(executions, 1);
  assert.equal((await owner.resolveContext(f.target)).context.members.length, 2);
  assert.ok(
    prepared.every((path) => path === edge),
    "existing repositories must never prepare again",
  );
  allowSuccess = true;
  await assert.rejects(owner.synchronizeProject(input), /retry|failed|preparation/i);
  assert.equal(executions, 1);
  const recovered = await owner.retry({ ...f.scope, operationId: f.set.requestId });
  assert.equal(recovered.projectContext.members.length, 3);
  assert.equal(recovered.projectUpdate, undefined);
  assert.equal(executions, 2);
});
