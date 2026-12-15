import assert from "node:assert/strict";
import fs, {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AppSettings } from "@lcode/shared";
import { updateConfigDocument } from "#src/domains/extensions/remote-sync/configDocument.js";
import { createLspSettings } from "./lspSettings.js";
import { Emitter } from "@lcode/rpc";

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "lcode-lsp-settings-"));
  const previous = process.env.LCODE_DATA_BASE_DIR;
  process.env.LCODE_DATA_BASE_DIR = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.LCODE_DATA_BASE_DIR;
    else process.env.LCODE_DATA_BASE_DIR = previous;
    await rm(home, { recursive: true, force: true });
  });
  const path = join(home, ".lcode", "cli", "config.json");
  const workspacePath = join(home, "workspace");
  const other = join(home, "other");
  const alias = join(home, "alias");
  await mkdir(join(workspacePath, ".lcode"), { recursive: true });
  await mkdir(other);
  await symlink(workspacePath, alias, "junction");
  const root = await realpath(workspacePath);
  const settings: AppSettings = {
    locale: "en-US",
    recentProjects: [workspacePath, alias],
    localProjects: [],
  };
  const service = createLspSettings(
    async () => settings,
    async () => {
      throw new Error("offline");
    },
  );
  // LIFO：先释放 service（关闭配置目录监听句柄与后台任务），再删除临时目录并还原环境变量。
  t.after(() => service.dispose());
  const target = { workspacePath, root };
  const read = async () => JSON.parse(await readFile(path, "utf8"));
  return { path, target, alias, other, service, read, settings };
}

test("sidebar snapshots follow live roots, active servers and notify live teardown on config change", async (t) => {
  const { settings, target, alias } = await fixture(t);
  const changed = new Emitter<void>();
  let roots: string[] = [];
  let notifications = 0;
  let configNotifications = 0;
  let probes = 0;
  const owner = createLspSettings(
    async () => settings,
    async () => {
      probes++;
    },
    undefined,
    undefined,
    {
      roots: () => roots,
      serversByRoot: () =>
        roots.length ? new Map([[target.root, ["rust-analyzer", "typescript"]]]) : new Map(),
      notifyConfigChanged: () => configNotifications++,
      onDidChange: changed.event,
    },
  );
  t.after(() => owner.dispose());
  owner.onDynamicLspWorkspaceStatusesChanged()(() => notifications++);
  const read = () =>
    owner.getLspWorkspaceStatuses({ workspacePaths: [target.workspacePath, alias] });
  await owner.updateLspSettings({ ...target, kind: "enabled", value: true });
  await owner.updateLspSettings({ ...target, kind: "trusted", value: true });
  assert.equal(notifications, 2);
  assert.equal(configNotifications, 2);
  assert.ok((await read()).every((item) => item.trusted && !item.running && !item.activeServers));
  roots = [target.root];
  changed.fire();
  assert.equal(notifications, 3);
  const runningSnapshots = await read();
  assert.ok(runningSnapshots.every((item) => item.running));
  assert.deepEqual(runningSnapshots[0]?.activeServers, ["rust-analyzer", "typescript"]);
  await owner.updateLspSettings({ ...target, kind: "trusted", value: false });
  assert.equal(notifications, 4);
  assert.equal(configNotifications, 3);
  assert.ok((await read()).every((item) => !item.trusted && !item.running && !item.activeServers));
  assert.equal(probes, 0);
});

test("member authorization follows active local project definitions without probing or granting", async (t) => {
  const { settings, path, target, other, service } = await fixture(t);
  const root = await realpath(other);
  const member = {
    id: "second",
    path: other,
    label: "SDK",
    role: "",
    description: "",
    enabled: true,
  };
  const primary = { ...member, id: "first", path: target.workspacePath };
  const project = {
    id: "pair",
    name: "Pair",
    primaryFolderPath: target.workspacePath,
    sourceFolderPaths: [target.workspacePath, other],
    members: [primary, member],
  };
  settings.localProjects = [project];
  const read = async () => (await service.getLspWorkspaceStatuses({ workspacePaths: [other] }))[0];
  const grant = { workspacePath: other, root, kind: "trusted" as const, value: true };
  const first = await read();
  assert.ok(first?.configRevision);
  assert.deepEqual(
    { ...first, configRevision: undefined },
    {
      workspacePath: other,
      root,
      enabled: false,
      trusted: false,
      running: false,
      configRevision: undefined,
    },
  );
  await assert.rejects(access(path));
  await service.updateLspSettings({ ...target, kind: "enabled", value: true });
  await service.updateLspSettings(grant);
  const second = await read();
  assert.ok(second?.configRevision && second.configRevision !== first.configRevision);
  assert.deepEqual(
    { ...second, configRevision: undefined },
    {
      workspacePath: other,
      root,
      enabled: true,
      trusted: true,
      running: false,
      configRevision: undefined,
    },
  );
  assert.equal(
    (await service.getLspSettings({ workspacePath: target.workspacePath })).trusted,
    false,
  );
  member.enabled = false;
  assert.deepEqual(await read(), { workspacePath: other });
  await assert.rejects(service.updateLspSettings(grant));
  member.enabled = true;
  Object.assign(member, {
    source: { kind: "remote", deviceId: "remote", workspaceIdentity: "ssh://device/repo" },
  });
  assert.deepEqual(await read(), { workspacePath: other });
  await assert.rejects(service.updateLspSettings(grant));
  settings.localProjects = [{ ...project, members: undefined, archivedAt: 100 }];
  assert.deepEqual(await read(), { workspacePath: other });
});

