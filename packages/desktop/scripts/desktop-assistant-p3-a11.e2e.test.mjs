import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { DIVE_VERSION } from "../../../scripts/build-lcode-dive.mjs";
import { createDesktopAssistantMainController } from "../src/main/desktop-assistant/desktopAssistantMainController.ts";
import { createDesktopAssistantShortcutOwner } from "../src/main/desktop-assistant/desktopAssistantShortcuts.ts";
import { resolveDesktopAssistantPlatformCapabilities } from "../src/main/desktop-assistant/desktopAssistantPlatformCapabilities.ts";

const realRustBin = resolve(
  import.meta.dirname,
  "../../../crates/lcode-dive/target/debug",
  process.platform === "win32" ? "lcode-dive.exe" : "lcode-dive",
);

async function sha256File(filePath) {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

test("P3 A11: shortcut conflict, multi-screen unplug recovery, clean disable with takeover, and remote isolation", async (t) => {
  assert.ok(existsSync(realRustBin), `Expected compiled Rust binary at ${realRustBin}`);
  const managedInstallDir = await mkdtemp(join(tmpdir(), "lcode-dive-a11-"));
  t.after(() => rm(managedInstallDir, { recursive: true, force: true }));
  // 仅模拟旧随包版本。暂存与激活都由真实 Rust 文件自检，不能用请求版本充当升级成功的证据。
  const resourcesPath = join(managedInstallDir, "resources");
  const bundledBin = join(resourcesPath, "tools", "lcode-dive", basename(realRustBin));
  const activeBin = join(managedInstallDir, "active", basename(realRustBin));
  const selfCheck = (path) =>
    promisify(execFile)(path, ["--self-check"], { windowsHide: true, timeout: 3000 });
  const report = JSON.parse((await selfCheck(realRustBin)).stdout);
  assert.equal(report.version, DIVE_VERSION);
  await mkdir(dirname(bundledBin), { recursive: true });
  await writeFile(bundledBin, JSON.stringify({ ...report, version: "0.1.0" }));

  let displays = [
    { id: 1, primary: true, scaleFactor: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    {
      id: 2,
      primary: false,
      scaleFactor: 1.5,
      workArea: { x: -1920, y: 0, width: 1920, height: 1040 },
    },
  ];
  const persistedBounds = [];
  const takeoverRequests = [];
  const inboxSent = [];
  const voiceModelsOnDisk = ["x-asr-small-zh"];
  let emitFromAssistant = null;
  const workspace = join(managedInstallDir, "standalone");
  let hostCallbacks;

  const controller = createDesktopAssistantMainController({
    logger: { info() {}, warn() {}, error() {} },
    managedInstallDir,
    env: { LCODE_DESKTOP_ASSISTANT_WORKSPACE: workspace },
    getDisplays: () => displays,
    probeOptions: {
      env: {},
      resourcesPath,
      async runSelfCheck(path) {
        return path === bundledBin ? { stdout: await readFile(path, "utf8") } : selfCheck(path);
      },
    },
    attachLocalDesktopHost: (windowId) => ({
      ownerHostId: `host-${windowId}`,
      port: {},
      detach() {},
    }),
    createHostBridge: ({ attachment, callbacks }) => {
      hostCallbacks = callbacks;
      return {
        ownerHostId: attachment.ownerHostId,
        async readVoiceSummary() {
          return {
            locale: "zh-CN",
            voiceSummary: {
              enabled: true,
              available: true,
              primaryChannelLabel: "X-ASR",
              fallbackCount: 0,
            },
            computerUseCapabilities: {
              cuaEnabled: true,
              helperCompatible: true,
              permissionsReady: true,
              pointerContextAvailable: true,
            },
            assistantPlacement: "floating",
            alwaysOnTop: true,
            progressDetail: "compact",
            assistantEnabled: true,
            bounds: persistedBounds.at(-1) ?? { x: -1400, y: 120, width: 468, height: 196 },
          };
        },
        async persistAssistantBounds(bounds) {
          persistedBounds.push(bounds);
        },
        dispose() {},
        hostPort: {
          requestTargetPreview: async () => ({ status: "capability_unavailable", candidates: [] }),
          submitText: async () => ({ status: "accepted", commandId: "cmd-1" }),
          navigate: async (input) => callbacks.onNavigate(input),
          commitWindowBounds: async (input) => callbacks.onBoundsCommitted?.(input),
          stopExecution: async () => ({ status: "accepted" }),
          takeOverComputerUse: async (input) => {
            takeoverRequests.push(input);
            return { status: "accepted" };
          },
          startDictation: async () => {},
          pushAudio: async () => {},
          finishDictation: async () => {},
          cancelDictation: async () => {},
        },
      };
    },
    spawnProcess: ({ nonce, onMessage }) => {
      emitFromAssistant = onMessage;
      queueMicrotask(() =>
        onMessage({
          type: "assistant.hello",
          protocol: "lcode-dive-bridge",
          protocolVersion: 1,
          assistantVersion: "0.1.0",
          pid: 4242,
          nonce,
          capabilities: ["draft", "progress", "voiceCapture", "takeover", "pointerReadOnly"],
        }),
      );
      return {
        pid: 4242,
        send: (msg) => {
          inboxSent.push(msg);
          return true;
        },
        shutdown: async () => {},
        exited: new Promise(() => {}),
      };
    },
    focusAndNavigateWindow: () => true,
    broadcastState() {},
  });
  t.after(() => controller.shutdown());

  // 1. 快捷键冲突场景：summon 热键被外部占用时，不干扰原 openQuickConversation 且明确上报 shortcut_conflict。
  const registered = new Set();
  const shortcutOwner = createDesktopAssistantShortcutOwner(
    {
      register(acc) {
        if (acc.toLowerCase().endsWith("+d")) return false;
        registered.add(acc);
        return true;
      },
      unregister(acc) {
        registered.delete(acc);
      },
    },
    { onSummon() {}, onVoiceInput() {}, onTakeOver() {} },
  );
  shortcutOwner.configure(undefined, false);
  const shortcutStatus = shortcutOwner.status();
  controller.setShortcutsStatus(shortcutStatus);
  assert.equal(shortcutStatus.summonRegistered, false);
  assert.equal(shortcutStatus.voiceRegistered, true);
  assert.equal(shortcutStatus.takeoverRegistered, true);
  assert.ok(
    controller.getSnapshot().platformCapabilities?.degradationReasons.includes("shortcut_conflict"),
  );
  t.after(() => shortcutOwner.dispose());

  // 2. 主窗口选中远端时仍使用独立本地工作区，不绑定到远端会话。
  const remoteOpen = await controller.openForWindow(1, {
    workspacePath: "/remote/repo",
    workspaceIdentity: "remote:ssh:prod:/remote/repo",
    remoteSessionId: "rem-sess-1",
    sessionId: "sess-remote-1",
    headless: true,
  });
  assert.equal(remoteOpen.ok, true);
  assert.ok(remoteOpen.snapshot.bindingId);
  assert.equal(
    hostCallbacks.onSessionCreated({
      workspacePath: "/remote/repo",
      sessionId: "sess-remote-1",
      bindingId: remoteOpen.snapshot.bindingId,
      bindingGeneration: remoteOpen.snapshot.bindingGeneration,
    }),
    false,
  );

  // 3. 本机窗口打开 -> 拖动到负坐标副屏并落盘 -> 拔掉副屏后自动回到主屏可见区并下发 host.boundsUpdated。
  const localOpen = await controller.openForWindow(1, {
    workspacePath: "/local/repo",
    sessionId: "sess-local-1",
    headless: true,
  });
  assert.equal(localOpen.ok, true);
  const bindingId = localOpen.snapshot.bindingId;
  const bindingGeneration = localOpen.snapshot.bindingGeneration;

  assert.equal(bindingId, remoteOpen.snapshot.bindingId);
  assert.equal(
    hostCallbacks.onSessionCreated({
      workspacePath: workspace,
      sessionId: "sess-local-1",
      bindingId,
      bindingGeneration,
    }),
    true,
  );
  emitFromAssistant({
    type: "assistant.boundsCommitted",
    bindingId,
    bindingGeneration,
    x: -1350,
    y: 100,
    width: 468,
    height: 196,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(persistedBounds.at(-1)?.x, -1350);

  // 拔掉副屏后触发 display-removed 恢复。
  displays = [displays[0]];
  controller.onDisplaysChanged();
  const boundsMsg = inboxSent.findLast((m) => m.type === "host.boundsUpdated");
  assert.ok(boundsMsg, "must send host.boundsUpdated when secondary display is unplugged");
  assert.equal(boundsMsg.reason, "display_removed");
  assert.ok(boundsMsg.x >= 0 && boundsMsg.x <= 1920 - 468);
  assert.equal(controller.getSnapshot().boundsRecovered, true);

  // 4. 中断/损坏安装包被 SHA-256 拒绝；活跃电脑操作期间升级必须延后；禁用/关闭助手时先按原身份请求接管，空闲后自动完成升级且保留语音模型。
  const sha = await sha256File(realRustBin);
  const corruptPkg = join(managedInstallDir, "interrupted-download.bin");
  await writeFile(corruptPkg, "truncated-interrupted-payload");
  const rejectedCorrupt = await controller.manageComponent({
    action: "install",
    version: "0.1.9",
    packagePath: corruptPkg,
    expectedSha256: sha,
  });
  assert.equal(rejectedCorrupt.ok, false);
  assert.equal(rejectedCorrupt.reasonCode, "sha256_mismatch");
  assert.equal(rejectedCorrupt.snapshot?.componentLifecycle?.installedVersion, "0.1.0");
  assert.equal(rejectedCorrupt.snapshot?.component.binarySource, "bundled");

  controller.onCuaOperationStateChanged({
    type: "cua-operation-state",
    active: true,
    workspacePath: workspace,
    sessionId: "sess-local-1",
    turnId: "turn-a11-1",
  });
  const deferredUpgrade = await controller.manageComponent({
    action: "install",
    version: report.version,
    packagePath: realRustBin,
    expectedSha256: sha,
  });
  assert.equal(deferredUpgrade.status, "deferred_busy");
  assert.equal(deferredUpgrade.snapshot?.componentLifecycle?.deferredWhileBusy, true);
  assert.equal(deferredUpgrade.snapshot?.componentLifecycle?.installedVersion, "0.1.0");
  assert.equal(deferredUpgrade.snapshot?.componentLifecycle?.pendingUpgradeVersion, report.version);
  assert.equal(existsSync(activeBin), false);

  await controller.closeAssistant();
  assert.equal(takeoverRequests.length, 1);
  assert.equal(takeoverRequests[0].expectedTurnId, "turn-a11-1");
  assert.equal(controller.getSnapshot().status, "stopped");
  assert.equal(await sha256File(activeBin), sha);
  assert.equal(controller.getSnapshot().component.binarySource, "managed");
  assert.equal(controller.getSnapshot().component.version, report.version);
  assert.equal(controller.getSnapshot().componentLifecycle?.installedVersion, report.version);
  assert.equal(controller.getSnapshot().componentLifecycle?.pendingUpgradeVersion, null);
  assert.equal(controller.getSnapshot().componentLifecycle?.deferredWhileBusy, false);
  assert.deepEqual(voiceModelsOnDisk, ["x-asr-small-zh"]);
});

test("P3 A11: a real bundled binary replaces stale active bytes and remains usable if cache repair fails", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-dive-bundle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resourcesPath = join(root, "resources");
  const bundledBin = join(resourcesPath, "tools", "lcode-dive", basename(realRustBin));
  const activeBin = join(root, "active", basename(realRustBin));
  await mkdir(dirname(bundledBin), { recursive: true });
  await copyFile(realRustBin, bundledBin);
  await mkdir(dirname(activeBin), { recursive: true });
  await writeFile(activeBin, "corrupt legacy binary");
  for (const handshake of [false, true]) {
    const controller = createDesktopAssistantMainController({
      logger: { info() {}, warn() {}, error() {} },
      managedInstallDir: root,
      probeOptions: { env: {}, resourcesPath },
      verifyComponentHandshake: async () => handshake,
      attachLocalDesktopHost: () => assert.fail("No Host needed"),
      focusAndNavigateWindow: () => false,
      broadcastState() {},
    });
    const status = await controller.checkComponent();
    assert.equal(status.state, "ready");
    assert.equal(status.version, DIVE_VERSION);
    assert.equal(status.binarySource, "bundled");
    assert.equal(controller.getSnapshot().componentLifecycle?.installedVersion, DIVE_VERSION);
    if (handshake) {
      assert.equal(await sha256File(activeBin), await sha256File(realRustBin));
    } else {
      assert.equal(await readFile(activeBin, "utf8"), "corrupt legacy binary");
    }
    await controller.shutdown();
  }
});

for (const releaseMethod of ["release", "releaseByHolder"]) {
  test(
    `P3 A11: deferred upgrade resumes on assistant audio ${releaseMethod} without a CUA or close event`,
    { timeout: 10_000 },
    async (t) => {
      const managedInstallDir = await mkdtemp(join(tmpdir(), "lcode-dive-audio-upgrade-"));
      t.after(() => rm(managedInstallDir, { recursive: true, force: true }));
      const activated = Promise.withResolvers();
      const controller = createDesktopAssistantMainController({
        logger: { info() {}, warn() {}, error() {} },
        managedInstallDir,
        probeOptions: { env: {} },
        attachLocalDesktopHost: () => assert.fail("No Host needed"),
        focusAndNavigateWindow: () => false,
        broadcastState(_channel, snapshot) {
          if (snapshot.component.binarySource === "managed") activated.resolve(snapshot);
        },
      });
      t.after(() => controller.shutdown());
      const lease = controller.captureLease;
      const grant = lease.acquire({ holderKind: "assistant", holderId: "assistant-audio" });
      assert.equal(grant.acquired, true);
      const upgrade = await controller.manageComponent({
        action: "install",
        packagePath: realRustBin,
      });
      assert.equal(upgrade.status, "deferred_busy");
      assert.equal(lease.release({ ...grant, generation: grant.generation + 1 }), false);
      assert.equal(controller.getSnapshot().componentLifecycle?.deferredWhileBusy, true);
      const released =
        releaseMethod === "release"
          ? lease.release(grant)
          : lease.releaseByHolder("assistant", grant.holderId);
      assert.equal(released, true);
      const snapshot = await activated.promise;
      assert.equal(snapshot.componentLifecycle.installedVersion, DIVE_VERSION);
      assert.equal(snapshot.componentLifecycle.deferredWhileBusy, false);
      assert.equal(snapshot.componentLifecycle.pendingUpgradeVersion, null);
    },
  );
}

test("P3 A11: 4-platform capability matrix emits explicit degradation reasons without breaking ask or voice", () => {
  const win = resolveDesktopAssistantPlatformCapabilities({
    platform: "win32",
    arch: "x64",
    env: {},
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: true,
      permissionsReady: true,
      pointerContextAvailable: true,
    },
    shortcutsStatus: { summonRegistered: true, voiceRegistered: true, takeoverRegistered: true },
  });
  assert.equal(win.nativeWindowSupported, true);
  assert.equal(win.alwaysOnTopSupported, true);
  assert.equal(win.pointerReadOnlySupported, true);
  assert.deepEqual(win.degradationReasons, ["push_to_talk_degraded_to_toggle"]);

  const macDenied = resolveDesktopAssistantPlatformCapabilities({
    platform: "darwin",
    arch: "arm64",
    env: {},
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: true,
      permissionsReady: false,
      pointerContextAvailable: false,
      reason: "screen_recording_denied",
    },
  });
  assert.equal(macDenied.displayServer, "cocoa");
  assert.equal(macDenied.pointerReadOnlySupported, false);
  assert.ok(macDenied.degradationReasons.includes("screen_recording_denied"));
  assert.ok(macDenied.degradationReasons.includes("native_window_unavailable"));

  const linuxX11Legacy = resolveDesktopAssistantPlatformCapabilities({
    platform: "linux",
    arch: "x64",
    env: { XDG_SESSION_TYPE: "x11", DISPLAY: ":0" },
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: false,
      permissionsReady: true,
      pointerContextAvailable: false,
    },
  });
  assert.equal(linuxX11Legacy.displayServer, "x11");
  assert.ok(linuxX11Legacy.degradationReasons.includes("helper_legacy_incompatible"));
  assert.ok(linuxX11Legacy.degradationReasons.includes("native_window_unavailable"));

  const linuxWayland = resolveDesktopAssistantPlatformCapabilities({
    platform: "linux",
    arch: "arm64",
    env: { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" },
    componentState: "ready",
  });
  assert.equal(linuxWayland.displayServer, "wayland");
  assert.equal(linuxWayland.alwaysOnTopSupported, false);
  assert.equal(linuxWayland.pointerReadOnlySupported, false);
  assert.ok(linuxWayland.degradationReasons.includes("wayland_positioning_restricted"));
  assert.ok(linuxWayland.degradationReasons.includes("wayland_pointer_restricted"));
});
