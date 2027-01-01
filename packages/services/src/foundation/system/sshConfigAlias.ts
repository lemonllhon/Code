/* eslint-disable max-lines -- SSH config alias 解析链路包含扫描、回退和受控执行，暂集中在同一文件。 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { glob, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import type { SSHConfigAliasOption } from "@lcode/shared";

const CACHE_TTL_MS = 30_000;
const MAX_ALIAS_COUNT = 200;
const SSH_G_TIMEOUT_MS = 1_500;
const SSH_G_CONCURRENCY = 3;
const MAX_INCLUDE_DEPTH = 8;

interface ParsedDirective {
  key: string;
  value: string;
}

interface ParsedBlock {
  patterns: string[];
  directives: ParsedDirective[];
  source: string;
  fromHostDirective: boolean;
}

interface AliasMeta {
  alias: string;
  source: string;
}

let aliasCache: {
  expiresAt: number;
  options: SSHConfigAliasOption[];
} | null = null;

function cloneAliasOptions(options: SSHConfigAliasOption[]): SSHConfigAliasOption[] {
  return options.map((option) => ({ ...option }));
}

function isConnectableAliasPattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return false;
  }

  if (trimmed === "*" || trimmed.startsWith("!") || trimmed.startsWith("-")) {
    return false;
  }

  return !/[?*[\\\]]/.test(trimmed);
}

function stripInlineComment(line: string): string {
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line.charAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "#") {
      return line.slice(0, i);
    }
  }

  return line;
}

function splitSshTokens(line: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < line.length; i += 1) {
    const char = line.charAt(i);
    if (quote) {
      if (char === "\\") {
        const nextChar = line.charAt(i + 1);
        if (!nextChar) {
          current += "\\";
          continue;
        }
        if (nextChar === quote || nextChar === "\\") {
          current += nextChar;
          i += 1;
          continue;
        }
        current += "\\";
        continue;
      }

      if (char === quote) {
        quote = null;
        continue;
      }

      current += char;
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    if (char === "\\") {
      const nextChar = line.charAt(i + 1);
      if (!nextChar) {
        current += "\\";
        continue;
      }
      if (
        /\s/.test(nextChar) ||
        nextChar === "\\" ||
        nextChar === "'" ||
        nextChar === '"' ||
        nextChar === "#"
      ) {
        current += nextChar;
        i += 1;
        continue;
      }
      // SSH config 在 Windows 下常见 `C:\Users\...` 这类路径。
      // 不能把任意 `\` 都当成转义前缀：反斜杠会被吞掉，私钥/Include 路径失效。
      // 这里仅在“确实用于转义分隔符/引号”时解义，其余场景保留字面反斜杠。
      current += "\\";
      continue;
    }

    current += char;
  }

  if (current.length > 0) {
    tokens.push(current);
  }

  return tokens;
}

// #54 只把标准命令识别为表单选项。程序位置由 Host 独立解析，不传递配置中的路径、参数或凭据。
function isCloudflareAccessCommand(tokens: string[]): boolean {
  const [program, access, ssh, flag, host] = tokens;
  if (!program || access !== "access" || ssh !== "ssh") return false;
  if (!/^(?:(?:[a-z]:[\\/]|\/)(?:.*[\\/])?)?cloudflared(?:\.exe)?$/i.test(program)) return false;
  return (
    (tokens.length === 5 && flag === "--hostname" && host === "%h") ||
    (tokens.length === 4 && flag === "--hostname=%h")
  );
}

function hasGlobPattern(value: string): boolean {
  // Windows 绝对路径天然包含 `\`，但这不代表 Include 是 glob。
  // 这里只识别 SSH Include 真正的 glob 元字符：`* ? [ ]`。
  return /[*?[\]]/.test(value);
}

function expandHomeToken(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return trimmed;
  }

  const home = homedir();
  const withHomeVariable = trimmed.replace(/^%d(?=$|[\\/])/, home);
  if (withHomeVariable === "~") {
    return home;
  }
  if (withHomeVariable.startsWith("~/") || withHomeVariable.startsWith("~\\")) {
    return join(home, withHomeVariable.slice(2));
  }
  return withHomeVariable;
}

async function resolveIncludeTargets(includeTokens: string[], baseDir: string): Promise<string[]> {
  const results: string[] = [];
  const visited = new Set<string>();

  for (const token of includeTokens) {
    const expanded = expandHomeToken(token);
    if (!expanded) {
      continue;
    }

    const absolutePattern = isAbsolute(expanded) ? expanded : resolve(baseDir, expanded);

    if (!hasGlobPattern(absolutePattern)) {
      if (existsSync(absolutePattern) && !visited.has(absolutePattern)) {
        visited.add(absolutePattern);
        results.push(absolutePattern);
      }
      continue;
    }

    try {
      for await (const match of glob(absolutePattern)) {
        const resolvedMatch = resolve(match);
        if (visited.has(resolvedMatch)) {
          continue;
        }
        visited.add(resolvedMatch);
        results.push(resolvedMatch);
      }
    } catch {
      // include 展开失败时按空集合处理，避免单个坏配置阻塞整体加载。
    }
  }

  return results;
}

async function parseConfigBlocks(
  configPath: string,
  visited: Set<string>,
  depth: number,
): Promise<ParsedBlock[]> {
  const normalizedPath = resolve(configPath);
  if (visited.has(normalizedPath) || depth > MAX_INCLUDE_DEPTH) {
    return [];
  }
  visited.add(normalizedPath);

  let content = "";
  try {
    content = await readFile(normalizedPath, "utf8");
  } catch {
    return [];
  }

  const blocks: ParsedBlock[] = [];
  let currentBlock: ParsedBlock = {
    patterns: ["*"],
    directives: [],
    source: normalizedPath,
    fromHostDirective: false,
  };
  blocks.push(currentBlock);

  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const stripped = stripInlineComment(line).trim();
    if (!stripped) {
      continue;
    }

    const tokens = splitSshTokens(stripped.replace(/^(\w+)\s*=\s*/, "$1 "));
    const rawKey = tokens[0];
    if (!rawKey) {
      continue;
    }
    const key = rawKey.toLowerCase();
    if (key === "include") {
      const includeTokens = tokens.slice(1);
      const includePaths = await resolveIncludeTargets(includeTokens, dirname(normalizedPath));
      for (const includePath of includePaths) {
        const includeBlocks = await parseConfigBlocks(includePath, visited, depth + 1);
        blocks.push(...includeBlocks);
      }
      continue;
    }

    if (key === "host" || key === "match") {
      // 静态扫描不求值 Match（可能依赖运行时条件），也不能把它的代理误归到上一个 Host。
      currentBlock = {
        patterns: key === "host" ? tokens.slice(1) : [],
        directives: [],
        source: normalizedPath,
        fromHostDirective: key === "host",
      };
      blocks.push(currentBlock);
      continue;
    }

    if (tokens.length < 2) {
      continue;
    }

    const args = tokens.slice(1);
    currentBlock.directives.push({
      key,
      value:
        key === "proxycommand"
          ? isCloudflareAccessCommand(args)
            ? "cloudflare-access"
            : ""
          : args.join(" "),
    });
  }

  return blocks;
}

