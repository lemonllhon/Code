import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  appSettingsSchema,
  buildRemoteWorkspaceIdentity,
  type AppSettings,
  type LCodeImportableSessionCandidate,
  type ProjectDefinition,
} from "@lcode/shared";
import { applyProjectMutation } from "#src/domains/settings/app-settings/projectMutations.js";
import { resolveSessionImportProject } from "./sessionImportProject.js";

test("迁移复用混合项目，缺失时保存多目录项目；重复导入、同路径远端与冲突不串写", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-import-project-"));
  try {
    const [first, second, third, fourth] = ["first", "second", "third", "fourth"].map((name) =>
      join(root, name),
    ) as [string, string, string, string];
    await Promise.all([first, second, third, fourth].map((path) => mkdir(path)));
    const remoteIdentity = buildRemoteWorkspaceIdentity(first, {
      kind: "ssh",
      host: "fixture.invalid",
      username: "fixture",
    });
    const mixed: ProjectDefinition = {
      id: "mixed",
      name: "Existing mixed project",
      primaryFolderPath: first,
      sourceFolderPaths: [first, second],
      revision: 3,
      primaryMemberId: "local-first",
      memberOrder: ["local-first", "local-second", "remote-first"],
      members: [
        {
          id: "local-first",
          path: first,
          source: { kind: "local" },
          role: "",
          label: "",
          description: "",
          enabled: true,
        },
        {
          id: "local-second",
          path: second,
          source: { kind: "local" },
          role: "",
          label: "",
          description: "",
          enabled: true,
        },
        {
          id: "remote-first",
          path: first,
          source: { kind: "remote", deviceId: "fixture-device", workspaceIdentity: remoteIdentity },
          role: "",
          label: "",
          description: "",
          enabled: true,
        },
      ],
    };
    let settings: AppSettings = appSettingsSchema.parse({
      projectDefinitions: { version: 1, projects: [mixed] },
    });
    let writes = 0;
    const port = {
      get: async () => settings,
      mutateProject: async (request: Parameters<typeof applyProjectMutation>[1]) => {
        writes++;
        const { next, result } = await applyProjectMutation(settings, request);
        if (next) settings = next;
        return result;
      },
    };
    const candidate: LCodeImportableSessionCandidate = {
      provider: "codex",
      sessionId: "fixture-session",
      workspacePath: second,
      sourcePath: "fixture.jsonl",
      updatedAt: 1,
      sourceProject: { id: "source", name: "Source project", workspacePaths: [first, second] },
    };
    const reused = await resolveSessionImportProject(port, candidate, {});
    assert.equal(reused.workspacePath, first);
    assert.equal(reused.project?.id, "mixed");
    assert.deepEqual(reused.project?.members, mixed.members);
    assert.equal(writes, 0);
    const extended = await resolveSessionImportProject(
      port,
      {
        ...candidate,
        sourceProject: { ...candidate.sourceProject!, workspacePaths: [first, second, third] },
      },
      {},
    );
    assert.deepEqual(extended.project?.sourceFolderPaths, [first, second, third]);
    assert.deepEqual(
      extended.project?.members?.find((member) => member.id === "remote-first"),
      mixed.members![2],
    );
    assert.equal(extended.project?.memberOrder?.length, 4);
    settings = appSettingsSchema.parse({ projectDefinitions: { version: 1, projects: [mixed] } });
    writes = 0;
    const createdCandidate = {
      ...candidate,
      workspacePath: third,
      sourceProject: { id: "new", name: "New source", workspacePaths: [third, fourth] },
    };
    const created = await resolveSessionImportProject(port, createdCandidate, {});
    assert.equal(created.project?.name, "New source");
    assert.deepEqual(created.project?.sourceFolderPaths, [third, fourth]);
    assert.equal(
      (await resolveSessionImportProject(port, createdCandidate, {})).project?.id,
      created.project?.id,
    );
    assert.equal(writes, 1);
    assert.equal(
      (
        await resolveSessionImportProject(port, createdCandidate, {
          workspaceIdentity: remoteIdentity,
        })
      ).project?.id,
      created.project?.id,
      "跨目录批量导入不能套用当前工作区 identity",
    );
    const remoteOnly = {
      ...mixed,
      id: "remote-only",
      workspaceIdentity: remoteIdentity,
      sourceFolderPaths: [first],
      members: undefined,
    };
    settings = appSettingsSchema.parse({
      projectDefinitions: { version: 1, projects: [remoteOnly] },
    });
    assert.notEqual(
      (await resolveSessionImportProject(port, candidate, {})).project?.id,
      "remote-only",
    );
    settings = appSettingsSchema.parse({
      projectDefinitions: {
        version: 1,
        projects: [
          mixed,
          {
            ...mixed,
            id: "other",
            primaryFolderPath: second,
            sourceFolderPaths: [second, first],
            members: undefined,
          },
        ],
      },
    });
    await assert.rejects(resolveSessionImportProject(port, candidate, {}), /ambiguous/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
