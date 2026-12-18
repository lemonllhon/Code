import childProcess from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, constants } from "node:fs";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createGunzip } from "node:zlib";
import {
  acquireManagedAgyLock,
  releaseManagedAgyLocks as releaseLocks,
} from "./agy-cli-install-lock.mjs";

const MANIFESTS =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/";
const MAX_DOWNLOAD = 512 * 1024 * 1024;
const MAX_EXTRACT = 768 * 1024 * 1024;

function failure(code, message, cause) {
  return Object.assign(new Error(code, { cause: new Error(message, { cause }) }), { code });
}

function check(signal) {
  signal?.throwIfAborted();
}

export function agyPlatform(os = process.platform, arch = process.arch, musl) {
  const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : null;
  if (!cpu) return null;
  if (os === "win32") return `windows_${cpu}`;
  if (os === "darwin") return `darwin_${cpu}`;
  if (os !== "linux") return null;
  const isMusl = musl ?? !process.report?.getReport()?.header?.glibcVersionRuntime;
  return `linux_${cpu}${isMusl ? "_musl" : ""}`;
}

export function managedAgyPath(env = process.env, home = homedir(), os = process.platform) {
  if (os === "win32")
    return path.win32.join(
      env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local"),
      "lcode-antigravity-cli",
      "agy.exe",
    );
  const data =
    env.XDG_DATA_HOME && path.posix.isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : path.posix.join(home, ".local", "share");
  return path.posix.join(data, "lcode-antigravity-cli", "agy");
}

async function executable(bin) {
  try {
    if (!(await fs.stat(bin)).isFile()) return false;
    await fs.access(bin, constants.X_OK);
    return true;
  } catch (error) {
    if (["ENOENT", "EACCES", "EPERM"].includes(error?.code)) return false;
    throw error;
  }
}

export async function releaseManagedAgyLocks(options) {
  return releaseLocks({ ...options, bin: options?.bin || managedAgyPath() });
}

function secureURL(value, base) {
  const url = new URL(value, base);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Antigravity CLI downloads require HTTPS");
  return url.href;
}

async function response(url, signal, fetcher) {
  check(signal);
  const result = await fetcher(secureURL(url), { signal, redirect: "error" });
  if (!result.ok || !result.body) {
    await result.body?.cancel();
    throw new Error(`Antigravity CLI download answered HTTP ${result.status}`);
  }
  return result;
}

async function manifest(platform, signal, ports) {
  try {
    const result = await response(
      MANIFESTS + platform + ".json",
      signal,
      ports.fetch || globalThis.fetch,
    );
    const chunks = [];
    let size = 0;
    for await (const chunk of result.body) {
      check(signal);
      size += chunk.length;
      if (size > (ports.maxManifestBytes ?? 64 * 1024))
        throw new Error("Antigravity CLI manifest exceeds its size limit");
      chunks.push(Buffer.from(chunk));
    }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (
      !/^[a-f\d]{128}$/i.test(data.sha512) ||
      typeof data.version !== "string" ||
      !data.version.trim() ||
      data.version.length > 100
    )
      throw new Error("Antigravity CLI manifest is invalid");
    return { url: secureURL(data.url), sha512: data.sha512.toLowerCase() };
  } catch (error) {
    check(signal);
    throw failure(
      "OAUTH_AGY_DOWNLOAD_FAILED",
      "Unable to read the official Antigravity CLI release manifest",
      error,
    );
  }
}

async function write(handle, chunk) {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
    if (!bytesWritten) throw new Error("Antigravity CLI staging write made no progress");
    offset += bytesWritten;
  }
}

async function download(url, file, signal, ports) {
  const hash = createHash("sha512");
  let handle;
  try {
    const result = await response(url, signal, ports.fetch || globalThis.fetch);
    handle = await fs.open(file, "wx", 0o600);
    let size = 0;
    for await (const chunk of result.body) {
      check(signal);
      size += chunk.length;
      if (size > (ports.maxDownloadBytes ?? MAX_DOWNLOAD))
        throw new Error("Antigravity CLI download exceeds its size limit");
      hash.update(chunk);
      await write(handle, chunk);
    }
    check(signal);
    return hash.digest("hex");
  } catch (error) {
    check(signal);
    throw failure("OAUTH_AGY_DOWNLOAD_FAILED", "Unable to download Antigravity CLI", error);
  } finally {
    await handle?.close();
  }
}