function buildAliasMetas(blocks: ParsedBlock[]): AliasMeta[] {
  const aliases: AliasMeta[] = [];
  const seenAliases = new Set<string>();

  for (const block of blocks) {
    if (!block.fromHostDirective || block.patterns.length !== 1) {
      continue;
    }

    const alias = block.patterns[0]?.trim();
    if (!alias || !isConnectableAliasPattern(alias) || seenAliases.has(alias)) {
      continue;
    }

    seenAliases.add(alias);
    aliases.push({
      alias,
      source: block.source,
    });

    if (aliases.length >= MAX_ALIAS_COUNT) {
      break;
    }
  }

  return aliases;
}

function matchHostPattern(pattern: string, alias: string): boolean {
  if (pattern === "*") {
    return true;
  }

  if (!/[*?]/.test(pattern)) {
    return pattern === alias;
  }

  const regexBody = Array.from(pattern, (char) => {
    if (char === "*") {
      return ".*";
    }
    if (char === "?") {
      return ".";
    }
    // Teleport 会生成 `Host *.teleport-*.example.com` 这类 SSH glob。
    // 特殊字符（含 `*`）必须先转义，否则会拼出 `^*...` 非法正则并让 alias 枚举整体失败。
    return char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }).join("");
  const regex = new RegExp(`^${regexBody}$`);
  return regex.test(alias);
}

