import http from "node:http";

const LOOPBACK_GET_CALLBACK_CHANNELS = new Set(["devin", "kiro", "trae-cn", "trae-global", "zed"]);

/**
 * 仅收集本次 authorize() 新创建的本机回环监听端口，供隔离/跨机浏览器粘贴最终回调地址时安全注入，
 * 严禁访问非当前授权挑战自有的任意端口。
 */
export function collectChallengeCallbackPorts(channel, method, serversBefore, serversNow) {
  if (!LOOPBACK_GET_CALLBACK_CHANNELS.has(channel) || (method || "auto") !== "auto") {
    return new Set();
  }
  const ports = new Set();
  for (const server of serversNow) {
    if (serversBefore.has(server) || !server.listening) continue;
    const addr = server.address?.();
    if (addr && typeof addr === "object" && Number.isInteger(addr.port) && addr.port > 0) {
      ports.add(addr.port);
    }
  }
  return ports;
}

export function deliverPastedLoopbackCallback(callbackPorts, rawValue, signal) {
  if (!callbackPorts || callbackPorts.size === 0) {
    return Promise.reject(new Error("This authorization method completes automatically"));
  }
  let parsed;
  try {
    parsed = new URL(String(rawValue ?? "").trim());
  } catch {
    return Promise.reject(new Error("Paste the complete authorization callback URL"));
  }
  const isLoopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  const port = Number(parsed.port);
  if (
    parsed.protocol !== "http:" ||
    !isLoopback ||
    !Number.isInteger(port) ||
    !callbackPorts.has(port)
  ) {
    return Promise.reject(new Error("This callback belongs to another authorization attempt"));
  }

  return new Promise((resolve, reject) => {
    signal?.throwIfAborted?.();
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: "GET",
        path: `${parsed.pathname}${parsed.search}`,
        headers: { connection: "close" },
        agent: false,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          if (total < 16_384) {
            chunks.push(Buffer.from(chunk));
            total += chunk.length;
          }
        });
        res.on("end", () => {
          const status = res.statusCode ?? 500;
          const body = Buffer.concat(chunks).toString("utf8");
          if (
            status >= 400 ||
            body.includes("This link isn't from this sign-in") ||
            body.includes("Nothing to sign in with")
          ) {
            reject(new Error("This callback belongs to another authorization attempt"));
            return;
          }
          resolve();
        });
      },
    );
    const onAbort = () => {
      req.destroy(new DOMException("Authorization cancelled", "AbortError"));
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
    req.once("close", () => signal?.removeEventListener?.("abort", onAbort));
    req.once("error", reject);
    req.end();
  });
}

export function createWorkerChallengeRegistry({
  channel,
  servers,
  localFixture,
  check,
  authorize,
  grantFrom,
  assertGrantChannel,
  factoryImports,
  zcodeLocalChallenge,
}) {
  const callbacks = new Map();
  let sequence = 0;

  return {
    handles(operation) {
      return (
        operation === "authorize" ||
        operation === "submitCallback" ||
        operation === "complete" ||
        operation === "completeMany"
      );
    },
    async execute(hooks, message, scope) {
      if (message.operation === "authorize") {
        const serversBefore = new Set(servers);
        const challenge =
          channel === "factory" && message.methodId === "import-files"
            ? {
                method: "auto",
                completeMany: () =>
                  factoryImports(message.inputs.files, { signal: scope.controller.signal }),
              }
            : ["zai", "bigmodel"].includes(channel) && message.methodId === "2"
              ? zcodeLocalChallenge(channel, localFixture)
              : await authorize(hooks, channel, message.methodId, message.inputs);
        check();
        if (
          typeof challenge?.callback !== "function" &&
          typeof challenge?.completeMany !== "function"
        )
          throw new Error("Provider gave no authorization callback");
        const method = challenge.method || "auto";
        const callbackPorts = collectChallengeCallbackPorts(
          channel,
          method,
          serversBefore,
          servers,
        );
        const challengeId = ++sequence;
        callbacks.set(challengeId, { challenge, callbackPorts, completing: false });
        return {
          challengeId,
          url: challenge.url,
          instructions: challenge.instructions,
          method,
          ...(callbackPorts.size > 0 ? { canPasteCallback: true } : {}),
          ...(challenge.suppressAutoOpen || challenge.opened ? { suppressAutoOpen: true } : {}),
          batch: typeof challenge.completeMany === "function",
        };
      }
      if (message.operation === "submitCallback") {
        const entry = callbacks.get(message.challengeId);
        if (!entry) throw new Error("Authorization attempt no longer exists");
        await deliverPastedLoopbackCallback(
          entry.callbackPorts,
          message.code,
          scope.controller.signal,
        );
        return undefined;
      }
      const entry = callbacks.get(message.challengeId);
      if (!entry || entry.completing) throw new Error("Authorization attempt no longer exists");
      entry.completing = true;
      const { challenge } = entry;
      try {
        if (message.operation === "completeMany") {
          if (!challenge.completeMany) throw new Error("This method does not support batch import");
          const entries = await challenge.completeMany();
          check();
          return entries;
        }
        const result = grantFrom(await challenge.callback(message.code));
        check();
        assertGrantChannel(channel, result);
        return result;
      } finally {
        callbacks.delete(message.challengeId);
      }
    },
    dispose() {
      for (const entry of callbacks.values()) entry.challenge?.cancel?.();
      callbacks.clear();
    },
  };
}
