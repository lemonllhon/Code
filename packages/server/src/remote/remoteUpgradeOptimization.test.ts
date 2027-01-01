import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { LCODE_VERSION } from "@lcode/shared";
import { createCloseEventController } from "./closeEvent.js";
import { deployServer } from "./deploy.js";
import { REMOTE_BASE } from "./deployShared.js";
import { createTarGzArchive } from "./localTarGz.js";
import {
  REMOTE_AGENT_BUILTIN_PLUGIN_REQUIRED_RELATIVE_PATHS,
  REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS,
} from "./lcodeAgentOfficialPluginAssets.js";
import { downloadRemoteAssetArchive } from "./remoteAssetParallelDownload.js";
import { LocalUploadAssetInstaller } from "./remoteAssetInstaller.js";
import { findMissingRemotePaths } from "./remoteBatchPathCheck.js";
import { PROJECT_NATIVE_AGENT_MARKERS } from "./remoteBundleCapabilityCheck.js";
import { LocalFixtureRemoteBackend, miseTestLoggers } from "./remoteMiseDeploy.fixture.js";
import { REQUIRED_SERVER_BUNDLE_MARKERS } from "./serverBundleDeployCheck.js";

function sha256Hex(buffer: Buffer | string): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function patchDeployLockHolder(backend: LocalFixtureRemoteBackend): void {
  const exec = backend.exec.bind(backend);
  backend.exec = async (command: string) => {
    const holder = /\.deploy\.lock\.holder-([a-f0-9-]+)\.sh/u.exec(command);
    if (!holder) {
      return exec(command);
    }
    backend.commands.push(command);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const close = createCloseEventController();
    let release = "";
    stdin.on("data", (data: Buffer | string) => {
      release += data.toString();
    });
    stdin.on("finish", () => {
      stdout.end();
      stderr.end();
      close.fire(release === `lcode-deploy-lock-release:${holder[1]}\n` ? 0 : 1);
    });
    setImmediate(() => stdout.write(`lcode-deploy-lock-acquired:${holder[1]}\n`));
    return { stdin, stdout, stderr, onClose: close.event };
  };
}

async function packDirectoryRoot(sourceDir: string, archivePath: string): Promise<string> {
  const topEntries = await readdir(sourceDir);
  await mkdir(dirname(archivePath), { recursive: true });
  await createTarGzArchive(
    archivePath,
    topEntries.map((name) => ({
      sourcePath: join(sourceDir, name),
      archivePath: name,
    })),
  );
  return sha256Hex(await readFile(archivePath));
}

test("deployment stops on an interrupted file, version or capability probe and repairs a broken server", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-version-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const release = join(root, "releases", LCODE_VERSION);
  await mkdir(release, { recursive: true });
  await writeFile(
    join(release, "manifest-linux-x64.json"),
    JSON.stringify({
      components: ["server-bundle", "node-runtime"].map((id) => ({
        id,
        version: "v1.0.0",
        sha256: "a".repeat(64),
      })),
    }),
  );
  for (const [stage, code, expected] of [
    ["exists", -1, /fixture connection lost/],
    ["start", -1, /fixture connection lost/],
    ["version", -1, /version.*-1/i],
    ["markers", -1, /marker.*-1/i],
    ["version", 23, /fixture redeployment started/],
  ] as const) {
    await t.test(`${stage} with exit code ${code}`, async () => {
      const backend = new LocalFixtureRemoteBackend(root, { platform: "linux", arch: "x64" });
      let checks = 0;
      let markerChecks = 0;
      backend.exists = async () => {
        if (++checks > 2) throw new Error("fixture redeployment started");
        if (stage === "exists") throw new Error("fixture connection lost");
        return true;
      };
      backend.exec = async (command) => {
        if (stage === "start") throw new Error("fixture connection lost");
        const version = command.endsWith("--version");
        if (!version) markerChecks++;
        const stdout = new PassThrough();
        const close = createCloseEventController();
        setImmediate(() => {
          // 版本字符串完整也不能证明命令执行成功。
          stdout.end(version ? LCODE_VERSION : "");
          close.fire(version && stage === "markers" ? 0 : code);
        });
        return {
          stdin: new PassThrough(),
          stdout,
          stderr: new PassThrough(),
          onClose: close.event,
        };
      };
      patchDeployLockHolder(backend);
      await assert.rejects(
        deployServer(backend, backend.environment, { mockCdnDir: root }),
        expected,
      );
      assert.equal(markerChecks, stage === "markers" ? 1 : 0, stage);
      assert.equal(checks, stage === "exists" ? 1 : code === 23 ? 3 : 2, stage);
      assert.deepEqual(backend.uploads, []);
    });
  }
});