function blockMatchesAlias(patterns: string[], alias: string): boolean {
  let matchedPositive = false;

  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim();
    if (!pattern) {
      continue;
    }

    if (pattern.startsWith("!")) {
      const negatePattern = pattern.slice(1);
      if (negatePattern && matchHostPattern(negatePattern, alias)) {
        return false;
      }
      continue;
    }

    if (matchHostPattern(pattern, alias)) {
      matchedPositive = true;
    }
  }

  return matchedPositive;
}

function toValidPort(rawPort: string): number | undefined {
  const parsedPort = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65_535) {
    return undefined;
  }
  return parsedPort;
}

function normalizeIdentityPath(rawValue: string): string | undefined {
  const expanded = expandHomeToken(rawValue).trim();
  return expanded.length > 0 ? expanded : undefined;
}

function buildFallbackOptions(
  blocks: ParsedBlock[],
  aliasMetas: AliasMeta[],
): SSHConfigAliasOption[] {
  return aliasMetas.map((meta) => {
    let host: string | undefined;
    let port: number | undefined;
    let username: string | undefined;
    let privateKeyPath: string | undefined;
    let cloudflareAccess: boolean | undefined;

    for (const block of blocks) {
      if (!blockMatchesAlias(block.patterns, meta.alias)) {
        continue;
      }

      for (const directive of block.directives) {
        switch (directive.key) {
          case "proxyjump":
          case "proxycommand":
            // OpenSSH 优先使用第一个匹配的代理声明，包括显式禁用的 none。
            cloudflareAccess ??=
              directive.key === "proxycommand" && directive.value === "cloudflare-access";
            break;
          case "hostname":
            if (!host) {
              const normalizedHost = directive.value.trim();
              host = normalizedHost.length > 0 ? normalizedHost : undefined;
            }
            break;
          case "port":
            if (port == null) {
              port = toValidPort(directive.value.trim());
            }
            break;
          case "user":
            if (!username) {
              const normalizedUser = directive.value.trim();
              username = normalizedUser.length > 0 ? normalizedUser : undefined;
            }
            break;
          case "identityfile":
            if (!privateKeyPath) {
              privateKeyPath = normalizeIdentityPath(directive.value);
            }
            break;
          default:
            break;
        }
      }
    }

    return {
      alias: meta.alias,
      ...(cloudflareAccess ? { cloudflareAccess: true as const } : {}),
      host: host ?? meta.alias,
      port,
      username,
      privateKeyPath,
      source: meta.source,
    };
  });
}

function findExecutableFromPath(binaryName: string): string | null {
  const rawPath = process.env["PATH"];
  if (!rawPath) {
    return null;
  }

  for (const entry of rawPath.split(delimiter)) {
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    const fullPath = join(trimmed, binaryName);
    if (existsSync(fullPath)) {
      return fullPath;
    }
  }

  return null;
}

function resolveSshExecutablePath(): string | null {
  if (process.platform !== "win32") {
    return findExecutableFromPath("ssh");
  }

  const fromPath = findExecutableFromPath("ssh.exe");
  if (fromPath) {
    return fromPath;
  }

  const windowsDir = process.env["WINDIR"]?.trim() || "C:\\Windows";
  const programFiles = process.env["ProgramFiles"]?.trim() || "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";

  const candidates = [
    join(windowsDir, "System32", "OpenSSH", "ssh.exe"),
    join(programFiles, "OpenSSH", "ssh.exe"),
    join(programFiles, "Git", "usr", "bin", "ssh.exe"),
    join(programFilesX86, "Git", "usr", "bin", "ssh.exe"),
  ];

  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

async function runSshConfigQuery(params: {
  sshExecutablePath: string;
  configPath: string;
  alias: string;
}): Promise<string | null> {
  const { sshExecutablePath, configPath, alias } = params;
  return await new Promise((resolvePromise) => {
    let finished = false;
    let stdout = "";

    const child = spawn(sshExecutablePath, ["-G", "-F", configPath, "-o", "BatchMode=yes", alias], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      env: {
        ...process.env,
        SSH_ASKPASS_REQUIRE: "never",
        SSH_ASKPASS: "",
        DISPLAY: "",
      },
    });

    const timeoutId = setTimeout(() => {
      if (finished) {
        return;
      }
      finished = true;
      child.kill();
      resolvePromise(null);
    }, SSH_G_TIMEOUT_MS);

    child.stdout.on("data", (chunk: Buffer | string) => {
      if (finished) {
        return;
      }
      stdout += chunk.toString();
      if (stdout.length > 128_000) {
        stdout = stdout.slice(0, 128_000);
      }
    });

    child.on("error", () => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timeoutId);
      resolvePromise(null);
    });

    child.on("close", (code) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timeoutId);
      resolvePromise(code === 0 ? stdout : null);
    });
  });
}