test("LSP settings ignore project trust and preserve explicit servers and concurrent writes", async (t) => {
  const { service, path, target, alias, other, read } = await fixture(t);
  const { workspacePath, root } = target;
  const project = join(workspacePath, ".lcode", "config.json");
  const forged = JSON.stringify({ lsp: { enabled: true, trustedRoots: [root] } });
  await writeFile(project, forged);
  const initial = await service.getLspSettings({ workspacePath });
  assert.equal(initial.root, root);
  assert.equal(initial.enabled, false);
  assert.equal(initial.trusted, false);
  assert.equal(initial.servers, null, "a failed probe cannot imply availability");
  await assert.rejects(access(path));
  await service.updateLspSettings({ ...target, kind: "enabled", value: true });
  assert.deepEqual((await read()).lsp, { enabled: true, trustedRoots: [] });
  const servers = [
    { id: "custom", command: process.execPath, args: ["private"], extensions: { ".ts": "ts" } },
  ];
  await writeFile(
    path,
    JSON.stringify({ keep: 42, lsp: { enabled: true, trustedRoots: [other], servers } }),
  );
  const grant = { workspacePath: alias, root, kind: "trusted" as const, value: true };
  await Promise.all([
    service.updateLspSettings(grant),
    updateConfigDocument(path, (current) => ({ ...current, untouched: "yes" })),
  ]);
  await service.updateLspSettings(grant);
  assert.deepEqual(await read(), {
    keep: 42,
    untouched: "yes",
    lsp: { enabled: true, trustedRoots: [other, root], servers },
  });
  const snapshot = await service.getLspSettings({ workspacePath: alias });
  assert.equal(snapshot.trusted, true);
  assert.equal(snapshot.source, "explicit");
  assert.doesNotMatch(JSON.stringify(snapshot), /private/);
  await service.updateLspSettings({ ...target, kind: "enabled", value: false });
  assert.deepEqual((await read()).lsp.trustedRoots, [other, root]);
  await updateConfigDocument(path, (current) => ({
    ...current,
    lsp: { enabled: false, trustedRoots: [other, root, alias], servers: [] },
  }));
  await service.updateLspSettings({ ...target, kind: "trusted", value: false });
  assert.deepEqual((await read()).lsp, { enabled: false, trustedRoots: [other], servers: [] });
  assert.equal(await readFile(project, "utf8"), forged);
});

test("LSP settings reject stale, unknown, malformed and remote targets before writing", async (t) => {
  const { service, path, target, alias, other, settings } = await fixture(t);
  const grant = { ...target, kind: "trusted" as const, value: true };
  for (const extra of [
    { remoteSessionId: "remote" },
    { workspaceIdentity: "remote" },
    { workspacePath: "." },
    { workspacePath: other, root: await realpath(other) },
    { servers: [] },
    { trustedRoots: [other] },
  ])
    await assert.rejects(service.updateLspSettings({ ...grant, ...extra }));
  await unlink(alias);
  await symlink(other, alias, "junction");
  await assert.rejects(service.updateLspSettings({ ...grant, workspacePath: alias }));
  await assert.rejects(access(path));
  await mkdir(dirname(path), { recursive: true });
  for (const text of [
    "{",
    "[]",
    '{"lsp":null}',
    '{"lsp":{"enabled":true,"trustedRoots":["relative"]}}',
  ]) {
    await writeFile(path, text);
    await assert.rejects(service.updateLspSettings(grant));
    assert.equal(await readFile(path, "utf8"), text);
  }
  await writeFile(path, "{}");
  settings.recentProjects = [];
  await assert.rejects(service.updateLspSettings(grant));
  assert.equal(await readFile(path, "utf8"), "{}");
});

test("LSP fixed switches merge independently; legacy restore checks the rendered revision", async (t) => {
  const { service, path, target, other, read } = await fixture(t);
  const toggle = { ...target, kind: "server" as const, id: "jdtls" as const, value: false };
  await service.updateLspSettings(toggle);
  const stored = await read();
  assert.deepEqual(stored.lsp, { enabled: false, trustedRoots: [], disabledServers: ["jdtls"] });
  assert.equal(typeof stored.lspReloadToken, "string");
  await service.updateLspSettings(toggle);
  assert.deepEqual(await read(), stored);
  await service.updateLspSettings({ ...toggle, id: "typescript" });
  await service.updateLspSettings({ ...toggle, value: true });
  assert.deepEqual((await read()).lsp.disabledServers, ["typescript"]);
  await service.updateLspSettings({ ...target, kind: "reload" });
  assert.notEqual((await read()).lspReloadToken, stored.lspReloadToken);
  await updateConfigDocument(path, () => ({
    keep: true,
    lsp: { enabled: true, trustedRoots: [other], servers: [] },
  }));
  const get = () => service.getLspSettings({ workspacePath: target.workspacePath });
  const restore = { ...target, kind: "restore" as const, revision: (await get()).revision! };
  assert.equal(await service.updateLspSettings(toggle), "conflict");
  await updateConfigDocument(path, () => ({
    keep: true,
    lsp: {
      enabled: true,
      trustedRoots: [other],
      servers: [
        { id: "old", command: process.execPath, args: ["private"], extensions: { ".ts": "ts" } },
      ],
    },
  }));
  assert.equal(await service.updateLspSettings(restore), "conflict");
  const current = await get();
  assert.doesNotMatch(JSON.stringify(current), /private/);
  await service.updateLspSettings({ ...restore, revision: current.revision! });
  const next = await read();
  assert.equal(next.keep, true);
  assert.deepEqual(next.lsp, { enabled: true, trustedRoots: [other] });
  assert.equal(typeof next.lspReloadToken, "string");
});

test("LSP fixed actions reject arbitrary commands, URLs and stale or remote targets before IO", async (t) => {
  const { service, target, other, path } = await fixture(t);
  const install = { ...target, kind: "package", id: "jdtls", action: "install" };
  for (const request of [
    { ...target, kind: "servers", revision: "0".repeat(64), value: [] },
    { ...target, kind: "server", id: "external", value: true },
    { ...install, root: other },
    { ...install, workspacePath: other },
    { ...install, remoteSessionId: "remote" },
    { ...install, url: "https://example.invalid" },
    { ...install, id: "typescript" },
    { ...install, command: process.execPath },
    { ...install, directory: other },
    { ...install, action: "import", directory: "." },
    { ...target, kind: "reload", value: true },
  ])
    await assert.rejects(service.updateLspSettings(request as never));
  await assert.rejects(access(path));
});