async function extract(archive, staged, signal, limit) {
  const source = createReadStream(archive);
  const unzip = createGunzip();
  source.on("error", (error) => unzip.destroy(error));
  source.pipe(unzip);
  const abort = () => {
    source.destroy(signal.reason);
    unzip.destroy(signal.reason);
  };
  signal?.addEventListener("abort", abort, { once: true });
  const iterator = unzip[Symbol.asyncIterator]();
  let buffered = Buffer.alloc(0);
  let total = 0;
  let output;
  const read = async (size, consume) => {
    while (size > 0) {
      check(signal);
      if (!buffered.length) {
        const next = await iterator.next();
        if (next.done) throw new Error("Antigravity CLI archive is cut short");
        buffered = next.value;
        total += buffered.length;
        if (total > limit)
          throw new Error("Antigravity CLI archive exceeds its unpacked size limit");
      }
      const length = Math.min(size, buffered.length);
      await consume(buffered.subarray(0, length));
      buffered = buffered.subarray(length);
      size -= length;
    }
  };
  const block = async (size) => {
    const chunks = [];
    await read(size, (chunk) => {
      chunks.push(chunk);
    });
    return Buffer.concat(chunks);
  };
  try {
    let extendedName = "";
    for (;;) {
      const header = await block(512);
      if (header.every((byte) => byte === 0))
        throw new Error("Antigravity CLI archive has no antigravity executable");
      const field = (start, end) =>
        header.subarray(start, end).toString("utf8").replace(/\0.*$/s, "");
      const sizeField = field(124, 136).trim();
      if (!/^[0-7]+$/.test(sizeField))
        throw new Error("Antigravity CLI archive has an invalid member size");
      const size = parseInt(sizeField, 8);
      if (!Number.isSafeInteger(size) || size > limit)
        throw new Error("Antigravity CLI archive member exceeds its size limit");
      const expected = parseInt(field(148, 156).trim(), 8);
      const actual = header.reduce(
        (sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte),
        0,
      );
      if (expected !== actual)
        throw new Error("Antigravity CLI archive header checksum is invalid");
      const type = field(156, 157);
      let name = extendedName || field(0, 100);
      if (!extendedName && field(345, 500)) name = field(345, 500) + "/" + name;
      extendedName = "";
      if (type === "L" || type === "x") {
        if (size > 1024 * 1024)
          throw new Error("Antigravity CLI archive metadata exceeds its size limit");
        const data = (await block(size)).toString("utf8");
        if (type === "L") extendedName = data.replace(/\0.*$/s, "");
        else {
          const match = /(?:^|\n)\d+ path=([^\n]+)\n/.exec(data);
          if (match) extendedName = match[1];
        }
      } else if (name.replace(/^\.\//, "") === "antigravity" && ["", "0", "7"].includes(type)) {
        output = await fs.open(staged, "wx", 0o700);
        await read(size, (chunk) => write(output, chunk));
        check(signal);
        return;
      } else await read(size, () => {});
      await read((512 - (size % 512)) % 512, () => {});
    }
  } finally {
    signal?.removeEventListener("abort", abort);
    source.destroy();
    unzip.destroy();
    await output?.close();
  }
}

async function probe(bin, signal, ports) {
  check(signal);
  if (ports.probe) {
    await ports.probe(bin, signal);
    check(signal);
    return;
  }
  await new Promise((resolve, reject) => {
    const child = childProcess.spawn(bin, ports.probeArgs || ["--version"], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    });
    let output = "";
    let problem;
    const terminate = (error) => {
      problem ||= error;
      child.kill("SIGKILL");
    };
    const canceled = () => terminate(signal.reason);
    const timer = setTimeout(
      () => terminate(new Error("Antigravity CLI version probe timed out")),
      ports.probeTimeoutMs ?? 30_000,
    );
    signal?.addEventListener("abort", canceled, { once: true });
    const receive = (chunk) => {
      if (problem) return;
      if (output.length + chunk.length > 64 * 1024)
        terminate(new Error("Antigravity CLI version probe output exceeds its limit"));
      else output += chunk;
    };
    child.stdout.on("data", receive);
    child.stderr.on("data", receive);
    child.on("error", (error) => {
      problem ||= error;
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", canceled);
      if (signal?.aborted) reject(signal.reason);
      else if (problem || code !== 0 || !output.trim())
        reject(problem || new Error("Antigravity CLI version probe failed"));
      else resolve();
    });
    ports.onProbeSpawn?.(child);
    if (signal?.aborted) canceled();
  });
}