function parseSshGOutput(output: string): Omit<SSHConfigAliasOption, "alias"> {
  let cloudflareAccess = false;
  let host: string | undefined;
  let port: number | undefined;
  let username: string | undefined;

  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    const match = /^(\S+)\s+(.*)$/.exec(trimmed);
    if (!match) {
      continue;
    }

    const rawKey = match[1];
    const rawValue = match[2];
    if (!rawKey || rawValue == null) {
      continue;
    }
    const key = rawKey.toLowerCase();
    const value = rawValue.trim();
    switch (key) {
      case "proxycommand":
        cloudflareAccess = isCloudflareAccessCommand(splitSshTokens(value));
        break;
      case "hostname":
        if (!host && value.length > 0) {
          host = value;
        }
        break;
      case "port":
        if (port == null) {
          port = toValidPort(value);
        }
        break;
      case "user":
        if (!username && value.length > 0) {
          username = value;
        }
        break;
      default:
        break;
    }
  }

  return {
    ...(cloudflareAccess ? { cloudflareAccess: true } : {}),
    host,
    port,
    username,
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const safeConcurrency = Math.max(1, Math.min(concurrency, items.length));
  const results = Array.from({ length: items.length }) as R[];
  const entries = items.map((item, index) => ({ item, index }));
  let cursor = 0;

  async function worker(): Promise<void> {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= entries.length) {
        return;
      }
      const entry = entries[index];
      if (!entry) {
        continue;
      }
      results[entry.index] = await mapper(entry.item, entry.index);
    }
  }

  await Promise.all(
    Array.from({ length: safeConcurrency }, async () => {
      await worker();
    }),
  );

  return results;
}

/** 系统 ssh -G 可用时以其生效配置为准。静态扫描也负责列出可选别名及用户显式指定的私钥。 */
export async function readSshConfigAliases(
  configPath: string,
  query?: (alias: string) => Promise<string | null>,
): Promise<SSHConfigAliasOption[]> {
  const blocks = await parseConfigBlocks(configPath, new Set<string>(), 0);
  const fallback = buildFallbackOptions(blocks, buildAliasMetas(blocks));
  if (!query) return fallback;
  return mapWithConcurrency(fallback, SSH_G_CONCURRENCY, async (option) => {
    const output = await query(option.alias);
    if (!output) return option;
    const parsed = parseSshGOutput(output);
    // ssh -G 会列出默认 identityfile；只信任静态扫描得到的显式私钥，避免误判密码登录。
    return {
      alias: option.alias,
      ...(parsed.cloudflareAccess ? { cloudflareAccess: true as const } : {}),
      host: parsed.host ?? option.host,
      port: parsed.port ?? option.port,
      username: parsed.username ?? option.username,
      privateKeyPath: option.privateKeyPath,
      source: option.source,
    };
  });
}

export async function listSSHConfigAliasesFromLocalConfig(): Promise<SSHConfigAliasOption[]> {
  const now = Date.now();
  if (aliasCache && aliasCache.expiresAt > now) return cloneAliasOptions(aliasCache.options);
  const configPath = join(homedir(), ".ssh", "config");
  const sshExecutablePath = resolveSshExecutablePath();
  const options = await readSshConfigAliases(
    configPath,
    sshExecutablePath
      ? (alias) => runSshConfigQuery({ sshExecutablePath, configPath, alias })
      : undefined,
  );
  aliasCache = { expiresAt: now + CACHE_TTL_MS, options };
  return cloneAliasOptions(options);
}
