import assert from "node:assert/strict";
import test from "node:test";
import type { IRemoteBackend } from "./backend.js";
import { deployServer } from "./deploy.js";
import { LocalUploadAssetInstaller } from "./remoteAssetInstaller.js";
import {
  logSSHFailureDiagnostic,
  normalizeSSHConnectError,
  normalizeSSHSessionError,
} from "./sshAuth.js";

test("SSH client-timeout distinguishes pre-ready handshake timeout from post-ready keepalive drop", () => {
  const handshakeTimeout = Object.assign(new Error("Timed out while waiting for handshake"), {
    level: "client-timeout",
  });
  const keepaliveTimeout = Object.assign(
    new Error("Timed out while waiting for keepalive response"),
    { level: "client-timeout" },
  );
  const genericPostReadyTimeout = Object.assign(new Error("Timed out"), {
    level: "client-timeout",
  });

  assert.match(normalizeSSHConnectError(handshakeTimeout).message, /SSH 连接握手超时/);
  assert.match(normalizeSSHConnectError(keepaliveTimeout).message, /SSH 保活探测超时/);
  assert.match(normalizeSSHSessionError(genericPostReadyTimeout).message, /SSH 保活探测超时/);

  const errors: string[] = [];
  const warns: string[] = [];
  const origError = console.error;
  const origWarn = console.warn;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  console.warn = (...args: unknown[]) => warns.push(args.map(String).join(" "));
  try {
    const now = Date.now();
    logSSHFailureDiagnostic(handshakeTimeout, {
      postReady: false,
      stage: "handshake",
      startedAt: now - 1500,
      readyAt: 0,
    });
    logSSHFailureDiagnostic(genericPostReadyTimeout, {
      postReady: true,
      stage: "ready",
      startedAt: now - 1_100_000,
      readyAt: now - 5_000,
    });
  } finally {
    console.error = origError;
    console.warn = origWarn;
  }

  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /\[ssh\] connection failed stage=handshake/);
  assert.equal(warns.length, 1);
  assert.match(warns[0]!, /\[ssh\] session disconnected .* sessionElapsedMs=/);
});

test("LocalUploadAssetInstaller resolves component version from manifest callback without downloading release tarball", async () => {
  let releaseDirMaterializations = 0;
  const backend: IRemoteBackend = {
    detect: async () => ({ platform: "linux", arch: "x64" }),
    exists: async () => true,
    readFile: async () => "",
    upload: async () => {},
    exec: async () => {
      throw new Error("unexpected exec");
    },
    dispose() {},
  };

  const installer = new LocalUploadAssetInstaller(
    backend,
    {
      platformArch: "linux-x64",
      version: "6.3.6",
      resolveComponentVersion: async (componentId) =>
        componentId === "node-runtime" ? "24.21.0" : null,
      resolveReleaseDir: async () => {
        releaseDirMaterializations += 1;
        throw new Error("should not download release tarball just to read version");
      },
    },
    { log() {}, logWarn() {} },
  );

  assert.equal(await installer.resolveComponentVersion("node-runtime"), "24.21.0");
  assert.equal(releaseDirMaterializations, 0);
});

test("deployServer enters remote lock immediately without running a duplicate pre-lock deploy check", async () => {
  const stopAtLock = new Error("reached deploy lock first");
  let existsChecks = 0;
  const execCommands: string[] = [];
  const backend: IRemoteBackend = {
    detect: async () => ({ platform: "linux", arch: "x64" }),
    exists: async () => {
      existsChecks += 1;
      return false;
    },
    readFile: async () => "",
    upload: async () => {},
    exec: async (cmd) => {
      execCommands.push(cmd);
      throw stopAtLock;
    },
    dispose() {},
  };

  await assert.rejects(
    deployServer(backend, { platform: "linux", arch: "x64" }, { force: false }),
    (err) => err === stopAtLock,
  );
  assert.equal(existsChecks, 0, "no pre-lock remote exists checks before acquiring .deploy.lock");
  assert.equal(execCommands.length, 1);
  assert.match(execCommands[0]!, /\.deploy\.lock/);
});
