import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { directoryExists, fileExists } from "./helpers.js";
import type { MarketplaceSource } from "./marketplace-types.js";

function stripWrappingQuotes(input: string): string {
  const trimmed = input.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseGitHubWebUrl(
  parsed: URL,
  explicitRef?: string,
): MarketplaceSource | null {
  if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") {
    return null;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  const owner = segments[0]!;
  const repo = segments[1]!.replace(/\.git$/u, "");
  if (!owner || !repo) return null;

  // 修复依据：直接粘贴 `https://github.com/owner/repo/`（带尾斜杠）或 `/tree/<ref>/<path>` /
  // `/blob/<ref>/<file>` 时，旧实现无脑拼接 `.git` 生成 `.../repo/.git` 或 `.../tree/main.git`，导致
  // Archive 与 git clone 全部失败。这里按 GitHub 路径结构规范化为 git/github source。
  if (segments.length === 2) {
    const gitUrl = `https://github.com/${owner}/${repo}.git`;
    return explicitRef ? { source: "git", url: gitUrl, ref: explicitRef } : { source: "git", url: gitUrl };
  }
  const mode = segments[2];
  if ((mode === "tree" || mode === "blob") && segments.length >= 4) {
    const ref = decodeURIComponent(segments[3]!);
    const subPath = segments.slice(4).map(decodeURIComponent).join("/");
    return {
      source: "github",
      repo: `${owner}/${repo}`,
      ...(ref ? { ref } : explicitRef ? { ref: explicitRef } : {}),
      ...(subPath ? { path: subPath } : {}),
    };
  }
  return null;
}

export async function parseMarketplaceSourceInput(input: string): Promise<MarketplaceSource> {
  const trimmed = stripWrappingQuotes(input);
  if (trimmed.length === 0) {
    throw new Error("Marketplace source is empty");
  }

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const { url, ref } = splitRef(trimmed);
    const normalizedUrl = url.replace(/\/+$/u, "");
    if (normalizedUrl.endsWith(".git") || normalizedUrl.includes("/_git/")) {
      return ref ? { source: "git", url: normalizedUrl, ref } : { source: "git", url: normalizedUrl };
    }
    const parsed = tryParseUrl(url);
    if (parsed) {
      const githubSource = parseGitHubWebUrl(parsed, ref);
      if (githubSource) return githubSource;
    }
    return { source: "url", url };
  }

  if (isGitSshUrl(trimmed)) {
    const { url, ref } = splitRef(trimmed);
    return ref ? { source: "git", url, ref } : { source: "git", url };
  }

  const resolved = resolvePathInput(trimmed);
  if (resolved) {
    if (!existsSync(resolved))
      throw new Error(`Marketplace source path does not exist: ${resolved}`);
    if (fileExists(resolved)) {
      if (!resolved.endsWith(".json")) {
        throw new Error(`Marketplace file must be a .json file: ${resolved}`);
      }
      return { source: "file", path: resolved };
    }
    if (directoryExists(resolved)) return { source: "directory", path: resolved };
    throw new Error(`Marketplace source path is not a file or directory: ${resolved}`);
  }

  if (trimmed.includes("/") && !trimmed.includes(":")) {
    const { url: repo, ref } = splitGitHubShorthand(trimmed);
    return ref ? { source: "github", repo, ref } : { source: "github", repo };
  }

  throw new Error(`Unsupported marketplace source: ${input}`);
}

export function defaultMarketplaceSourceFromString(source: string): MarketplaceSource {
  const trimmed = source.trim();
  if (trimmed === "builtin") return { source: "builtin" };
  if (/^[^/]+\/[^/]+(?:[#@].+)?$/u.test(trimmed) && !trimmed.includes(":")) {
    const { ref, url } = splitGitHubShorthand(trimmed);
    return ref ? { source: "github", repo: url, ref } : { source: "github", repo: url };
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return { source: "url", url: trimmed };
  }
  return { source: "url", url: trimmed };
}

export function resolvePathInput(input: string): string | null {
  if (
    input.startsWith("./") ||
    input.startsWith("../") ||
    input.startsWith("/") ||
    input.startsWith("~") ||
    /^[a-zA-Z]:[/\\]/.test(input)
  ) {
    if (input.startsWith("~")) {
      // 修复依据：Windows 上 process.env.HOME 通常未定义，旧实现 join("", ...) 导致 `~` 被误当相对路径。
      const home = process.env.HOME?.trim() || process.env.USERPROFILE?.trim() || homedir();
      return join(home, input.slice(1).replace(/^[/\\]+/u, ""));
    }
    return resolve(input);
  }
  return null;
}

export function splitRef(input: string): { ref?: string; url: string } {
  const index = input.lastIndexOf("#");
  if (index < 0) return { url: input };
  return { url: input.slice(0, index), ref: input.slice(index + 1) };
}

export function splitGitHubShorthand(input: string): { ref?: string; url: string } {
  const hash = input.lastIndexOf("#");
  const at = input.lastIndexOf("@");
  const index = Math.max(hash, at);
  if (index <= 0) return { url: input };
  return { url: input.slice(0, index), ref: input.slice(index + 1) };
}

export function isGitSshUrl(input: string): boolean {
  return /^[a-zA-Z0-9._-]+@[^:]+:.+/.test(input);
}

export function tryParseUrl(input: string): URL | null {
  try {
    return new URL(input);
  } catch {
    return null;
  }
}