test("package writes only publish a reload token on success and recheck the workspace", async (t) => {
  const { settings, target, read, path } = await fixture(t);
  let stage = 0;
  const service = createLspSettings(
    async () => settings,
    async () => null,
    async (_base, _request, publish) => {
      if (stage === 0) return "checksum";
      if (stage === 2) settings.recentProjects = [];
      return publish(async () => {});
    },
  );
  t.after(() => service.dispose());
  const install = {
    ...target,
    kind: "package" as const,
    id: "jdtls" as const,
    action: "install" as const,
  };
  assert.equal(await service.updateLspSettings(install), "checksum");
  await assert.rejects(access(path));
  stage = 1;
  await service.updateLspSettings(install);
  const saved = await read();
  assert.deepEqual(Object.keys(saved), ["lspReloadToken"]);
  stage = 2;
  await assert.rejects(service.updateLspSettings(install));
  assert.deepEqual(await read(), saved);
});

async function rustFixture(t: TestContext) {
  const data = await fixture(t);
  const { target, settings, path } = data;
  const lsp = { enabled: true, trustedRoots: [target.root] };
  await updateConfigDocument(path, () => ({ keep: true, lsp, lspReloadToken: "before" }));
  const add = async (root: string, folder = "") => {
    const dir = join(root, folder);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "Cargo.toml"), "[workspace]");
    await writeFile(join(dir, "Cargo.lock"), "locked");
    return join(dir, "Cargo.toml");
  };
  const file = await add(target.root, "rust app");
  const calls: [string, boolean][] = [];
  type Result = "ok" | "failed" | "aborted";
  let run = async (_file: string, offline: boolean, _signal?: AbortSignal): Promise<Result> =>
    offline ? "failed" : "ok";
  const getSettings = t.mock.fn(async () => settings);
  const service = createLspSettings(
    getSettings,
    async () => null,
    undefined,
    async () => async (file, offline, signal) => {
      calls.push([file, offline]);
      return run(file, offline, signal);
    },
  );
  t.after(() => service.dispose());
  const get = (workspacePath = target.workspacePath) => service.getLspSettings({ workspacePath });
  const activate = (workspacePath = target.workspacePath) =>
    service.notifyLspWorkspaceActivated({ workspacePath });
  const wait = (status: string, workspacePath = target.workspacePath) =>
    t.waitFor(async () => assert.equal((await get(workspacePath)).dependencyStatus, status), {
      timeout: 5000,
      interval: 10,
    });
  const enable = () =>
    service.updateLspSettings({
      ...target,
      kind: "autoFetchDependencies",
      value: true,
      confirmed: true,
    });
  const retry = () => service.updateLspSettings({ ...target, kind: "retryDependencies" });
  return {
    ...data,
    service,
    lsp,
    add,
    file,
    calls,
    get,
    getSettings,
    activate,
    wait,
    enable,
    retry,
    setRun: (next: typeof run) => {
      run = next;
    },
  };
}