async function createCdnUpgradeFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-remote-upgrade-opt-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const platformArch = "linux-x64";
  const cdnDir = join(root, "cdn");
  const sourcesDir = join(root, "sources");

  const writeSource = async (componentId: string, relPath: string, content: string) => {
    const filePath = join(sourcesDir, componentId, relPath);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
  };

  const buildServerScript = (reportedVersion: string, buildTag: string) =>
    [
      `if (process.argv.includes("--version")) { console.log(${JSON.stringify(reportedVersion)}); process.exit(0); }`,
      `// build=${buildTag}`,
      ...REQUIRED_SERVER_BUNDLE_MARKERS,
    ].join("\n");

  await writeSource(
    "server-bundle",
    "lcode-server.cjs",
    buildServerScript(LCODE_VERSION, "release-1"),
  );
  await writeSource(
    "node-runtime",
    "node",
    `#!/bin/sh\nexec '${process.execPath.replaceAll("\\", "/")}' "$@"\n`,
  );
  await writeSource("node-pty", "pty.node", "fixture-pty-binary");
  await writeSource(
    "glm",
    "lcode.cjs",
    [`// agent-build=release-1`, ...PROJECT_NATIVE_AGENT_MARKERS].join("\n"),
  );
  for (const relPath of REMOTE_AGENT_BUILTIN_PLUGIN_REQUIRED_RELATIVE_PATHS) {
    await writeSource("glm", `packages/${relPath}`, `plugin:${relPath}`);
  }
  for (const relPath of REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS) {
    await writeSource("language-servers", relPath, `lsp:${relPath}`);
  }
  const miseScript =
    '#!/bin/sh\n[ "$1" = "--no-config" ] && [ "$2" = "version" ] || exit 1\nprintf \'%s\\n\' \'2026.10.2 linux-x64 (fixture)\'\n';
  await writeSource("mise", "bin/mise", miseScript);
  await writeSource("mise", "LICENSE", "MIT");
  await writeSource("mise", "README.md", "mise");
  await writeSource(
    "mise",
    "backend-manifest.json",
    JSON.stringify({
      version: "v2026.10.2",
      platform: "linux-x64",
      archiveSha256: "a".repeat(64),
      binarySha256: sha256Hex(miseScript),
    }),
  );
  await writeSource(
    "lcode-execd",
    "lcode-execd",
    '#!/bin/sh\n[ "$1" = "--doctor" ] || exit 1\nprintf \'{"status":"ok"}\\n\'\n',
  );
  await writeSource("bfs", "bfs", "#!/bin/sh\nexit 0\n");
  await writeSource("ripgrep", "rg", "#!/bin/sh\nexit 0\n");
  await writeSource("ugrep", "ugrep", "#!/bin/sh\nexit 0\n");

  const mounts: Record<string, { mount: string; versionPrefix: string }> = {
    "server-bundle": { mount: "server", versionPrefix: `v${LCODE_VERSION}` },
    "node-runtime": { mount: `node/${platformArch}`, versionPrefix: "v24.21.0" },
    "node-pty": { mount: `node-pty/${platformArch}`, versionPrefix: "v1.2.0" },
    glm: { mount: `glm/${platformArch}`, versionPrefix: "v0.13.3" },
    "language-servers": { mount: `language-servers/${platformArch}`, versionPrefix: "v1.0.0" },
    mise: { mount: `tools/${platformArch}/mise`, versionPrefix: "v2026.10.2" },
    "lcode-execd": { mount: `tools/${platformArch}/lcode-execd`, versionPrefix: "v0.1.0" },
    bfs: { mount: `tools/${platformArch}/bfs`, versionPrefix: "v4.0.4" },
    ripgrep: { mount: `tools/${platformArch}/ripgrep`, versionPrefix: "v14.1.1" },
    ugrep: { mount: `tools/${platformArch}/ugrep`, versionPrefix: "v7.1.2" },
  };

  const publishManifest = async (componentIdsToRepack?: readonly string[]) => {
    const manifestPath = join(cdnDir, `manifest-${platformArch}.json`);
    const previous = await readFile(manifestPath, "utf8")
      .then((raw) => JSON.parse(raw) as { components: Array<Record<string, string>> })
      .catch(() => ({ components: [] }));
    const previousById = new Map(previous.components.map((item) => [item.id!, item]));
    const components = [];

    for (const [id, info] of Object.entries(mounts)) {
      if (componentIdsToRepack && !componentIdsToRepack.includes(id) && previousById.has(id)) {
        components.push(previousById.get(id)!);
        continue;
      }
      const tempTar = join(root, `tmp-${id}.tar.gz`);
      const sha256 = await packDirectoryRoot(join(sourcesDir, id), tempTar);
      const artifactName = `remote-${platformArch}-${id}-${sha256}.tar.gz`;
      await mkdir(cdnDir, { recursive: true });
      await writeFile(join(cdnDir, artifactName), await readFile(tempTar));
      await rm(tempTar, { force: true });
      components.push({
        id,
        version: `${info.versionPrefix}+${sha256.slice(0, 12)}`,
        sha256,
        artifactPath: artifactName,
        mount: info.mount,
      });
    }

    await writeFile(
      manifestPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          appVersion: LCODE_VERSION,
          platformArch,
          components,
        },
        null,
        2,
      ),
    );
  };

  await publishManifest();

  const artifactDownloads: string[] = [];
  const server: Server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const prefix = `/api/v1/releases/download/v${LCODE_VERSION}/`;
    if (!pathname.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }
    const fileName = pathname.slice(prefix.length);
    try {
      const payload = await readFile(join(cdnDir, fileName));
      if (fileName.endsWith(".tar.gz")) {
        artifactDownloads.push(fileName);
      }
      res.writeHead(200, {
        "content-length": payload.byteLength,
        "content-type": fileName.endsWith(".json") ? "application/json" : "application/gzip",
      });
      res.end(payload);
    } catch (_err) {
      void _err;
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  return {
    root,
    platformArch,
    remoteCacheDir: join(root, "local-cache"),
    remoteCdnBaseUrl: `http://127.0.0.1:${addr.port}/api/v1/releases/download/v${LCODE_VERSION}`,
    artifactDownloads,
    writeSource,
    buildServerScript,
    publishManifest,
  };
}

