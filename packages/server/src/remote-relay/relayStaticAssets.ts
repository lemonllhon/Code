/* 自建远控网关多版本前端静态资源托管器：支持零断连热切换与 N-1 /assets/* 内容哈希分块回退防 404。 */
import { createReadStream } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".bcmap": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
};

const FALLBACK_RELAY_ROOT_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>LCode Remote Relay</title>
  <style>
    :root { color-scheme: dark light; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #111315; color: #eceff1; padding: 24px; }
    .card { max-width: 440px; width: 100%; border: 1px solid #282c30; border-radius: 12px; background: #171a1d; padding: 24px; box-sizing: border-box; }
    .badge { display: inline-block; font-size: 12px; padding: 3px 8px; border-radius: 999px; background: rgba(46, 160, 67, 0.16); color: #56d364; margin-bottom: 12px; }
    h1 { font-size: 18px; margin: 0 0 8px; font-weight: 600; }
    p { font-size: 14px; line-height: 1.6; color: #9ea7b0; margin: 0; }
  </style>
</head>
<body>
  <main class="card" data-lcode-relay-root="true">
    <span class="badge">Relay Online</span>
    <h1>LCode 自建远程控制网关已就绪</h1>
    <p>请在 LCode 桌面端「设置 → 远程控制」配置本服务域名与接入 Key，随后用手机浏览器或 LLink 扫描桌面二维码接入工作区。</p>
  </main>
  <script type="module" src="/relay-root-entry.js" onerror="void 0"></script>
</body>
</html>`;

function resolveSafeRegularPath(rootDir: string, urlPathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch (decodeErr) {
    void decodeErr;
    return null;
  }
  if (!decoded.startsWith("/") || decoded.includes("\0") || decoded.includes("\\")) {
    return null;
  }
  const relativeTarget = decoded.replace(/^\/+/u, "");
  if (!relativeTarget) return null;
  const rootResolved = resolve(rootDir);
  const candidate = resolve(rootResolved, relativeTarget);
  const rel = relative(rootResolved, candidate);
  if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    return null;
  }
  return candidate;
}

async function statRegularFile(
  filePath: string | null,
): Promise<{ path: string; size: number } | null> {
  if (!filePath) return null;
  try {
    const info = await lstat(filePath);
    if (!info.isFile()) return null;
    return { path: filePath, size: info.size };
  } catch (statErr) {
    void statErr;
    return null;
  }
}

export class RelayStaticAssetManager {
  private activeVersion: string;
  private activePublicDir: string | null;
  private previousVersion: string | null = null;
  private previousPublicDir: string | null = null;

  constructor(options: { initialVersion: string; initialPublicDir: string | null }) {
    this.activeVersion = options.initialVersion;
    this.activePublicDir = options.initialPublicDir ? resolve(options.initialPublicDir) : null;
  }

  getActiveVersion(): string {
    return this.activeVersion;
  }

  getRetainedVersions(): string[] {
    return this.previousVersion ? [this.activeVersion, this.previousVersion] : [this.activeVersion];
  }

  /**
   * 原子切换活跃前端目录，并保留上一版本目录作为 /assets/* 内容哈希分块的只读兜底，
   * 确保正在使用的手机页面异步懒加载旧版本 chunk 时不会收到 404。
   */
  setActiveRelease(nextVersion: string, nextPublicDir: string): void {
    const normalizedNext = resolve(nextPublicDir);
    if (this.activePublicDir && this.activePublicDir !== normalizedNext) {
      this.previousPublicDir = this.activePublicDir;
      this.previousVersion = this.activeVersion;
    }
    this.activePublicDir = normalizedNext;
    this.activeVersion = nextVersion;
  }

  async handleHttpRequest(
    request: IncomingMessage,
    response: ServerResponse,
    pathname: string,
  ): Promise<boolean> {
    if (request.method !== "GET" && request.method !== "HEAD") return false;
    if (
      pathname.startsWith("/api/") ||
      pathname === "/ws" ||
      pathname === "/ws/pair" ||
      pathname === "/connect/host"
    ) {
      return false;
    }
    // 自建 Relay-Only 模式不暴露官网页面与 /site/* 资源，防止误作为公共下载站。
    if (pathname === "/download" || pathname === "/remote" || pathname.startsWith("/site/")) {
      response.writeHead(404, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : "not found");
      return true;
    }

    if (pathname === "/") {
      const customRoot = this.activePublicDir
        ? await statRegularFile(resolveSafeRegularPath(this.activePublicDir, "/relay-root.html"))
        : null;
      const html = customRoot ? await readFile(customRoot.path, "utf8") : FALLBACK_RELAY_ROOT_HTML;
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
      });
      response.end(request.method === "HEAD" ? undefined : html);
      return true;
    }

    if (!this.activePublicDir) {
      response.writeHead(503, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(request.method === "HEAD" ? undefined : "web assets unavailable");
      return true;
    }

    let matchedFile = await statRegularFile(resolveSafeRegularPath(this.activePublicDir, pathname));
    if (!matchedFile && pathname.startsWith("/assets/") && this.previousPublicDir) {
      matchedFile = await statRegularFile(resolveSafeRegularPath(this.previousPublicDir, pathname));
    }

    if (matchedFile) {
      const ext = extname(matchedFile.path).toLowerCase();
      const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
      const immutableAsset = pathname.startsWith("/assets/") && ext !== ".html";
      response.writeHead(200, {
        "content-type": contentType,
        "content-length": matchedFile.size,
        "cache-control": immutableAsset ? "public, max-age=31536000, immutable" : "no-cache",
        "x-content-type-options": "nosniff",
      });
      if (request.method === "HEAD") {
        response.end();
        return true;
      }
      createReadStream(matchedFile.path).pipe(response);
      return true;
    }

    // 明确带静态扩展名的缺失文件直接返回 404，避免把丢失的 JS/CSS 分块回退成 index.html 触发 MIME 报错。
    if (pathname.startsWith("/assets/") || extname(pathname) !== "") {
      response.writeHead(404, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : "asset not found");
      return true;
    }

    // /p/:roomId 等客户端深链回退到当前活跃版本的 index.html。
    const spaIndex = await statRegularFile(
      resolveSafeRegularPath(this.activePublicDir, "/index.html"),
    );
    if (!spaIndex) {
      response.writeHead(503, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(request.method === "HEAD" ? undefined : "client index unavailable");
      return true;
    }
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-length": spaIndex.size,
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
    });
    if (request.method === "HEAD") {
      response.end();
      return true;
    }
    createReadStream(spaIndex.path).pipe(response);
    return true;
  }
}
