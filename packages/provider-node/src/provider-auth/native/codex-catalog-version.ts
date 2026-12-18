import { release as osRelease } from "node:os";
import { posix, win32 } from "node:path";
import type { LocalIO } from "./local-io.js";

// 原因：ChatGPT 后端按 minimal_client_version 过滤目录（如 gpt-6.3-astra 要求 0.177.0），
// 且官方 Codex App 携带 0.177.0-alpha.2.1 等预发布号时以剥离后缀后的主版本号请求（client_version_to_whole）。
const floor = "0.177.0";
const SEMVER_WITH_OPTIONAL_PRERELEASE_RE =
  /^((?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2})(?:-(?:0|[1-9]\d*|[0-9A-Za-z-]+)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]+))*)?$/u;

function compatible(version: unknown): string | undefined {
  if (typeof version !== "string") return;
  const match = SEMVER_WITH_OPTIONAL_PRERELEASE_RE.exec(version.trim());
  if (!match) return;
  const core = match[1]!;
  const [major, minor, patch] = core.split(".").map(Number);
  return major! > 0 || minor! > 177 || (minor === 177 && patch! >= 0) ? core : floor;
}

const LINUX_OS_INFO_IDS: Readonly<Record<string, string>> = {
  almalinux: "AlmaLinux",
  alpaquita: "Alpaquita Linux",
  alpine: "Alpine Linux",
  altlinux: "ALT Linux",
  amzn: "Amazon Linux AMI",
  aosc: "AOSC OS",
  arch: "Arch Linux",
  archarm: "Arch Linux",
  artix: "Artix Linux",
  bluefin: "Bluefin",
  cachyos: "CachyOS Linux",
  centos: "CentOS",
  debian: "Debian",
  elementary: "Elementary OS",
  fedora: "Fedora",
  instantos: "instantOS",
  kali: "Kali Linux",
  "manjaro-arm": "Manjaro",
  linuxmint: "Linux Mint",
  mariner: "Mariner",
  nixos: "NixOS",
  nobara: "Nobara Linux",
  Uos: "UOS",
  opencloudos: "OpenCloudOS",
  openEuler: "EulerOS",
  ol: "Oracle Linux",
  opensuse: "openSUSE",
  "opensuse-leap": "openSUSE",
  "opensuse-microos": "openSUSE",
  "opensuse-tumbleweed": "openSUSE",
  pika: "PikaOS",
  rhel: "Red Hat Enterprise Linux",
  rocky: "Rocky Linux",
  sled: "SUSE Linux Enterprise Server",
  sles: "SUSE Linux Enterprise Server",
  sles_sap: "SUSE Linux Enterprise Server",
  ubuntu: "Ubuntu",
  ultramarine: "Ultramarine Linux",
  void: "Void Linux",
  zorin: "Zorin OS",
};

function formatOsInfoVersion(raw: string): string {
  const parts = raw.trim().split(".");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  if (parts.length > 3) return raw.trim();
  const normalized = ["0", "0", "0"];
  for (let i = 0; i < parts.length; i += 1) {
    if (!/^\d+$/u.test(parts[i]!)) return raw.trim();
    normalized[i] = String(Number(parts[i]));
  }
  return normalized.join(".");
}

