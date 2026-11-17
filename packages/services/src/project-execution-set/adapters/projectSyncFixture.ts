import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { projectContextForDefinition } from "@lcode/shared";
import { executionSetFixture } from "./testFixture.js";
import { createProjectExecutionSetService } from "../node.js";

export async function setupProjectSync(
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
