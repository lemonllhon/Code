import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { appSettingsSchema, type AppSettings } from "@lcode/shared";
import { resolveProjectMemoryRoot } from "@lcode/shared/node";
import {
  getConfiguredDataBaseDir,
  getLCodeDataRootDir,
  setDataBaseDir,
} from "#src/foundation/paths.js";
import { createMemoryService } from "./memoryService.js";

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(await realpath(tmpdir()), "lcode-memory-preference-service-"));
  const previous = getConfiguredDataBaseDir();
  setDataBaseDir(base);
  const settings: AppSettings = appSettingsSchema.parse({ recentProjects: [] });
  const service = createMemoryService({
    settingService: {
      get: async () => settings,
      update: async (patch) => {
        Object.assign(settings, patch);
      },
    },
  });
  async function project(name: string) {
    const workspacePath = join(base, name);
    await mkdir(workspacePath);
    settings.recentProjects!.push(workspacePath);
    const input = { cliStorageRoot: join(getLCodeDataRootDir(), "cli"), workspacePath };
    const profile = resolveProjectMemoryRoot({ ...input, storageLocation: "profile" });
    const workspace = resolveProjectMemoryRoot({ ...input, storageLocation: "workspace" });
    return { workspacePath, workspace, profile };
  }
  // 仅在当前测试拥有的路径上注入系统错误；不依赖管理员权限、chmod 或平台 ACL 差异。
  const denyMkdir = new Map<string, string>();
  const denyRead = new Set<string>();
  const make = fs.mkdir;
  const stat = fs.lstat;
  const makeMock = t.mock.method(fs, "mkdir", async (...args: Parameters<typeof make>) => {
    const code = denyMkdir.get(String(args[0]));
    if (code) throw Object.assign(new Error(code), { code, path: args[0], syscall: "mkdir" });
    return make(...args);
  });
  const statMock = t.mock.method(fs, "lstat", async (...args: Parameters<typeof stat>) => {
    if (denyRead.has(String(args[0])))
      throw Object.assign(new Error("read denied"), { code: "EACCES", path: args[0] });
    return stat(...args);
  });
  syncBuiltinESMExports();
  t.after(async () => {
    makeMock.mock.restore();
    statMock.mock.restore();
    syncBuiltinESMExports();
    setDataBaseDir(previous);
    await rm(base, { recursive: true, force: true });
  });
  return { project, service, settings, denyMkdir, denyRead };
}

async function seed(root: string, content: string) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "fact.md"), content);
}

test("a restricted project falls back independently and unavailable roots do not abort the switch", async (t) => {
  const { project, service, settings, denyMkdir } = await fixture(t);
  const fallback = await project("restricted");
  const unavailable = await project("unavailable");
  const normal = await project("writable");
  await seed(fallback.profile, "protected");
  await seed(normal.profile, "migrate me");
  denyMkdir.set(dirname(fallback.workspace), "EPERM");
  denyMkdir.set(dirname(unavailable.workspace), "EROFS");
  denyMkdir.set(dirname(unavailable.profile), "EACCES");
  assert.deepEqual(await service.changeStorageLocation({ location: "workspace" }), {
    location: "workspace",
    copiedCount: 1,
    conflictCount: 0,
    fallbackCount: 1,
    unavailableCount: 1,
  });
  assert.equal(settings.memoryStorageLocation, "workspace");
  assert.equal(settings.memoryStorageRevision, 1);
  assert.equal(await readFile(join(normal.workspace, "fact.md"), "utf8"), "migrate me");
  assert.equal(await readFile(join(fallback.profile, "fact.md"), "utf8"), "protected");
  await assert.rejects(fs.stat(fallback.workspace), { code: "ENOENT" });
});

test("workspace preview follows the prepared location while explicit catalog reads stay scoped", async (t) => {
  const { project, service, settings, denyMkdir } = await fixture(t);
  const { workspacePath, profile, workspace } = await project("restricted");
  await seed(profile, "profile version");
  await seed(workspace, "workspace version");
  denyMkdir.set(join(dirname(workspace), "memory-state"), "EROFS");
  const result = await service.changeStorageLocation({ location: "workspace" });
  assert.equal(result.fallbackCount, 1);
  denyMkdir.clear();
  const read = () => service.readWorkspaceMemoryFile!({ workspacePath, fileName: "fact.md" });
  assert.equal((await read()).content, "profile version");
  const list = await service.listProjectMemories();
  assert.equal(list.length, 2);
  const local = list.find((item) => item.storageLocation === "workspace")!;
  const explicit = await service.readProjectMemoryFile({
    workspaceId: local.id,
    fileName: "fact.md",
  });
  assert.equal(explicit.content, "workspace version");
  await assert.rejects(fs.stat(join(dirname(workspace), "memory-state")), { code: "ENOENT" });
  const retry = await service.changeStorageLocation({ location: "workspace" });
  assert.equal(retry.fallbackCount, undefined);
  assert.equal(settings.memoryStorageRevision, 1);
  assert.equal((await read()).content, "workspace version");
});

test("catalog and previews isolate permission errors without bypassing scope checks", async (t) => {
  const { project, service, settings, denyRead } = await fixture(t);
  const { workspacePath, profile, workspace } = await project("restricted");
  const other = await project("other");
  await seed(workspace, "private");
  await seed(profile, "safe copy");
  await seed(other.workspace, "unrelated");
  settings.memoryStorageLocation = "workspace";
  const target = (await service.listProjectMemories()).find(
    (item) => item.memoryRoot === workspace,
  )!;
  denyRead.add(dirname(workspace));
  const roots = (await service.listProjectMemories()).map((item) => item.memoryRoot);
  assert.deepEqual(roots.sort(), [profile, other.workspace].sort());
  const preview = await service.readWorkspaceMemoryFile!({ workspacePath, fileName: "fact.md" });
  assert.equal(preview.content, "safe copy");
  await assert.rejects(
    service.readProjectMemoryFile({ workspaceId: target.id, fileName: "fact.md" }),
    { code: "EACCES" },
  );
  await assert.rejects(
    service.readWorkspaceMemoryFile!({
      workspacePath,
      fileName: "fact.md",
      workspaceIdentity: "other",
    }),
  );
  await assert.rejects(
    service.readWorkspaceMemoryFile!({ workspacePath, fileName: "../fact.md" }),
    /Invalid/,
  );
  denyRead.add(workspacePath);
  assert.equal((await service.listProjectMemories()).length, 2);
});

test("ordinary I/O errors still fail preparation without committing the preference", async (t) => {
  const { project, service, settings, denyMkdir } = await fixture(t);
  const { workspace } = await project("broken");
  denyMkdir.set(dirname(workspace), "EIO");
  await assert.rejects(service.changeStorageLocation({ location: "workspace" }), { code: "EIO" });
  assert.equal(settings.memoryStorageRevision ?? 0, 0);
  assert.equal(settings.memoryStorageLocation ?? "profile", "profile");
});

test("inaccessible profile roots or subfolders do not hide accessible siblings", async (t) => {
  const { project, service, denyRead } = await fixture(t);
  const first = await project("first");
  const second = await project("second");
  await seed(first.profile, "hidden");
  await seed(second.profile, "visible");
  await seed(join(second.profile, "nested"), "hidden");
  denyRead.add(first.profile);
  denyRead.add(join(second.profile, "nested"));
  const list = await service.listProjectMemories();
  assert.equal(list.length, 1);
  assert.equal(list[0]?.memoryRoot, second.profile);
  assert.deepEqual(
    list[0]?.files.map((file) => file.name),
    ["fact.md"],
  );
});