function parseLinuxOsRelease(content: string): string {
  const readKey = (key: string): string => {
    for (const line of content.split(/\r?\n/u)) {
      if (line.startsWith(`${key}=`)) {
        return line
          .slice(key.length + 1)
          .trim()
          .replace(/^["']|["']$/gu, "");
      }
    }
    return "";
  };
  const id = readKey("ID");
  const name = LINUX_OS_INFO_IDS[id];
  if (!name) return "Linux Unknown";
  const versionId = readKey("VERSION_ID");
  return versionId ? `${name} ${formatOsInfoVersion(versionId)}` : `${name} Unknown`;
}

/** 按 Codex CLI (`os_info`) 语义异步构建跨平台 User-Agent，Linux 精确映射发行版与架构。 */
export async function codexUserAgent(
  version: string,
  io: LocalIO,
  signal?: AbortSignal,
): Promise<string> {
  const platform = io.platform;
  const rawArch = process.arch;
  const arch =
    rawArch === "x64"
      ? "x86_64"
      : rawArch === "arm64"
        ? platform === "linux"
          ? "aarch64"
          : "arm64"
        : rawArch;
  const term =
    platform === "darwin"
      ? "Apple_Terminal/455"
      : platform === "win32"
        ? "WindowsTerminal"
        : "xterm-256color";
  let system = "Linux Unknown";
  if (platform === "win32") {
    const ver = /\d+(?:\.\d+)+/u.exec(osRelease())?.[0];
    system = ver ? `Windows ${ver.split(".").slice(0, 3).join(".")}` : "Windows";
  } else if (platform === "darwin") {
    try {
      const out = await io.run(
        "/usr/bin/sw_vers",
        ["-productVersion"],
        signal ? AbortSignal.any([signal, AbortSignal.timeout(1500)]) : AbortSignal.timeout(1500),
      );
      const ver = /\d+(?:\.\d+)+/u.exec(out.trim())?.[0];
      system = ver ? `Mac OS ${formatOsInfoVersion(ver)}` : "Mac OS";
    } catch {
      system = "Mac OS";
    }
  } else {
    try {
      const content = await io.read("/etc/os-release");
      system = parseLinuxOsRelease(content);
    } catch {
      system = "Linux Unknown";
    }
  }
  return `codex_cli_rs/${version} (${system}; ${arch}) ${term}`;
}

export async function codexCatalogVersion(io: LocalIO, signal?: AbortSignal): Promise<string> {
  const windows = io.platform === "win32";
  const path = windows ? win32 : posix;
  const dirs = (io.environment.PATH ?? io.environment.Path ?? "").split(path.delimiter);
  const bounds = AbortSignal.timeout(2000);
  const bounded = signal ? AbortSignal.any([signal, bounds]) : bounds;
  for (const dir of new Set(dirs)) {
    signal?.throwIfAborted();
    if (bounds.aborted) break;
    if (!path.isAbsolute(dir)) continue;
    // 不从项目目录或包管理器注入的项目命令目录执行程序。显式路径也避免 Windows 搜索当前目录。
    const local = path.relative(process.cwd(), dir);
    if (
      (!path.isAbsolute(local) && local !== ".." && !local.startsWith(".." + path.sep)) ||
      (path.basename(dir) === ".bin" && path.basename(path.dirname(dir)) === "node_modules")
    )
      continue;
    const binary = path.join(dir, windows ? "codex.exe" : "codex");
    try {
      if (await io.isExecutable?.(binary)) {
        const output = await io.run(binary, ["--version"], bounded);
        const version = compatible(/^codex-cli (\S+)$/u.exec(output.trim())?.[1]);
        if (version) return version;
      }
    } catch {
      signal?.throwIfAborted();
    }
    // Windows npm 包装器不能经 shell 执行；读取同一安装前缀的包清单。
    const modules = windows
      ? path.join(dir, "node_modules")
      : path.resolve(dir, "../lib/node_modules");
    try {
      const pkg = JSON.parse(await io.read(path.join(modules, "@openai/codex/package.json")));
      const version = pkg?.name === "@openai/codex" && compatible(pkg.version);
      if (version) return version;
    } catch {
      /* 下一个 PATH 目录可能有完整安装。 */
    }
  }
  signal?.throwIfAborted();
  return floor;
}

export async function codexClientHeaders(io: LocalIO, signal?: AbortSignal): Promise<Headers> {
  const version = await codexCatalogVersion(io, signal);
  const userAgent = await codexUserAgent(version, io, signal);
  return new Headers({
    originator: "codex_cli_rs",
    version,
    "user-agent": userAgent,
    "OpenAI-Beta": "responses=experimental",
  });
}
