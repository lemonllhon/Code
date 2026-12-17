import { randomBytes } from "node:crypto";
import {
  createServer as defaultCreateServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  reportLoopbackListening,
  reportLoopbackRebind,
} from "./providerAccountTransportDiagnostics.js";

export const LOOPBACK_PROBE_PATH = "/__lcode_transport_probe";
export const LOOPBACK_PROBE_HEADER = "x-lcode-transport-probe";
const DEFAULT_PROBE_TIMEOUT_MS = 500;
const DEFAULT_PROBE_DEBOUNCE_MS = 50;
const DEFAULT_MAX_BIND_ATTEMPTS = 3;

export interface ProviderAccountTransportOptions {
  readonly createServer?: (listener: (req: IncomingMessage, res: ServerResponse) => void) => Server;
  readonly probe?: (port: number, probeSecret: string) => Promise<void>;
  readonly probeDebounceMs?: number;
  readonly realNow?: () => number;
  readonly maxBindAttempts?: number;
}

interface ActiveListener {
  readonly server: Server;
  readonly port: number;
  readonly baseURL: string;
  readonly probeSecret: string;
  lastVerifiedRealMs: number;
}

export function defaultLoopbackProbe(port: number, probeSecret: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      if (error !== undefined) reject(error);
      else resolve();
    };
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: LOOPBACK_PROBE_PATH,
        method: "GET",
        headers: {
          [LOOPBACK_PROBE_HEADER]: probeSecret,
          connection: "close",
        },
        agent: false,
        timeout: DEFAULT_PROBE_TIMEOUT_MS,
      },
      (res) => {
        res.resume();
        if (res.statusCode === 204) finish();
        else {
          finish(
            Object.assign(new Error("Unexpected OAuth loopback probe status"), { code: "EPROTO" }),
          );
        }
      },
    );
    req.once("timeout", () => {
      req.destroy(
        Object.assign(new Error("OAuth loopback probe timed out"), { code: "ETIMEDOUT" }),
      );
    });
    req.once("error", finish);
    req.end();
  });
}

function listenLoopbackOnce(server: Server): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const onError = (error: Error) => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("OAuth transport unavailable"));
        return;
      }
      server.unref();
      resolve(address.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });
}

/**
 * 托管 `ProviderAccountTransport` 的 `127.0.0.1` 回环监听器生命周期。
 *
 * 原因：旧实现用 `#ready ??= #start()` 终身缓存首次绑定结果，一旦启动瞬态失败、底层 Server 意外关闭
 * 或命中 Windows 动态排除/失联端口，后续所有请求都会被钉死在坏状态直至重启整个应用。
 * 修复依据：失败 Promise 自动解钉；持久监听 error/close；当存在未送达票据且超过防抖窗口时执行单飞回环探针，
 * 失联时优雅退役旧实例并重绑新端口（不影响内存中的有效票据与旧连接上的在途流）。
 */
export class ProviderAccountLoopbackListener {
  readonly #createServer: NonNullable<ProviderAccountTransportOptions["createServer"]>;
  readonly #probe: (port: number, probeSecret: string) => Promise<void>;
  readonly #probeDebounceMs: number;
  readonly #realNow: () => number;
  readonly #maxBindAttempts: number;
  readonly #retiredServers = new Set<Server>();
  #current?: ActiveListener;
  #starting?: Promise<ActiveListener>;
  #probing?: Promise<boolean>;
  #unansweredIssues = 0;
  #disposed = false;

  constructor(
    private readonly handleRequest: (req: IncomingMessage, res: ServerResponse) => void,
    private readonly forwardOAuthTicketExpiry: boolean,
    options: ProviderAccountTransportOptions = {},
  ) {
    this.#createServer = options.createServer ?? defaultCreateServer;
    this.#probe = options.probe ?? defaultLoopbackProbe;
    this.#probeDebounceMs = options.probeDebounceMs ?? DEFAULT_PROBE_DEBOUNCE_MS;
    this.#realNow = options.realNow ?? (() => performance.now());
    this.#maxBindAttempts = Math.max(1, options.maxBindAttempts ?? DEFAULT_MAX_BIND_ATTEMPTS);
  }