test("app version upgrade reuses unchanged language-servers/tools across hosts and self-heals deleted LSP files via batched POSIX probe", async (t) => {
  const prevEnv = process.env.LCODE_REMOTE_DEV_AGENT_BUNDLE;
  process.env.LCODE_REMOTE_DEV_AGENT_BUNDLE = "0";
  t.after(() => {
    if (prevEnv === undefined) {
      delete process.env.LCODE_REMOTE_DEV_AGENT_BUNDLE;
    } else {
      process.env.LCODE_REMOTE_DEV_AGENT_BUNDLE = prevEnv;
    }
  });

  const fixture = await createCdnUpgradeFixture(t);
  const host1 = new LocalFixtureRemoteBackend(join(fixture.root, "ssh-host-1"), {
    platform: "linux",
    arch: "x64",
  });
  patchDeployLockHolder(host1);

  // 1) 首台 SSH 主机冷部署完整组件
  await deployServer(host1, host1.environment, {
    remoteCacheDir: fixture.remoteCacheDir,
    remoteCdnBaseUrl: fixture.remoteCdnBaseUrl,
  });
  assert.equal(fixture.artifactDownloads.length, 10);
  for (const lspFile of REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS) {
    assert.equal(
      await host1.exists(`${REMOTE_BASE}/agents/glm/packages/language-servers/${lspFile}`),
      true,
      `missing initial LSP file ${lspFile}`,
    );
  }

  // 2) 模拟远端曾运行旧版 6.6.7，而桌面升级后仅 server-bundle 与 glm(lcode.cjs) 变更，
  // language-servers 与其余 7 个运行时工具组件 SHA 均保持不变。
  await writeFile(
    host1.localPath(`${REMOTE_BASE}/lcode-server.cjs`),
    fixture.buildServerScript("6.6.7", "legacy-6.6.7"),
    "utf8",
  );
  await fixture.writeSource(
    "server-bundle",
    "lcode-server.cjs",
    fixture.buildServerScript(LCODE_VERSION, "upgraded-server"),
  );
  await fixture.writeSource(
    "glm",
    "lcode.cjs",
    [`// agent-build=upgraded-glm`, ...PROJECT_NATIVE_AGENT_MARKERS].join("\n"),
  );
  await fixture.publishManifest(["server-bundle", "glm"]);

  fixture.artifactDownloads.length = 0;
  host1.uploads.length = 0;

  const upgraded = await deployServer(host1, host1.environment, {
    remoteCacheDir: fixture.remoteCacheDir,
    remoteCdnBaseUrl: fixture.remoteCdnBaseUrl,
  });
  assert.equal(upgraded, true);
  // 仅下载变更的 server-bundle 与轻量 glm，140MB+ language-servers 与其余工具 0 下载！
  assert.equal(fixture.artifactDownloads.length, 2);
  assert.ok(fixture.artifactDownloads.some((name) => name.includes("-server-bundle-")));
  assert.ok(fixture.artifactDownloads.some((name) => name.includes("-glm-")));
  assert.ok(!fixture.artifactDownloads.some((name) => name.includes("-language-servers-")));
  // SFTP 仅上传 lcode-server.cjs、lcode.cjs 与轻量插件目录，0 次 language-servers / 工具上传！
  assert.equal(host1.uploads.length, 3);
  assert.ok(!host1.uploads.some((dest) => dest.includes("language-servers")));
  // 升级替换 glm/packages 后，既有 packages/language-servers 子目录被原子保留且文件完整！
  for (const lspFile of REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS) {
    assert.equal(
      await host1.readFile(`${REMOTE_BASE}/agents/glm/packages/language-servers/${lspFile}`),
      `lsp:${lspFile}`,
    );
  }

  // 3) 连续连接第二台待升级 SSH 主机：本机内容寻址缓存 100% 命中，0 次 CDN 组件下载！
  const host2 = new LocalFixtureRemoteBackend(join(fixture.root, "ssh-host-2"), {
    platform: "linux",
    arch: "x64",
  });
  patchDeployLockHolder(host2);
  fixture.artifactDownloads.length = 0;
  await deployServer(host2, host2.environment, {
    remoteCacheDir: fixture.remoteCacheDir,
    remoteCdnBaseUrl: fixture.remoteCdnBaseUrl,
  });
  // host2 冷装仅需补拉之前已在本地缓存中的全部 10 个组件 -> 0 次重复网络下载！
  assert.equal(
    fixture.artifactDownloads.length,
    0,
    `expected 0 duplicate CDN downloads for second SSH host, got: ${fixture.artifactDownloads.join(", ")}`,
  );

  // 4) 热重连探测：80+ 个插件与 LSP 文件通过单次批量 POSIX 探测完成，不再发起 80+ 次 backend.exists
  let existsCallCount = 0;
  const origExists = host1.exists.bind(host1);
  host1.exists = async (remotePath: string) => {
    existsCallCount += 1;
    return origExists(remotePath);
  };
  host1.uploads.length = 0;
  const warmResult = await deployServer(host1, host1.environment, {
    remoteCacheDir: fixture.remoteCacheDir,
    remoteCdnBaseUrl: fixture.remoteCdnBaseUrl,
  });
  assert.equal(warmResult, false);
  assert.equal(host1.uploads.length, 0);
  assert.ok(
    existsCallCount <= 8,
    `expected batched POSIX check instead of 85+ exists calls, got existsCallCount=${existsCallCount}`,
  );

  // 5) 删除远端单个原生 LSP 二进制：批量探测准确检出并仅自愈重装 language-servers（0 下载、1 次直传）
  await rm(
    host1.localPath(
      `${REMOTE_BASE}/agents/glm/packages/language-servers/rust-analyzer/rust-analyzer`,
    ),
  );
  fixture.artifactDownloads.length = 0;
  host1.uploads.length = 0;
  await deployServer(host1, host1.environment, {
    remoteCacheDir: fixture.remoteCacheDir,
    remoteCdnBaseUrl: fixture.remoteCdnBaseUrl,
  });
  assert.equal(fixture.artifactDownloads.length, 0);
  assert.equal(host1.uploads.length, 1);
  assert.ok(host1.uploads[0]!.includes("language-servers.tar.gz-"));
  assert.equal(
    await host1.readFile(
      `${REMOTE_BASE}/agents/glm/packages/language-servers/rust-analyzer/rust-analyzer`,
    ),
    "lsp:rust-analyzer/rust-analyzer",
  );
});

