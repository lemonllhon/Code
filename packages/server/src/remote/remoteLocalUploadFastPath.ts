import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { IRemoteBackend } from "@lcode/server/remote/backend.js";
import { fileExists, REMOTE_BASE, waitForClose } from "@lcode/server/remote/deployShared.js";
import {
  REMOTE_AGENT_BUILTIN_PLUGIN_REQUIRED_RELATIVE_PATHS,
  REMOTE_LANGUAGE_SERVER_COMPONENT_ID,
  REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS,
} from "@lcode/server/remote/lcodeAgentOfficialPluginAssets.js";
import { quotePosixPathArg, quotePosixShellArg } from "@lcode/server/remote/posixShell.js";
import {
  resolveVerifiedCachedComponentArchivePath,
  type RemoteAssetManifestComponent,
} from "@lcode/server/remote/remoteAssetCache.js";

const gzipAsync = promisify(gzip);
const COMPRESSIBLE_CJS_UPLOAD_MIN_BYTES = 1024 * 1024;
const COMPRESSIBLE_CJS_MAX_RATIO = 0.85;
const NODE_GUNZIP_SCRIPT =
  'const fs=require("node:fs"),zlib=require("node:zlib");fs.writeFileSync(process.argv[2],zlib.gunzipSync(fs.readFileSync(process.argv[1])));';

export async function tryPrepareCompressedCjsUpload(
  componentId: string,
  localPath: string,
): Promise<string | null> {
  if (!localPath.endsWith(".cjs")) {
    return null;
  }
  const localStat = await stat(localPath).catch(() => null);
  if (!localStat || localStat.size < COMPRESSIBLE_CJS_UPLOAD_MIN_BYTES) {
    return null;
  }
  const rawBytes = await readFile(localPath);
  const compressedBytes = await gzipAsync(rawBytes, { level: 1 });
  if (compressedBytes.byteLength >= rawBytes.byteLength * COMPRESSIBLE_CJS_MAX_RATIO) {
    return null;
  }
  const localGzPath = join(
    tmpdir(),
    `lcode-remote-file-${componentId}-${Date.now()}-${randomUUID()}.cjs.gz`,
  );
  await writeFile(localGzPath, compressedBytes);
  return localGzPath;
}

export async function uploadAndInstallLocalFile(params: {
  backend: IRemoteBackend;
  localPath: string;
  localGzPath: string | null;
  tempRemotePath: string;
  tempRemoteGzPath: string;
  replaceCommand: string;
  signal?: AbortSignal;
}): Promise<void> {
  if (!params.localGzPath) {
    await params.backend.upload(params.localPath, params.tempRemotePath, {
      signal: params.signal,
    });
    params.signal?.throwIfAborted();
    await waitForClose(await params.backend.exec(params.replaceCommand));
    return;
  }

  await params.backend.upload(params.localGzPath, params.tempRemoteGzPath, {
    signal: params.signal,
  });
  params.signal?.throwIfAborted();
  const stream = await params.backend.exec(
    [
      "set -eu",
      `cleanup_gz() { rm -f ${quotePosixPathArg(params.tempRemoteGzPath)}; }`,
      "trap cleanup_gz EXIT HUP INT TERM",
      `if command -v gzip >/dev/null 2>&1; then gzip -dc ${quotePosixPathArg(params.tempRemoteGzPath)} > ${quotePosixPathArg(params.tempRemotePath)}; else ${quotePosixPathArg(`${REMOTE_BASE}/node`)} -e ${quotePosixShellArg(NODE_GUNZIP_SCRIPT)} ${quotePosixPathArg(params.tempRemoteGzPath)} ${quotePosixPathArg(params.tempRemotePath)}; fi`,
      `rm -f ${quotePosixPathArg(params.tempRemoteGzPath)}`,
      params.replaceCommand,
      "trap - EXIT HUP INT TERM",
    ].join("\n"),
  );
  await waitForClose(stream);
}

export function unlinkTempFileQuietly(filePath: string | null): void {
  if (!filePath) {
    return;
  }
  try {
    unlinkSync(filePath);
  } catch (_err) {
    // 本地临时压缩文件清理失败不影响远端部署结果。
    void _err;
  }
}

