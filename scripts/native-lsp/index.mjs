import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, cp, lstat, mkdir, mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGunzip } from "node:zlib";
import { cachedFile, readNativeNotice, sha256 } from "./cache.mjs";
import { buildGopls } from "./gopls.mjs";
import { sourcesFor } from "./sources.mjs";

const run = promisify(execFile);

function requiredFiles({ id, entry, notices, include }) {
  const files = [entry, ...notices.map(({ name }) => name)];
  if (id === "gopls") files.push("LICENSE", "THIRD-PARTY-NOTICES.txt");
  if (include)
    files.push(`${include}/stddef.h`, `${include}/stdarg.h`, `${include}/module.modulemap`);
  return files.map((file) => `${id}/${file}`);
}

export function nativeRequiredFiles(target) {
  return sourcesFor(target).flatMap(requiredFiles);
}

async function unpack(archive, server, dest) {
  const { source, entry, folder, include } = server;
  if (source.endsWith(".gz") && !source.endsWith(".tar.gz")) {
    await pipeline(createReadStream(archive), createGunzip(), createWriteStream(join(dest, entry)));
    return;
  }
  const members = folder ? [`${folder}/${entry}`, `${folder}/${include}`] : [entry];
  const options = { cwd: dest, windowsHide: true };
  if (source.endsWith(".zip") && process.platform === "linux") {
    await run(
      "unzip",
      [
        "-q",
        archive,
        ...members.map((member) => (member.endsWith("/include") ? `${member}/*` : member)),
      ],
      options,
    );
  } else {
    // Git Bash 的 GNU tar 不能处理盘符和 ZIP。Windows 使用自带的 libarchive。
    const tar =
      process.platform === "win32" ? join(process.env.SystemRoot, "System32/tar.exe") : "tar";
    await run(tar, ["-xf", archive, ...members], options);
  }
  if (folder) {
    for (const dir of ["bin", "lib"]) await rename(join(dest, folder, dir), join(dest, dir));
    await rm(join(dest, folder), { recursive: true });
  }
}

// 不执行交叉编译产物。macOS 的官方 clangd 是包含两种 CPU 的 Universal Mach-O。
function matchesTarget(header, target) {
  const [platform, arch] = target.split("-");
  const arm = arch === "arm64";
  if (platform === "win32") {
    const pe = header.readUInt32LE(0x3c);
    return (
      header.toString("ascii", 0, 2) === "MZ" &&
      header.toString("ascii", pe, pe + 4) === "PE\0\0" &&
      header.readUInt16LE(pe + 4) === (arm ? 0xaa64 : 0x8664)
    );
  }
  if (platform === "linux") {
    return (
      header.toString("ascii", 0, 6) === "\x7fELF\x02\x01" &&
      header.readUInt16LE(18) === (arm ? 183 : 62)
    );
  }
  const cpu = arm ? 0x0100000c : 0x01000007;
  if (header.readUInt32BE(0) === 0xcafebabe) {
    for (let i = 0; i < header.readUInt32BE(4); i++) {
      if (header.readUInt32BE(8 + 20 * i) === cpu) return true;
    }
    return false;
  }
  return header.readUInt32LE(0) === 0xfeedfacf && header.readUInt32LE(4) === cpu;
}

async function stage(server, target, work, cache, offline) {
  const { id, entry, version, source, license, notices } = server;
  const dest = join(work, id);
  await mkdir(dest);
  if (id === "gopls") {
    await buildGopls(server, target, dest, cache, offline, join(work, "go-src"));
  } else {
    await unpack(await cachedFile(cache, server, offline), server, dest);
    for (const notice of notices) {
      await writeFile(join(dest, notice.name), await readNativeNotice(notice));
    }
  }
  for (const path of requiredFiles(server)) {
    const file = await lstat(join(work, path));
    if (!file.isFile() || !file.size) throw new Error(`Invalid native LSP file: ${path}`);
  }
  const path = join(dest, entry);
  const binary = await open(path);
  try {
    const { buffer } = await binary.read({ length: 4096 });
    if (!matchesTarget(buffer, target))
      throw new Error(`Wrong executable architecture for ${target}: ${path}`);
  } finally {
    await binary.close();
  }
  if (!target.startsWith("win32-")) await chmod(path, 0o755);
  return { id, version, source, license, sha256: await sha256(path) };
}

export async function stageNativeServers(root, target) {
  const servers = sourcesFor(target);
  const cache = process.env.LCODE_NATIVE_LSP_CACHE || join(homedir(), ".cache/lcode/native-lsp");
  if (!isAbsolute(root) || !isAbsolute(cache))
    throw new Error("Native LSP root and cache must be absolute paths");
  const offline = process.env.LCODE_NATIVE_LSP_OFFLINE === "1";
  await mkdir(cache, { recursive: true });
  const work = await mkdtemp(join(cache, "stage-"));
  try {
    // 临时目录由这一轮独占；清理前等待全部下载、解压和构建进程退出。
    const results = await Promise.allSettled(
      servers.map((server) => stage(server, target, work, cache, offline)),
    );
    const failures = results.flatMap((result, i) =>
      result.status === "rejected" ? [`${servers[i].id}: ${result.reason.message}`] : [],
    );
    if (failures.length) throw new Error(`Native LSP ${target} (${cache}): ${failures.join("\n")}`);
    for (const { id } of servers) {
      await rm(join(root, id), { recursive: true, force: true, maxRetries: 5 });
      await cp(join(work, id), join(root, id), { recursive: true });
    }
    return results.map(({ value }) => value);
  } finally {
    await rm(work, { force: true, recursive: true, maxRetries: 5 });
  }
}