const TRANSIENT_RENAME_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
async function renameWithRetry(from, to, signal, rename, retries = 8, delayMs = 150) {
  for (let i = 0; ; i++) {
    check(signal);
    try {
      return await rename(from, to);
    } catch (error) {
      if (i >= retries || !TRANSIENT_RENAME_CODES.has(error?.code)) throw error;
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs * (i + 1)));
    }
  }
}
async function publish(staged, bin, windows, signal, rename, tag, retries, delayMs) {
  const old = path.join(path.dirname(bin), `.old-${tag}.exe`);
  let moved = false;
  let published = false;
  try {
    check(signal);
    if (windows) {
      try {
        await renameWithRetry(bin, old, signal, rename, retries, delayMs);
        moved = true;
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    check(signal);
    await renameWithRetry(staged, bin, signal, rename, retries, delayMs);
    published = true;
    check(signal);
  } catch (error) {
    // Windows 运行中的 exe 先移到同目录；发布失败须恢复旧副本，回滚仍锁则保留 .old 备份。
    if (published) await fs.rm(bin, { force: true }).catch(() => {});
    if (moved)
      await renameWithRetry(old, bin, undefined, rename, retries, delayMs)
        .then(() => {
          moved = false;
        })
        .catch(() => {});
    throw error;
  }
  if (moved) await fs.rm(old, { force: true }).catch(() => {});
}

/** Internal Host adapter only: _test ports are never accepted from renderer commands. */
export async function ensureManagedAgy({
  bin = managedAgyPath(),
  platform = agyPlatform(),
  signal,
  _test: ports = {},
} = {}) {
  check(signal);
  if (
    !/^(?:windows|darwin)_(?:amd64|arm64)$|^linux_(?:amd64|arm64)(?:_musl)?$/.test(platform || "")
  )
    throw failure(
      "OAUTH_AGY_PLATFORM_UNSUPPORTED",
      "Antigravity CLI has no official build for this operating system and architecture",
    );
  let release;
  const tag = randomUUID();
  const payload = path.join(path.dirname(bin), `.agy-download-${tag}`);
  const windows = platform.startsWith("windows_");
  const staged = path.join(path.dirname(bin), `.agy-stage-${tag}${windows ? ".exe" : ""}`);
  try {
    if (await executable(bin)) return bin;
    await fs.mkdir(path.dirname(bin), { recursive: true, mode: 0o700 });
    release = await acquireManagedAgyLock(bin, signal, ports.lockPollMs ?? 100, tag);
    check(signal);
    if (await executable(bin)) return bin;
    const version = await manifest(platform, signal, ports);
    if ((await download(version.url, payload, signal, ports)) !== version.sha512)
      throw failure(
        "OAUTH_AGY_CHECKSUM_FAILED",
        "Antigravity CLI download does not match the official SHA-512 checksum",
      );
    if (windows) await fs.rename(payload, staged);
    else {
      await extract(payload, staged, signal, ports.maxExtractBytes ?? MAX_EXTRACT);
      await fs.chmod(staged, 0o700);
    }
    await probe(staged, signal, ports);
    check(signal);
    await publish(
      staged,
      bin,
      windows,
      signal,
      ports.rename || fs.rename,
      tag,
      ports.renameRetries ?? 8,
      ports.renameDelayMs ?? 150,
    );
    return bin;
  } catch (error) {
    check(signal);
    if (error?.code?.startsWith("OAUTH_AGY_")) throw error;
    throw failure(
      "OAUTH_AGY_INSTALL_FAILED",
      "Unable to prepare Antigravity CLI on this Host",
      error,
    );
  } finally {
    try {
      await fs.rm(payload, { force: true });
      await fs.rm(staged, { force: true });
    } finally {
      await release?.();
    }
  }
}