  async ensureBaseURL(): Promise<string> {
    if (this.#disposed) throw new Error("OAuth transport closed");
    const current = this.#current;
    if (current) {
      if (!current.server.listening) {
        reportLoopbackRebind("listener-closed", {
          port: current.port,
          unansweredIssues: this.#unansweredIssues,
        });
        this.#retireCurrent(current.server);
      } else if (
        this.#unansweredIssues > 0 &&
        this.#realNow() - current.lastVerifiedRealMs >= this.#probeDebounceMs
      ) {
        const healthy = await this.#verifyCurrent(current);
        if (this.#disposed) throw new Error("OAuth transport closed");
        if (healthy && this.#current === current && current.server.listening) {
          this.#unansweredIssues += 1;
          return current.baseURL;
        }
      } else {
        this.#unansweredIssues += 1;
        return current.baseURL;
      }
    }

    let pending = this.#starting;
    if (!pending) {
      const created = this.#startNew();
      pending = created;
      this.#starting = created;
      void created.then(
        () => {
          if (this.#starting === created) this.#starting = undefined;
        },
        () => {
          if (this.#starting === created) this.#starting = undefined;
        },
      );
    }
    const started = await pending;
    if (this.#disposed) throw new Error("OAuth transport closed");
    this.#unansweredIssues += 1;
    return started.baseURL;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const servers = new Set<Server>(this.#retiredServers);
    if (this.#current) servers.add(this.#current.server);
    this.#current = undefined;
    this.#retiredServers.clear();
    for (const server of servers) {
      server.closeAllConnections?.();
      server.close();
    }
  }

  #verifyCurrent(target: ActiveListener): Promise<boolean> {
    if (!this.#probing) {
      const pending = this.#probe(target.port, target.probeSecret).then(
        () => {
          if (this.#current === target) {
            target.lastVerifiedRealMs = this.#realNow();
          }
          return true;
        },
        (error: unknown) => {
          if (this.#current === target) {
            reportLoopbackRebind("health-probe-failed", {
              port: target.port,
              unansweredIssues: this.#unansweredIssues,
              error,
            });
            this.#retireCurrent(target.server);
          }
          return false;
        },
      );
      this.#probing = pending;
      void pending.finally(() => {
        if (this.#probing === pending) this.#probing = undefined;
      });
    }
    return this.#probing;
  }

  async #startNew(): Promise<ActiveListener> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.#maxBindAttempts; attempt += 1) {
      if (this.#disposed) throw new Error("OAuth transport closed");
      const probeSecret = randomBytes(16).toString("hex");
      const server = this.#createServer((req, res) => {
        if (
          req.method === "GET" &&
          req.url === LOOPBACK_PROBE_PATH &&
          req.headers[LOOPBACK_PROBE_HEADER] === probeSecret
        ) {
          res.writeHead(204);
          res.end();
          return;
        }
        if (this.#current?.server === server) {
          this.#unansweredIssues = 0;
          this.#current.lastVerifiedRealMs = this.#realNow();
        }
        this.handleRequest(req, res);
      });

      let port: number;
      try {
        port = await listenLoopbackOnce(server);
      } catch (error) {
        lastError = error;
        reportLoopbackRebind("startup-bind-failed", { attempt, error });
        server.close();
        continue;
      }

      try {
        await this.#probe(port, probeSecret);
      } catch (error) {
        lastError = error;
        reportLoopbackRebind("startup-probe-failed", { port, attempt, error });
        server.closeAllConnections?.();
        server.close();
        continue;
      }

      if (this.#disposed) {
        server.closeAllConnections?.();
        server.close();
        throw new Error("OAuth transport closed");
      }

      server.on("error", (error) => {
        if (this.#disposed) return;
        reportLoopbackRebind("listener-error", { port, error });
        if (this.#current?.server === server) this.#retireCurrent(server);
      });
      server.on("close", () => {
        this.#retiredServers.delete(server);
        if (this.#current?.server === server) {
          this.#current = undefined;
          if (!this.#disposed) reportLoopbackRebind("listener-closed", { port });
        }
      });

      const active: ActiveListener = {
        server,
        port,
        baseURL: `http://127.0.0.1:${port}/v1`,
        probeSecret,
        lastVerifiedRealMs: this.#realNow(),
      };
      this.#current = active;
      this.#unansweredIssues = 0;
      reportLoopbackListening(port, this.forwardOAuthTicketExpiry);
      return active;
    }

    throw lastError instanceof Error
      ? lastError
      : new Error("OAuth transport unavailable", { cause: lastError });
  }

  #retireCurrent(server: Server): void {
    if (this.#current?.server === server) {
      this.#current = undefined;
    }
    this.#retiredServers.add(server);
    server.close(() => {
      this.#retiredServers.delete(server);
    });
  }
}