export async function tryResolveCachedComponentArchiveForMount(params: {
  remoteCacheDir?: string;
  platformArch?: string;
  component: RemoteAssetManifestComponent | null;
  sourceRelativePath: string;
}): Promise<string | null> {
  const remoteCacheDir = params.remoteCacheDir?.trim();
  const platformArch = params.platformArch?.trim();
  if (!remoteCacheDir || !platformArch || !params.component) {
    return null;
  }
  const normalizedMount = params.component.mount.replace(/^\/+|\/+$/gu, "");
  const normalizedSource = params.sourceRelativePath.replace(/^\/+|\/+$/gu, "");
  if (normalizedMount !== normalizedSource) {
    return null;
  }
  return resolveVerifiedCachedComponentArchivePath({
    remoteCacheDir,
    component: params.component,
    platformArch,
  });
}

export function buildRequiredReleasePaths(
  sourceRelativePath: string,
  requiredRelativePaths: readonly string[] | undefined,
): string[] {
  const sourcePath = sourceRelativePath.replace(/^\/+|\/+$/gu, "");
  if (!sourcePath) {
    return [];
  }
  const paths = [sourcePath];
  for (const requiredRelativePath of requiredRelativePaths ?? []) {
    const normalizedRequiredPath = requiredRelativePath.replace(/^\/+|\/+$/gu, "");
    if (normalizedRequiredPath) {
      paths.push(posix.join(sourcePath, normalizedRequiredPath));
    }
  }
  return paths;
}

export async function findMissingLocalRequiredReleasePaths(
  releaseDir: string,
  requiredReleasePaths: readonly string[] | undefined,
): Promise<string[]> {
  const missingPaths: string[] = [];
  for (const requiredReleasePath of requiredReleasePaths ?? []) {
    const absolutePath = join(releaseDir, requiredReleasePath);
    if (!(await fileExists(absolutePath))) {
      missingPaths.push(absolutePath);
    }
  }
  return missingPaths;
}

export async function findMissingMockReleasePaths(
  releaseDir: string,
  platformArch: string,
  componentIds: string[] | undefined,
): Promise<string[]> {
  const ids =
    componentIds && componentIds.length > 0 ? componentIds : ["server-bundle", "node-runtime"];
  const requiredPaths = new Set<string>();
  for (const componentId of ids) {
    switch (componentId) {
      case "server-bundle":
        requiredPaths.add("server/lcode-server.cjs");
        break;
      case "node-runtime":
        requiredPaths.add(`node/${platformArch}/node`);
        break;
      case "node-pty":
        requiredPaths.add(`node-pty/${platformArch}/pty.node`);
        if (platformArch.startsWith("darwin-")) {
          requiredPaths.add(`node-pty/${platformArch}/spawn-helper`);
        }
        break;
      case "glm":
        requiredPaths.add(`glm/${platformArch}/lcode.cjs`);
        for (const relativePath of REMOTE_AGENT_BUILTIN_PLUGIN_REQUIRED_RELATIVE_PATHS) {
          requiredPaths.add(`glm/${platformArch}/packages/${relativePath}`);
        }
        break;
      case REMOTE_LANGUAGE_SERVER_COMPONENT_ID:
        for (const relativePath of REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS) {
          requiredPaths.add(`language-servers/${platformArch}/${relativePath}`);
        }
        break;
      case "mise":
        for (const member of ["bin/mise", "LICENSE", "README.md", "backend-manifest.json"]) {
          requiredPaths.add(`tools/${platformArch}/mise/${member}`);
        }
        break;
      case "bfs":
        requiredPaths.add(`tools/${platformArch}/bfs/bfs`);
        break;
      case "ripgrep":
        requiredPaths.add(`tools/${platformArch}/ripgrep/rg`);
        break;
      case "ugrep":
        requiredPaths.add(`tools/${platformArch}/ugrep/ugrep`);
        break;
    }
  }
  const missingPaths: string[] = [];
  for (const relativePath of requiredPaths) {
    if (!(await fileExists(releaseDir, ...relativePath.split("/")))) {
      missingPaths.push(relativePath);
    }
  }
  return missingPaths;
}
