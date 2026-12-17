/* 自建远控网关 HTTP + WebSocket 服务端组装器（强制 REMOTE_ACCESS_KEY Fail-Closed 鉴权与受控热更新管理端点）。 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import {
  isConfiguredAccessKeyValid,
  sha256Hex,
  verifyAccessKeyFromHeaders,
} from "./relayCrypto.js";
import { RelayRoomRegistry } from "./relayRoomRegistry.js";
import { RelaySqliteStore } from "./relaySqliteStore.js";
import { RelayStaticAssetManager } from "./relayStaticAssets.js";
import {
  MAX_BRIDGE_FRAME_BYTES,
  MAX_UPLOAD_BUNDLE_BYTES,
  PROTO_VERSION,
  ROOM_ID_PATTERN,
  type RelayHealthResponsePayload,
  type RelayLogger,
} from "./relayTypes.js";
import { RelayUpdateManager, type RelayFetchResponse } from "./relayUpdater.js";

export interface SelfHostedRelayServerOptions {
  accessKey: string;
  dataDir: string;
  dbPath?: string;
  publicDir: string | null;
  serverVersion: string;
  serverRuntimeSha256?: string;
  feedOrigin?: string;
  autoUpdate?: boolean;
  autoUpdateIntervalMs?: number;
  idleDrainQuietMs?: number;
  fetcher?: (url: string, init?: { signal?: AbortSignal }) => Promise<RelayFetchResponse>;
  onRequestReload?: (targetVersion: string) => void;
  logger?: RelayLogger;
  now?: () => number;
}

export interface SelfHostedRelayServerInstance {
  readonly httpServer: Server;
  readonly store: RelaySqliteStore;
  readonly registry: RelayRoomRegistry;
  readonly staticAssets: RelayStaticAssetManager;
  readonly updater: RelayUpdateManager;
  listen(port: number, host?: string): Promise<{ port: number; host: string }>;
  close(isReload?: boolean): Promise<void>;
}

const defaultLogger: RelayLogger = {
  info: (msg, meta) => console.info(msg, meta ? JSON.stringify(meta) : ""),
  warn: (msg, meta) => console.warn(msg, meta ? JSON.stringify(meta) : ""),
  error: (msg, meta) => console.error(msg, meta ? JSON.stringify(meta) : ""),
};

function sendJsonResponse(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(json);
}

function writeRawUpgradeRejection(socket: Duplex, status: number, statusText: string): void {
  try {
    socket.write(
      `HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  } catch (writeErr) {
    void writeErr;
  }
  socket.destroy();
}

async function readBoundedRequestBytes(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: number; error: string }> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      return { ok: false, status: 413, error: "payload_too_large" };
    }
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  return {
    ok: true,
    bytes: new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength),
  };
}

export function createSelfHostedRelayServer(
  options: SelfHostedRelayServerOptions,
): SelfHostedRelayServerInstance {
  if (!isConfiguredAccessKeyValid(options.accessKey)) {
    throw new Error(
      "REMOTE_ACCESS_KEY must be configured with at least 32 characters for self-hosted relay",
    );
  }
  const logger = options.logger ?? defaultLogger;
  const now = options.now ?? (() => Date.now());
  const store = new RelaySqliteStore(options.dbPath ?? `${options.dataDir}/relay.sqlite`);
  const registry = new RelayRoomRegistry(store, now);
  const staticAssets = new RelayStaticAssetManager({
    initialVersion: options.serverVersion,
    initialPublicDir: options.publicDir,
  });
  const runtimeSha256 =
    options.serverRuntimeSha256 ?? sha256Hex(`dev-runtime-${options.serverVersion}`);

  let closing = false;
  const updater = new RelayUpdateManager({
    dataDir: options.dataDir,
    runningServerVersion: options.serverVersion,
    runningServerRuntimeSha256: runtimeSha256,
    staticAssets,
    getActiveUsageCount: () => registry.getActiveClientUsageCount(),
    subscribeUsageChange: (listener) => registry.onUsageChange(listener),
    onRequestReload: (targetVersion) => {
      options.onRequestReload?.(targetVersion);
    },
    logger,
    feedOrigin: options.feedOrigin,
    autoUpdate: options.autoUpdate,
    autoUpdateIntervalMs: options.autoUpdateIntervalMs,
    idleDrainQuietMs: options.idleDrainQuietMs,
    fetcher: options.fetcher,
    now,
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_BRIDGE_FRAME_BYTES + 4096,
  });

  const httpServer = createServer((req, res) => {
    void handleHttpRequest(req, res).catch((err) => {
      logger.error("[relay-http] unhandled request error", {
        error: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) {
        sendJsonResponse(res, 500, { ok: false, error: "internal_error" });
      } else {
        res.destroy();
      }
    });
  });

  async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://relay.local");
    const pathname = url.pathname;

    // 容器本机无密探活端点（不暴露版本号、房间列表或任何敏感状态）。
    if (req.method === "GET" && pathname === "/healthz") {
      sendJsonResponse(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && pathname === "/api/health") {
      if (!verifyAccessKeyFromHeaders(req.headers, options.accessKey)) {
        res.writeHead(401, { "content-type": "text/plain; charset=utf-8" });
        res.end("unauthorized");
        return;
      }
      const payload: RelayHealthResponsePayload = {
        ok: true,
        authMode: "access-key",
        gatewayMode: "relay-only",
        selfHosted: true,
        serverVersion: options.serverVersion,
        webAssetsVersion: staticAssets.getActiveVersion(),
        proto: PROTO_VERSION,
        activeBridges: registry.getActiveClientUsageCount(),
        update: updater.getSnapshot(),
      };
      sendJsonResponse(res, 200, payload);
      return;
    }

    if (req.method === "POST" && pathname === "/api/room-status") {
      const readResult = await readBoundedRequestBytes(req, 16 * 1024);
      if (!readResult.ok) {
        sendJsonResponse(res, readResult.status, { ok: false, error: readResult.error });
        return;
      }
      let body: unknown;
      try {
        body = JSON.parse(Buffer.from(readResult.bytes).toString("utf8"));
      } catch (jsonErr) {
        void jsonErr;
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("invalid json");
        return;
      }
      const rawRoomIds =
        typeof body === "object" && body !== null && "roomIds" in body
          ? (body as { roomIds?: unknown }).roomIds
          : null;
      if (!Array.isArray(rawRoomIds) || rawRoomIds.length > 32) {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("invalid roomIds");
        return;
      }
      const uniqueIds: string[] = [];
      const seen = new Set<string>();
      for (const item of rawRoomIds) {
        if (typeof item !== "string" || !ROOM_ID_PATTERN.test(item)) {
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
          res.end("invalid roomId");
          return;
        }
        if (!seen.has(item)) {
          seen.add(item);
          uniqueIds.push(item);
        }
      }
      sendJsonResponse(res, 200, { ok: true, rooms: registry.queryRoomStatuses(uniqueIds) });
      return;
    }

    if (req.method === "POST" && pathname.startsWith("/api/admin/update/")) {
      if (!verifyAccessKeyFromHeaders(req.headers, options.accessKey)) {
        res.writeHead(401, { "content-type": "text/plain; charset=utf-8" });
        res.end("unauthorized");
        return;
      }
      if (pathname === "/api/admin/update/apply") {
        const snapshot = await updater.checkAndApplyFromFeed();
        const ok = snapshot.state !== "error";
        sendJsonResponse(res, ok ? 200 : 502, {
          ok,
          serverVersion: options.serverVersion,
          webAssetsVersion: staticAssets.getActiveVersion(),
          update: snapshot,
          ...(snapshot.lastError ? { error: snapshot.lastError } : {}),
        });
        return;
      }
      if (pathname === "/api/admin/update/upload") {
        const uploaded = await readBoundedRequestBytes(req, MAX_UPLOAD_BUNDLE_BYTES);
        if (!uploaded.ok) {
          sendJsonResponse(res, uploaded.status, { ok: false, error: uploaded.error });
          return;
        }
        const shaHeader = req.headers["x-lcode-bundle-sha256"];
        const expectedSha = Array.isArray(shaHeader) ? shaHeader[0] : shaHeader;
        try {
          const snapshot = await updater.installUploadedBundle(uploaded.bytes, expectedSha);
          sendJsonResponse(res, 200, {
            ok: true,
            serverVersion: options.serverVersion,
            webAssetsVersion: staticAssets.getActiveVersion(),
            update: snapshot,
          });
        } catch (installErr) {
          const message = installErr instanceof Error ? installErr.message : String(installErr);
          const status = message === "UPDATE_ALREADY_IN_PROGRESS" ? 409 : 400;
          sendJsonResponse(res, status, {
            ok: false,
            error: message,
            update: updater.getSnapshot(),
          });
        }
        return;
      }
      if (pathname === "/api/admin/update/restart") {
        const result = updater.triggerImmediateRestart();
        sendJsonResponse(res, result.accepted ? 200 : 409, {
          ok: result.accepted,
          targetVersion: result.targetVersion,
          update: updater.getSnapshot(),
          ...(!result.accepted ? { error: "no_pending_restart" } : {}),
        });
        return;
      }
    }

    const servedStatic = await staticAssets.handleHttpRequest(req, res, pathname);
    if (servedStatic) return;

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
  }

  httpServer.on("upgrade", (req, socket, head) => {
    if (closing) {
      writeRawUpgradeRejection(socket, 503, "Service Unavailable");
      return;
    }
    const url = new URL(req.url ?? "/", "http://relay.local");
    const pathname = url.pathname;
    if (pathname !== "/connect/host" && pathname !== "/ws/pair" && pathname !== "/ws") {
      writeRawUpgradeRejection(socket, 404, "Not Found");
      return;
    }
    const roomId = url.searchParams.get("roomId") ?? "";
    if (!ROOM_ID_PATTERN.test(roomId)) {
      writeRawUpgradeRejection(socket, 400, "Bad Request");
      return;
    }
    if (pathname === "/connect/host") {
      if (!verifyAccessKeyFromHeaders(req.headers, options.accessKey)) {
        writeRawUpgradeRejection(socket, 401, "Unauthorized");
        return;
      }
      if (!registry.verifyHostUpgrade(roomId, req)) {
        writeRawUpgradeRejection(socket, 401, "Unauthorized");
        return;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      void registry.attachUpgradedSocket(pathname, roomId, url, req, ws);
    });
  });

  return {
    httpServer,
    store,
    registry,
    staticAssets,
    updater,
    async listen(port: number, host = "0.0.0.0") {
      await new Promise<void>((resolveListen, rejectListen) => {
        httpServer.once("error", rejectListen);
        httpServer.listen(port, host, () => {
          httpServer.off("error", rejectListen);
          resolveListen();
        });
      });
      const address = httpServer.address();
      const boundPort = typeof address === "object" && address ? address.port : port;
      return { port: boundPort, host };
    },
    async close(isReload = false) {
      if (closing) return;
      closing = true;
      await updater.dispose();
      await registry.closeAllForShutdown(isReload);
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch (termErr) {
          // 客户端已在关闭握手完成中销毁时可安全忽略。
          void termErr;
        }
      }
      await new Promise<void>((resolveWss) => wss.close(() => resolveWss()));
      if (httpServer.listening) {
        httpServer.closeAllConnections?.();
        await new Promise<void>((resolveHttp) => httpServer.close(() => resolveHttp()));
      }
      store.close();
    },
  };
}