test("6-way concurrent HTTP Range download reuses redirected direct URL and verifies full payload", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-remote-range-dl-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const payload = Buffer.alloc(1_500_000);
  for (let i = 0; i < payload.byteLength; i += 1) {
    payload[i] = (i * 31 + 7) & 0xff;
  }
  const expectedSha = sha256Hex(payload);

  let proxyHits = 0;
  const rangeHeaders: string[] = [];
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/proxy/archive.tar.gz") {
      proxyHits += 1;
      res.writeHead(302, { location: "/cdn-signed/archive.tar.gz" }).end();
      return;
    }
    if (pathname === "/cdn-signed/archive.tar.gz") {
      const range = req.headers.range;
      assert.ok(range, "expected Range header");
      rangeHeaders.push(range);
      const match = /^bytes=(\d+)-(\d+)$/u.exec(range);
      assert.ok(match);
      const start = Number.parseInt(match[1]!, 10);
      const end = Math.min(Number.parseInt(match[2]!, 10), payload.byteLength - 1);
      const slice = payload.subarray(start, end + 1);
      res.writeHead(206, {
        "accept-ranges": "bytes",
        "content-range": `bytes ${start}-${end}/${payload.byteLength}`,
        "content-length": slice.byteLength,
      });
      res.end(slice);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  const targetPath = join(root, "downloaded.tar.gz");
  await downloadRemoteAssetArchive({
    candidates: [`http://127.0.0.1:${addr.port}/proxy/archive.tar.gz`],
    fileLabel: "language-servers@v1.0.0",
    targetPath,
    fetchImpl: globalThis.fetch,
    allowParallelRange: true,
    chunkBytes: 256 * 1024,
    concurrency: 6,
    reportProgress: () => () => {},
  });

  assert.equal(proxyHits, 1, "subsequent Range workers must reuse redirected signed URL directly");
  assert.equal(rangeHeaders.length, Math.ceil(payload.byteLength / (256 * 1024)));
  assert.equal(sha256Hex(await readFile(targetPath)), expectedSha);
});

