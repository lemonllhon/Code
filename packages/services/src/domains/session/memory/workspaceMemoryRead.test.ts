import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appSettingsSchema, buildRemoteWorkspaceIdentity, type AppSettings } from "@lcode/shared";
import { resolveProjectMemoryRoot } from "@lcode/shared/node";
import { getLCodeDataRootDir, setDataBaseDir } from "#src/foundation/paths.js";
import { createMemoryService } from "./memoryService.js";

async function createWorkspaceMemoryFixture(storageLocation: "profile" | "workspace" = "profile") {
  const directory = await mkdtemp(join(tmpdir(), "workspace-memory-read-"));
  setDataBaseDir(directory);
  const workspacePath = join(directory, "demo-repo");
  await mkdir(workspacePath, { recursive: true });
  let settings: AppSettings = {
    ...appSettingsSchema.parse({ recentProjects: [workspacePath] }),
    memoryStorageLocation: storageLocation,
  };
  const service = createMemoryService({
    settingService: {
      get: async () => settings,
      update: async (patch) => {
        settings = { ...settings, ...patch };
      },
    },
  });
  return {
    directory,
    workspacePath,
    service,
    setStorageLocation: (next: "profile" | "workspace") => {
      settings = { ...settings, memoryStorageLocation: next };
    },
    memoryRoot: (options?: {
      workspaceIdentity?: string;
      storageLocation?: "profile" | "workspace";
    }) =>
      resolveProjectMemoryRoot({
        cliStorageRoot: join(getLCodeDataRootDir(), "cli"),
        workspacePath,
        ...(options?.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
        storageLocation: options?.storageLocation ?? settings.memoryStorageLocation ?? "profile",
      }),
    cleanup: async () => {
      setDataBaseDir(null);
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("readWorkspaceMemoryFile prefers active storageLocation and falls back on ENOENT", async () => {
  const h = await createWorkspaceMemoryFixture("workspace");
  try {
    const workspaceRoot = h.memoryRoot({ storageLocation: "workspace" });
    const profileRoot = h.memoryRoot({ storageLocation: "profile" });
    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(profileRoot, { recursive: true });
    await writeFile(join(workspaceRoot, "shared.md"), "# Workspace copy");
    await writeFile(join(profileRoot, "shared.md"), "# Profile copy");
    await writeFile(join(profileRoot, "legacy.md"), "# Legacy profile memory");

    const preferred = await h.service.readWorkspaceMemoryFile!({
      workspacePath: h.workspacePath,
      fileName: "shared.md",
    });
    assert.equal(preferred.content, "# Workspace copy");

    // 仅存在于另一存储位置时按 ENOENT 回查，避免切换存储位置后旧会话召回悬停空白。
    const fallback = await h.service.readWorkspaceMemoryFile!({
      workspacePath: h.workspacePath,
      fileName: "legacy.md",
    });
    assert.equal(fallback.content, "# Legacy profile memory");

    h.setStorageLocation("profile");
    const profilePreferred = await h.service.readWorkspaceMemoryFile!({
      workspacePath: h.workspacePath,
      fileName: "shared.md",
    });
    assert.equal(profilePreferred.content, "# Profile copy");
  } finally {
    await h.cleanup();
  }
});

test("readWorkspaceMemoryFile isolates workspaceIdentity and rejects remote or traversal inputs", async () => {
  const h = await createWorkspaceMemoryFixture("workspace");
  try {
    const isolatedRoot = h.memoryRoot({
      workspaceIdentity: "local-worktree-owner",
      storageLocation: "workspace",
    });
    await mkdir(isolatedRoot, { recursive: true });
    await writeFile(join(isolatedRoot, "isolated.md"), "worktree scoped fact");

    const loaded = await h.service.readWorkspaceMemoryFile!({
      workspacePath: h.workspacePath,
      workspaceIdentity: "local-worktree-owner",
      fileName: "isolated.md",
    });
    assert.equal(loaded.content, "worktree scoped fact");

    // 缺少或不同的 identity 不得越权读取隔离目录文件
    await assert.rejects(() =>
      h.service.readWorkspaceMemoryFile!({
        workspacePath: h.workspacePath,
        fileName: "isolated.md",
      }),
    );

    // 拒绝远端 workspaceIdentity、相对路径及路径穿越
    const remoteIdentity = buildRemoteWorkspaceIdentity("/repo", { kind: "wsl", distro: "Ubuntu" });
    await assert.rejects(
      () =>
        h.service.readWorkspaceMemoryFile!({
          workspacePath: h.workspacePath,
          workspaceIdentity: remoteIdentity,
          fileName: "isolated.md",
        }),
      /Remote Project Memory/u,
    );
    await assert.rejects(
      () =>
        h.service.readWorkspaceMemoryFile!({
          workspacePath: "relative/repo",
          fileName: "isolated.md",
        }),
      /local absolute path/u,
    );
    await assert.rejects(
      () =>
        h.service.readWorkspaceMemoryFile!({
          workspacePath: h.workspacePath,
          workspaceIdentity: "local-worktree-owner",
          fileName: "../secret.md",
        }),
      /Invalid Project Memory file name/u,
    );
  } finally {
    await h.cleanup();
  }
});