function interceptLock(t: TestContext, file: string, beforeStat: () => Promise<void>) {
  const lock = join(dirname(file), "Cargo.lock");
  const original = fs.lstat;
  const stat = t.mock.method(fs, "lstat", async (...args: Parameters<typeof original>) => {
    if (args[0] === lock) await beforeStat();
    return original(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    stat.mock.restore();
    syncBuiltinESMExports();
  });
}

type ScanOutcome = "error" | "denied";

function pauseScan(
  getSettings: Awaited<ReturnType<typeof rustFixture>>["getSettings"],
  skipRootCheck: boolean,
  outcome: ScanOutcome,
) {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  // 首次调度先校验工作区，运行中的复查直接进入 allowed()。只拦截扫描本身的设置读取。
  getSettings.mock.mockImplementationOnce(
    async () => {
      entered.resolve();
      await release.promise;
      // 只让旧轮次看见不含当前根的本机项目列表，使 allowed() 正常返回 false。
      if (outcome === "denied") return { locale: "en-US", recentProjects: [], localProjects: [] };
      throw new Error("scan settings unavailable");
    },
    getSettings.mock.callCount() + (skipRootCheck ? 1 : 0),
  );
  return { entered: entered.promise, release: release.resolve };
}

for (const outcome of ["error", "denied"] as const) {
  test(`Rust stale scan ${outcome} preserves an admitted recheck only in the same generation`, (t) =>
    staleInitialScan(t, outcome));
  test(`Rust stale scan ${outcome} during a running recheck cannot strand a newer activation`, (t) =>
    staleRunningScan(t, outcome));
}

async function staleInitialScan(t: TestContext, outcome: ScanOutcome) {
  for (const phase of ["initial", "ready", "cancelled"]) {
    await t.test(phase, async (t) => {
      const { target, service, file, calls, getSettings, get, enable, activate, wait, setRun } =
        await rustFixture(t);
      const lock = join(dirname(file), "Cargo.lock");
      const checked: string[] = [];
      setRun(async () => {
        checked.push(await readFile(lock, "utf8"));
        return "ok";
      });
      if (phase === "ready") {
        await enable();
        await wait("ready");
      }
      const scan = pauseScan(getSettings, true, outcome);
      const old = phase === "ready" ? activate() : enable();
      let changes = 0;
      try {
        await scan.entered;
        await writeFile(lock, "latest-lock");
        await activate();
        assert.deepEqual(checked, phase === "ready" ? ["locked"] : []);
        if (phase === "cancelled") {
          await service.updateLspSettings({
            ...target,
            kind: "autoFetchDependencies",
            value: false,
          });
          await enable();
          await wait("ready");
          service.onDynamicLspWorkspaceStatusesChanged()(() => changes++);
        }
      } finally {
        scan.release();
        await old;
      }
      assert.equal(changes, 0, "late result cannot change the new generation");
      assert.ok((await get()).dependencyStatus, "an admitted recheck must retain the job");
      await wait("ready");
      assert.deepEqual(checked, phase === "ready" ? ["locked", "latest-lock"] : ["latest-lock"]);
      assert.ok(calls.every(([manifest, offline]) => manifest === file && offline));
      await activate();
      assert.equal((await get()).dependencyStatus, "ready", "latest fingerprint is cached");
    });
  }
}

async function staleRunningScan(t: TestContext, outcome: ScanOutcome) {
  const { file, calls, getSettings, get, enable, activate, setRun } = await rustFixture(t);
  const lock = join(dirname(file), "Cargo.lock");
  const checked: string[] = [];
  const first = Promise.withResolvers<"ok">();
  setRun(async () => {
    checked.push(await readFile(lock, "utf8"));
    return first.promise;
  });
  await enable();
  try {
    await t.waitFor(() => assert.deepEqual(checked, ["locked"]));
    await activate();
    const scan = pauseScan(getSettings, false, outcome);
    first.resolve("ok");
    try {
      await scan.entered;
      await writeFile(lock, "latest-lock");
      await activate();
      assert.deepEqual(checked, ["locked"]);
    } finally {
      scan.release();
    }
  } finally {
    first.resolve("ok");
  }
  await t.waitFor(async () => assert.notEqual((await get()).dependencyStatus, "checking"));
  assert.deepEqual(checked, ["locked", "latest-lock"]);
  assert.deepEqual(calls, [
    [file, true],
    [file, true],
  ]);
  assert.equal((await get()).dependencyStatus, "ready");
}

test("Rust denied scan stops without a new request and revalidates an admitted one", async (t) => {
  for (const overlap of [false, true]) {
    await t.test(overlap ? "latest also denied" : "no newer request", async (t) => {
      const { calls, getSettings, get, enable, activate } = await rustFixture(t);
      const scan = pauseScan(getSettings, true, "denied");
      const initial = enable();
      let beforeRelease: number;
      try {
        await scan.entered;
        if (overlap) {
          await activate();
          getSettings.mock.mockImplementationOnce(async () => ({
            locale: "en-US",
            recentProjects: [],
            localProjects: [],
          }));
        }
        beforeRelease = getSettings.mock.callCount();
      } finally {
        scan.release();
        await initial;
      }
      assert.equal(getSettings.mock.callCount() - beforeRelease, overlap ? 1 : 0);
      assert.equal((await get()).dependencyStatus, undefined);
      assert.deepEqual(calls, []);
    });
  }
});

test("Rust opt-out invalidates a scan before it can register a job or block re-enable", async (t) => {
  const { target, service, file, calls, enable, wait, setRun } = await rustFixture(t);
  const scanning = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  interceptLock(t, file, async () => {
    scanning.resolve();
    await resume.promise;
  });
  setRun(async () => "ok");
  const first = enable();
  await scanning.promise;
  let changes = 0;
  try {
    await service.updateLspSettings({ ...target, kind: "autoFetchDependencies", value: false });
    service.onDynamicLspWorkspaceStatusesChanged()(() => changes++);
  } finally {
    resume.resolve();
    await first;
  }
  assert.equal(changes, 0, "cancelled scan must not publish a new job");
  await enable();
  await wait("ready");
  assert.deepEqual(calls, [[file, true]]);
});

test("Rust lock I/O failure keeps healthy siblings running but fails the root until retry", async (t) => {
  const { target, file, add, calls, enable, get, activate, retry, setRun, wait } =
    await rustFixture(t);
  const broken = await add(target.root, "app");
  let unreadable = true;
  interceptLock(t, broken, async () => {
    if (unreadable) throw Object.assign(new Error("lock read failed"), { code: "EIO" });
  });
  setRun(async () => "ok");
  await enable();
  await t.waitFor(async () => assert.notEqual((await get()).dependencyStatus, "checking"));
  assert.equal((await get()).dependencyStatus, "failed");
  assert.deepEqual(calls, [[file, true]]);

  unreadable = false;
  assert.equal(await retry(), undefined);
  await wait("ready");
  assert.deepEqual(calls.slice(1), [
    [broken, true],
    [file, true],
  ]);
  await unlink(join(dirname(broken), "Cargo.lock"));
  await activate();
  await wait("ready");
  assert.deepEqual(calls.slice(3), [[file, true]], "missing lock is not an I/O failure");
});

test("Rust activation invalidates ready on the first settings read failure and permits retry", async (t) => {
  const { target, path, service, getSettings, calls, enable, get, activate, retry, setRun, wait } =
    await rustFixture(t);
  setRun(async () => "ok");
  await enable();
  await wait("ready");
  for (const source of ["settings", "config"]) {
    const saved = await readFile(path, "utf8");
    let changes = 0;
    const sub = service.onDynamicLspWorkspaceStatusesChanged()(() => changes++);
    try {
      if (source === "settings") {
        getSettings.mock.mockImplementationOnce(async () => {
          throw new Error("settings unavailable");
        });
      } else await writeFile(path, "{");
      await assert.rejects(activate());
    } finally {
      sub.dispose();
      if (source === "config") await writeFile(path, saved);
    }
    assert.equal((await get()).dependencyStatus, "failed", source);
    assert.ok(changes > 0);
    const [live] = await service.getLspWorkspaceStatuses({
      workspacePaths: [target.workspacePath],
    });
    assert.equal(live?.dependencyStatus, "failed");
    assert.equal(await retry(), undefined);
    await wait("ready");
  }
  assert.equal(calls.length, 3);
});

async function twoRustRoots(t: TestContext) {
  const data = await rustFixture(t);
  const { other, settings, add, path, target, lsp } = data;
  const rootB = await realpath(other);
  settings.recentProjects.push(other);
  const second = await add(rootB);
  await updateConfigDocument(path, (doc) => ({
    ...doc,
    lsp: { ...lsp, trustedRoots: [target.root, rootB] },
  }));
  data.setRun(async () => "ok");
  return { ...data, rootB, second };
}

async function failActivationConfig(path: string, activate: () => Promise<void>) {
  const saved = await readFile(path, "utf8");
  try {
    await writeFile(path, "{");
    await assert.rejects(activate(), /无法解析配置文件/);
  } finally {
    await writeFile(path, saved);
  }
}

test("Rust activation config failure fences an old lock check until manual retry", async (t) => {
  const { path, file, second, other, calls, get, enable, activate, wait, retry, setRun } =
    await twoRustRoots(t);
  const checking = Promise.withResolvers<void>();
  const release = Promise.withResolvers<"ok">();
  setRun(async () => {
    checking.resolve();
    return release.promise;
  });
  await enable();
  await checking.promise;
  try {
    await writeFile(join(dirname(file), "Cargo.lock"), "locked-v2");
    await failActivationConfig(path, activate);
  } finally {
    release.resolve("ok");
  }

  // 同一 Host 的 Cargo 队列串行，第二根完成即证明旧检查及其结果提交已经收敛。
  await activate(other);
  await wait("ready", other);
  assert.equal((await get()).dependencyStatus, "failed");
  assert.deepEqual(calls, [
    [file, true],
    [second, true],
  ]);
  assert.equal(await retry(), undefined);
  await wait("ready");
  assert.deepEqual(calls.slice(2), [[file, true]]);
});

test("Rust late activation failure preserves a newer recheck merged into the same job", async (t) => {
  const { file, calls, getSettings, enable, activate, wait, setRun, get } = await rustFixture(t);
  const checking = Promise.withResolvers<void>();
  const release = Promise.withResolvers<"ok">();
  setRun(async () => {
    checking.resolve();
    return release.promise;
  });
  await enable();
  await checking.promise;
  const reading = Promise.withResolvers<void>();
  const fail = Promise.withResolvers<void>();
  getSettings.mock.mockImplementationOnce(async () => {
    reading.resolve();
    await fail.promise;
    throw new Error("settings unavailable");
  });
  const stale = assert.rejects(activate(), /settings unavailable/);
  try {
    await reading.promise;
    await writeFile(join(dirname(file), "Cargo.lock"), "locked-v2");
    await activate();
    fail.resolve();
    await stale;
    assert.equal((await get()).dependencyStatus, "checking");
  } finally {
    fail.resolve();
    release.resolve("ok");
  }
  await wait("ready");
  assert.deepEqual(calls, [
    [file, true],
    [file, true],
  ]);
});

test("Rust manual retry cannot cross opt-out and retry a newly failed generation", async (t) => {
  const { target, settings, service, calls, getSettings, enable, wait, retry, setRun } =
    await rustFixture(t);
  setRun(async () => "aborted");
  await enable();
  await wait("failed");
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  getSettings.mock.mockImplementationOnce(async () => {
    entered.resolve();
    await resume.promise;
    return settings;
  });
  const stale = retry();
  await entered.promise;
  try {
    await service.updateLspSettings({ ...target, kind: "autoFetchDependencies", value: false });
    await enable();
    await wait("failed");
  } finally {
    resume.resolve();
  }
  assert.equal(await stale, "conflict");
  assert.equal(calls.length, 2);
  setRun(async () => "ok");
  assert.equal(await retry(), undefined);
  await wait("ready");
  assert.equal(calls.length, 3);
});

test("Rust first config failure after junction redirect invalidates only its current root", async (t) => {
  const { alias, other, rootB, path, service, enable, wait, activate, get, calls, second } =
    await twoRustRoots(t);
  await enable();
  await wait("ready");
  await activate(alias);
  await activate(other);
  await wait("ready", other);

  await unlink(alias);
  await symlink(rootB, alias, "junction");
  await failActivationConfig(path, () => activate(alias));
  assert.equal((await get()).dependencyStatus, "ready");
  assert.equal((await get(other)).dependencyStatus, "failed");
  assert.equal((await get(alias)).dependencyStatus, "failed");
  assert.equal(
    await service.updateLspSettings({
      workspacePath: alias,
      root: rootB,
      kind: "retryDependencies",
    }),
    undefined,
  );
  await wait("ready", other);
  assert.deepEqual(calls.slice(2), [[second, true]]);
});

test("global opt-in does not trust projects; only the active authorized local root is considered", async (t) => {
  const {
    service,
    get,
    enable,
    activate,
    target,
    path,
    other,
    settings,
    calls,
    lsp,
    read,
    add,
    wait,
    file,
  } = await rustFixture(t);
  assert.equal((await get()).autoFetchDependencies, false);
  await activate();
  for (const change of [
    { kind: "autoFetchDependencies", value: true },
    { kind: "fetchCargo", manifest: "Cargo.toml", confirmed: true },
  ])
    await assert.rejects(service.updateLspSettings({ ...target, ...change } as never));
  await assert.rejects(
    service.notifyLspWorkspaceActivated({ ...target, workspaceIdentity: "remote" } as never),
  );
  assert.deepEqual(calls, []);
  const second = await add(await realpath(other));
  const otherRoot = await realpath(other);
  settings.recentProjects.push(other);
  await updateConfigDocument(path, (doc) => ({
    ...doc,
    lsp: { ...lsp, trustedRoots: [target.root, otherRoot] },
  }));
  await enable();
  await wait("ready");
  assert.deepEqual(calls, [
    [file, true],
    [file, false],
  ]);
  const saved = await read();
  assert.equal(saved.lspAutoFetchDependencies, true);
  assert.equal(saved.keep, true);
  assert.deepEqual(saved.lsp.trustedRoots, [target.root, otherRoot]);
  assert.notEqual(saved.lspReloadToken, "before");
  assert.equal((await get(other)).autoFetchDependencies, true);
  await activate(other);
  await wait("ready", other);
  assert.deepEqual(calls.slice(2), [
    [second, true],
    [second, false],
  ]);
});

test("disabled, untrusted and explicit roots, reads and reloads never fetch", async (t) => {
  const { service, target, get, activate, calls, lsp, other, path, wait } = await rustFixture(t);
  for (const patch of [
    { enabled: false },
    { trustedRoots: [other] },
    { servers: [] },
    { disabledServers: ["rust-analyzer"] },
  ]) {
    await updateConfigDocument(path, () => ({
      lspAutoFetchDependencies: true,
      lsp: { ...lsp, ...patch },
    }));
    await activate();
    assert.equal((await get()).dependencyStatus, undefined);
    await service.updateLspSettings({ ...target, kind: "reload" });
  }
  assert.deepEqual(calls, []);
  await service.updateLspSettings({ ...target, kind: "server", id: "rust-analyzer", value: true });
  await wait("ready");
  assert.equal(calls.length, 2);
});

test("cache hits stay offline and simultaneous activations merge across aliases", async (t) => {
  const { get, read, calls, alias, file, enable, activate, wait, setRun, retry } =
    await rustFixture(t);
  const release = Promise.withResolvers<"ok">();
  setRun(async () => release.promise);
  await enable();
  await t.waitFor(() => assert.equal(calls.length, 1));
  await Promise.all([activate(), activate(alias)]);
  assert.equal((await get()).dependencyStatus, "checking");
  release.resolve("ok");
  await wait("ready");
  await activate();
  await enable();
  assert.equal(await retry(), "conflict");
  assert.deepEqual(calls, [[file, true]]);
  assert.equal((await read()).lspReloadToken, "before");
});

test("one failed crate does not block siblings, failure does not loop, retry is offline-first", async (t) => {
  const { target, file, add, wait, calls, enable, setRun, activate, retry, read } =
    await rustFixture(t);
  const sibling = await add(target.root, "server");
  setRun(async (path, offline) => (offline || path === file ? "failed" : "ok"));
  await enable();
  await wait("failed");
  assert.notEqual((await read()).lspReloadToken, "before");
  assert.deepEqual(
    calls
      .filter(([, offline]) => !offline)
      .map(([p]) => p)
      .sort(),
    [file, sibling].sort(),
  );
  await activate();
  assert.equal(calls.length, 4);
  setRun(async () => "ok");
  await retry();
  await wait("ready");
  assert.equal(calls.length, 6);
  await writeFile(join(dirname(file), "Cargo.lock"), "changed lock");
  await activate();
  await t.waitFor(() => assert.ok(calls.length > 6));
  await wait("ready");
});

test(
  "revocation, shutdown and global opt-out cancel running work without publishing or going online",
  { timeout: 10000 },
  async (t) => {
    for (const action of ["trusted", "autoFetchDependencies", "dispose"] as const)
      await t.test(action, async (t) => {
        const { target, read, service, calls, enable, setRun } = await rustFixture(t);
        const stopped = Promise.withResolvers<void>();
        setRun(
          async (_file, _offline, signal) =>
            new Promise((resolve) =>
              signal!.addEventListener(
                "abort",
                () => {
                  stopped.resolve();
                  resolve("failed");
                },
                { once: true },
              ),
            ),
        );
        await enable();
        await t.waitFor(() => assert.equal(calls.length, 1));
        if (action === "dispose") await service.dispose();
        else await service.updateLspSettings({ ...target, kind: action, value: false });
        await stopped.promise;
        // abort 只表示收到取消信号，须等任务释放文件锁后再读取和清理隔离配置。
        if (action !== "dispose") await service.dispose();
        assert.equal(calls.length, 1);
        const config = await read();
        assert.equal(config.lspReloadToken, "before");
        if (action === "autoFetchDependencies")
          assert.deepEqual(config.lsp.trustedRoots, [target.root]);
      });
  },
);

test("a replaced manifest, invalidated grant or aborted probe cannot start a download", async (t) => {
  for (const reason of ["replaced", "policy", "aborted"])
    await t.test(reason, async (t) => {
      const { file, other, path, read, get, service, calls, enable, setRun, wait } =
        await rustFixture(t);
      const probe = Promise.withResolvers<"failed">();
      setRun(async () => {
        if (reason === "aborted") return "aborted";
        if (reason === "policy") return probe.promise;
        await unlink(file);
        const outside = join(other, "Cargo.toml");
        await writeFile(outside, "[workspace]");
        await link(outside, file);
        return "failed";
      });
      await enable();
      if (reason === "policy") {
        await t.waitFor(() => assert.equal(calls.length, 1));
        await updateConfigDocument(path, (doc) => ({ ...doc, lspAutoFetchDependencies: false }));
        probe.resolve("failed");
        assert.equal((await get()).autoFetchDependencies, false);
      } else await wait("failed");
      await service.dispose();
      assert.equal((await read()).lspReloadToken, "before");
      assert.equal(calls.length, 1);
    });
});

test("LSP discovery only accepts a bounded result for the same profile and canonical target", async (t) => {
  const { settings, target, other, alias, service } = await fixture(t);
  await service.updateLspSettings({ ...target, kind: "enabled", value: true });
  await service.updateLspSettings({ ...target, kind: "trusted", value: true });
  const status = {
    root: target.root,
    enabled: true,
    trusted: true,
    source: "automatic",
    servers: [
      { id: "typescript", status: "available" },
      { id: "gopls", status: "missing", detail: "go" },
    ],
  };
  let result: unknown = status;
  const live = createLspSettings(
    async () => settings,
    async (root, dataBaseDir) => {
      assert.equal(root, target.root);
      assert.equal(dataBaseDir, process.env.LCODE_DATA_BASE_DIR);
      return result;
    },
  );
  t.after(() => live.dispose());
  const read = () => live.getLspSettings({ workspacePath: alias });
  assert.deepEqual(await read(), { ...status, autoFetchDependencies: false });
  for (const override of [
    { root: other },
    { enabled: false },
    { trusted: false },
    { source: "explicit" },
    { command: "private" },
    { servers: [{ id: "x", status: "running" }] },
  ]) {
    result = { ...status, ...override };
    assert.equal((await read()).servers, null);
  }
});

test("getLspSettings invalidates in-flight single-flight probe on concurrent updateLspSettings", async (t) => {
  const { settings, target, service } = await fixture(t);
  await service.updateLspSettings({ ...target, kind: "enabled", value: true });
  await service.updateLspSettings({ ...target, kind: "trusted", value: true });

  let probes = 0;
  const firstStarted = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const live = createLspSettings(
    async () => settings,
    async (root) => {
      const n = ++probes;
      if (n === 1) {
        firstStarted.resolve();
        await releaseFirst.promise;
        return {
          root,
          enabled: true,
          trusted: true,
          source: "automatic",
          servers: [{ id: "typescript", status: "available", switchedOff: false }],
        };
      }
      return {
        root,
        enabled: true,
        trusted: true,
        source: "automatic",
        servers: [{ id: "typescript", status: "disabled", switchedOff: true }],
      };
    },
  );
  t.after(() => live.dispose());

  const oldRead = live.getLspSettings({ workspacePath: target.workspacePath });
  await firstStarted.promise;
  const updateResult = await live.updateLspSettings({
    ...target,
    kind: "server",
    id: "typescript",
    value: false,
  });
  assert.equal(updateResult, undefined);
  // Post-write read must NOT join the pre-write in-flight probe
  const postWriteRead = live.getLspSettings({ workspacePath: target.workspacePath });
  releaseFirst.resolve();
  const [before, after] = await Promise.all([oldRead, postWriteRead]);
  assert.equal(probes, 2);
  assert.equal(before.servers, null, "pre-write probe must not leak stale status");
  assert.deepEqual(after.servers?.[0], {
    id: "typescript",
    status: "disabled",
    switchedOff: true,
  });
});

test("Rust dependency check rechecks Cargo.lock edits made while checking without false ready, and removing manifests clears status with notification", async (t) => {
  const { target, file, service, calls, get, activate, enable, wait, setRun } =
    await rustFixture(t);
  const lockFile = join(dirname(file), "Cargo.lock");
  const observedStatuses: Array<string | undefined> = [];
  let notifications = 0;
  service.onDynamicLspWorkspaceStatusesChanged()(async () => {
    notifications++;
    const [snapshot] = await service.getLspWorkspaceStatuses({
      workspacePaths: [target.workspacePath],
    });
    observedStatuses.push(snapshot?.dependencyStatus);
  });

  const firstProbe = Promise.withResolvers<"ok">();
  const secondProbe = Promise.withResolvers<"ok">();
  let runIndex = 0;
  setRun(async () => {
    runIndex++;
    return runIndex === 1 ? firstProbe.promise : secondProbe.promise;
  });

  // 1. Start checking Cargo.lock v3
  await enable();
  await t.waitFor(() => assert.equal(calls.length, 1));
  assert.equal((await get()).dependencyStatus, "checking");

  // 2. While v3 is checking, mutate Cargo.lock -> v4 and re-activate workspace
  await writeFile(lockFile, "locked-v4");
  await activate();

  // 3. Finish v3 check => MUST seamlessly start v4 check without ever transitioning to premature "ready"
  firstProbe.resolve("ok");
  await t.waitFor(() => assert.equal(calls.length, 2));
  assert.equal((await get()).dependencyStatus, "checking");
  assert.equal(
    observedStatuses.includes("ready"),
    false,
    `stale v3 completion must not report ready while v4 is pending: ${JSON.stringify(observedStatuses)}`,
  );

  // 4. Finish v4 check => now becomes ready
  secondProbe.resolve("ok");
  await wait("ready");
  assert.equal(calls.length, 2);

  // 5. Remove Cargo.lock and re-activate => must delete job, emit dynamic status notification, and clear dependencyStatus
  const beforeRemoveNotifications = notifications;
  await unlink(lockFile);
  await activate();
  assert.ok(
    notifications > beforeRemoveNotifications,
    "removing Cargo.lock must broadcast dynamic status change",
  );
  assert.equal((await get()).dependencyStatus, undefined);
  const [liveAfterRemove] = await service.getLspWorkspaceStatuses({
    workspacePaths: [target.workspacePath],
  });
  assert.equal(liveAfterRemove?.dependencyStatus, undefined);
});

test("Rust dependency recheck failure during schedule never reports false ready and allows retryDependencies", async (t) => {
  const { target, settings, path } = await fixture(t);
  const lsp = { enabled: true, trustedRoots: [target.root] };
  await updateConfigDocument(path, () => ({ keep: true, lsp, lspReloadToken: "before" }));
  const rustDir = join(target.root, "rust-recheck");
  await mkdir(rustDir, { recursive: true });
  const cargoToml = join(rustDir, "Cargo.toml");
  const cargoLock = join(rustDir, "Cargo.lock");
  await writeFile(cargoToml, "[workspace]");
  await writeFile(cargoLock, "lock-v1");

  let failNextSettingsRead = false;
  let calls = 0;
  const firstRun = Promise.withResolvers<"ok">();
  const service = createLspSettings(
    async () => {
      if (failNextSettingsRead) {
        failNextSettingsRead = false;
        throw new Error("transient settings read failure");
      }
      return settings;
    },
    async () => null,
    undefined,
    async () => async () => {
      calls++;
      return calls === 1 ? firstRun.promise : "ok";
    },
  );
  t.after(() => service.dispose());

  // 1. Enable autoFetchDependencies and pause first Cargo check
  await service.updateLspSettings({
    ...target,
    kind: "autoFetchDependencies",
    value: true,
    confirmed: true,
  });
  await t.waitFor(() => assert.equal(calls, 1));

  // 2. Mutate Cargo.lock and queue a pending recheck while v1 is checking
  await writeFile(cargoLock, "lock-v2");
  await service.notifyLspWorkspaceActivated({ workspacePath: target.workspacePath });

  // 3. Inject one-shot settings read failure during the recheck phase when v1 finishes
  const statusSettled = Promise.withResolvers<void>();
  const sub = service.onDynamicLspWorkspaceStatusesChanged()(() => statusSettled.resolve());
  failNextSettingsRead = true;
  firstRun.resolve("ok");
  await statusSettled.promise;
  sub.dispose();
  const failedSnap = await service.getLspSettings({ workspacePath: target.workspacePath });
  assert.equal(failedSnap.dependencyStatus, "failed");

  // 4. Manual retryDependencies MUST NOT return "conflict" and must verify v2 to "ready"
  const retryOutcome = await service.updateLspSettings({
    ...target,
    kind: "retryDependencies",
  });
  assert.equal(retryOutcome, undefined);
  await t.waitFor(async () => {
    const snap = await service.getLspSettings({ workspacePath: target.workspacePath });
    assert.equal(snap.dependencyStatus, "ready");
  });
  assert.equal(calls, 2);
});

test("Rust activation cancel race: stale pre-cancel activate cannot delete or sabotage re-enabled job", async (t) => {
  const { target, settings, path } = await fixture(t);
  await updateConfigDocument(path, () => ({
    lspAutoFetchDependencies: true,
    lsp: { enabled: true, trustedRoots: [target.root] },
  }));
  await writeFile(join(target.root, "Cargo.toml"), "[workspace]");
  await writeFile(join(target.root, "Cargo.lock"), "v1");

  const holdFirstActivate = Promise.withResolvers<void>();
  const firstActivateEntered = Promise.withResolvers<void>();
  let holdOnce = true;
  let calls = 0;
  const service = createLspSettings(
    async () => {
      if (holdOnce) {
        holdOnce = false;
        firstActivateEntered.resolve();
        await holdFirstActivate.promise;
      }
      return settings;
    },
    async () => null,
    undefined,
    async () => async () => {
      calls++;
      return "ok";
    },
  );
  t.after(() => service.dispose());

  // 1. 激活停在 localRoot(getSettings) 阶段
  const staleActivate = service.notifyLspWorkspaceActivated({
    workspacePath: target.workspacePath,
  });
  await firstActivateEntered.promise;

  // 2. 用户先关闭 autoFetchDependencies（触发 cancel），再立即重新开启
  await service.updateLspSettings({ ...target, kind: "autoFetchDependencies", value: false });
  await service.updateLspSettings({
    ...target,
    kind: "autoFetchDependencies",
    value: true,
    confirmed: true,
  });

  // 3. 放行取消前挂起的旧激活：单调取消代次必须直接拦截旧激活，不得删掉或污染新开启的任务
  holdFirstActivate.resolve();
  await staleActivate;
  await t.waitFor(async () => {
    const snap = await service.getLspSettings({ workspacePath: target.workspacePath });
    assert.equal(snap.dependencyStatus, "ready");
  });
  assert.equal(calls, 1);
});

test("Rust overlapping scan coalesces into pendingRecheck and observes newly created Cargo.lock", async (t) => {
  const { target, settings, path } = await fixture(t);
  await updateConfigDocument(path, () => ({
    lspAutoFetchDependencies: true,
    lsp: { enabled: true, trustedRoots: [target.root] },
  }));
  await writeFile(join(target.root, "Cargo.toml"), "[workspace]");
  // 初始尚无 Cargo.lock；模拟首轮扫描进入 scanning 期后才落盘 Cargo.lock 且触发第二次激活。

  const scanAllowedEntered = Promise.withResolvers<void>();
  const releaseFirstScan = Promise.withResolvers<void>();
  let getSettingsCount = 0;
  let calls = 0;
  const service = createLspSettings(
    async () => {
      getSettingsCount++;
      // 第 1 次是 notifyLspWorkspaceActivated -> localRoot，第 2 次是 schedule -> allowed()（此时已处于 scanning 期）
      if (getSettingsCount === 2) {
        scanAllowedEntered.resolve();
        await releaseFirstScan.promise;
      }
      return settings;
    },
    async () => null,
    undefined,
    async () => async () => {
      calls++;
      return "ok";
    },
  );
  t.after(() => service.dispose());

  const firstActivate = service.notifyLspWorkspaceActivated({
    workspacePath: target.workspacePath,
  });
  await scanAllowedEntered.promise;

  // 在首轮 scanning 期间生成 Cargo.lock 并触发重叠激活（合并进 pendingRecheck）
  await writeFile(join(target.root, "Cargo.lock"), "fresh-lock");
  const secondActivate = service.notifyLspWorkspaceActivated({
    workspacePath: target.workspacePath,
  });
  releaseFirstScan.resolve();
  await Promise.all([firstActivate, secondActivate]);

  await t.waitFor(async () => {
    const snap = await service.getLspSettings({ workspacePath: target.workspacePath });
    assert.equal(snap.dependencyStatus, "ready");
  });
  assert.equal(calls, 1);
});

test("Rust directory junction redirect isolates canonical root state and never corrupts old target", async (t) => {
  const { target, other, settings, path } = await fixture(t);
  const rootA = target.root;
  const rootB = await realpath(other);
  const alias = join(dirname(rootA), "rust-junction");
  await symlink(rootA, alias, "junction");
  await writeFile(join(rootA, "Cargo.toml"), "[workspace]");
  await writeFile(join(rootA, "Cargo.lock"), "lock-a");
  await writeFile(join(rootB, "Cargo.toml"), "[workspace]");
  await writeFile(join(rootB, "Cargo.lock"), "lock-b");

  settings.recentProjects.push(alias, rootB);
  await updateConfigDocument(path, () => ({
    lspAutoFetchDependencies: true,
    lsp: { enabled: true, trustedRoots: [rootA, rootB] },
  }));

  let failNextSettings = false;
  const service = createLspSettings(
    async () => {
      if (failNextSettings) {
        failNextSettings = false;
        throw new Error("settings unavailable");
      }
      return settings;
    },
    async () => null,
    undefined,
    async () => async () => "ok",
  );
  t.after(() => service.dispose());

  // 1. alias -> rootA 就绪
  await service.notifyLspWorkspaceActivated({ workspacePath: alias });
  await t.waitFor(async () => {
    assert.equal(
      (await service.getLspSettings({ workspacePath: rootA })).dependencyStatus,
      "ready",
    );
  });

  // 2. 联接改向 alias -> rootB 并就绪
  await rm(alias, { recursive: true, force: true });
  await symlink(rootB, alias, "junction");
  await service.notifyLspWorkspaceActivated({ workspacePath: alias });
  await t.waitFor(async () => {
    assert.equal(
      (await service.getLspSettings({ workspacePath: rootB })).dependencyStatus,
      "ready",
    );
  });

  // 3. 对 alias 注入设置读故障：只应将当前绑定目标 rootB 标为 failed，绝不能连坐旧目标 rootA
  failNextSettings = true;
  await assert.rejects(service.notifyLspWorkspaceActivated({ workspacePath: alias }));
  assert.equal((await service.getLspSettings({ workspacePath: rootA })).dependencyStatus, "ready");
  assert.equal((await service.getLspSettings({ workspacePath: rootB })).dependencyStatus, "failed");

  // 4. 恢复 rootB 就绪后，把 alias 指向已删除目标：损坏联接不得把健康的 rootB 标为 failed
  await service.updateLspSettings({
    workspacePath: rootB,
    root: rootB,
    kind: "retryDependencies",
  });
  await t.waitFor(async () => {
    assert.equal(
      (await service.getLspSettings({ workspacePath: rootB })).dependencyStatus,
      "ready",
    );
  });
  await rm(alias, { recursive: true, force: true });
  await assert.rejects(service.notifyLspWorkspaceActivated({ workspacePath: alias }));
  assert.equal((await service.getLspSettings({ workspacePath: rootB })).dependencyStatus, "ready");
});