test("large .cjs bundle SFTP upload transfers compressed .gz and atomically restores exact bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-remote-cjs-gzip-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const releaseDir = join(root, "release");
  await mkdir(join(releaseDir, "server"), { recursive: true });
  const largeBundleContent = Array.from(
    { length: 24_000 },
    (_, index) => `export const handler_${index} = () => "lcode-remote-bundle-line-${index}";`,
  ).join("\n");
  assert.ok(Buffer.byteLength(largeBundleContent) > 1.2 * 1024 * 1024);
  await writeFile(join(releaseDir, "server/lcode-server.cjs"), largeBundleContent, "utf8");

  const backend = new LocalFixtureRemoteBackend(join(root, "home"), {
    platform: "linux",
    arch: "x64",
  });
  let uploadedWireBytes = 0;
  const origUpload = backend.upload.bind(backend);
  backend.upload = async (source: string, destination: string) => {
    uploadedWireBytes = (await stat(source)).size;
    return origUpload(source, destination);
  };

  const installer = new LocalUploadAssetInstaller(
    backend,
    { releaseDir, platformArch: "linux-x64" },
    miseTestLoggers,
  );
  await installer.installFile({
    componentId: "server-bundle",
    sourceRelativePath: "server/lcode-server.cjs",
    remotePath: `${REMOTE_BASE}/lcode-server.cjs`,
  });

  assert.equal(backend.uploads.length, 1);
  assert.ok(backend.uploads[0]!.endsWith(".gz"), `expected .gz upload, got ${backend.uploads[0]}`);
  assert.ok(
    uploadedWireBytes < Buffer.byteLength(largeBundleContent) * 0.35,
    `expected >65% SFTP bandwidth reduction, wire=${uploadedWireBytes} raw=${Buffer.byteLength(largeBundleContent)}`,
  );
  assert.equal(await backend.readFile(`${REMOTE_BASE}/lcode-server.cjs`), largeBundleContent);
  const serverEntries = await readdir(backend.localPath(REMOTE_BASE));
  assert.deepEqual(serverEntries, ["lcode-server.cjs"]);
});

test("findMissingRemotePaths falls back cleanly when a minimal unit-test stub exec produces no sentinel", async () => {
  const existing = new Set(["/a", "/c"]);
  let execCalls = 0;
  let existsCalls = 0;
  const stubBackend = {
    detect: async () => ({ platform: "linux", arch: "x64" }),
    dispose() {},
    exists: async (path: string) => {
      existsCalls += 1;
      return existing.has(path);
    },
    readFile: async () => "",
    upload: async () => {},
    exec: async () => {
      execCalls += 1;
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const stdin = new PassThrough();
      setImmediate(() => stdout.end());
      return {
        stdin,
        stdout,
        stderr,
        onClose(cb: (code: number) => void) {
          setImmediate(() => cb(0));
          return { dispose() {} };
        },
      };
    },
  };

  const missing = await findMissingRemotePaths(stubBackend, ["/a", "/b", "/c", "/d"]);
  assert.equal(execCalls, 1);
  assert.equal(existsCalls, 4);
  assert.deepEqual(missing, ["/b", "/d"]);
});
