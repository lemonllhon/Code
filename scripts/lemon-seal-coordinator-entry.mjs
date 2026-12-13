export function createWorkerCoordinatorEntrySource() {
  return `
import { parentPort, workerData } from "node:worker_threads";
import { createDriver } from "./index.mjs";

globalThis.__LC_BOOT = workerData.boot;

let seq = 0;
const pendingHost = new Map();
const activeOps = new Map();
const activeUpstreams = new Map();

function callHost(kind, payload, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const id = ++seq;
    const onAbort = () => {
      pendingHost.delete(id);
      parentPort.postMessage({ t: "cabort", id });
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    pendingHost.set(id, {
      resolve: (val) => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      reject: (err) => {
        if (signal) signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    });
    parentPort.postMessage({ t: kind, id, p: payload });
  });
}

globalThis.__lcOriginOk = async (origin) => {
  const res = await callHost("meta", { o: origin, s: "" });
  return Boolean(res.ok);
};
globalThis.__lcResolveSvc = async (svc) => {
  const res = await callHost("meta", { o: "", s: svc });
  return res.svc || "";
};

function upstreamFetch(url, init = {}) {
  const signal = init.signal;
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  const id = ++seq;
  const headers = {};
  if (init.headers) {
    const h = new Headers(init.headers);
    h.forEach((v, k) => {
      headers[k] = v;
    });
  }
  const bodyBytes =
    typeof init.body === "string"
      ? Buffer.from(init.body, "utf8")
      : init.body instanceof Uint8Array
        ? Buffer.from(init.body)
        : Buffer.alloc(0);

  return new Promise((resolve, reject) => {
    let streamCtrl = null;
    let settledHead = false;
    const onAbort = () => {
      activeUpstreams.delete(id);
      parentPort.postMessage({ t: "uabort", id });
      const err = signal.reason ?? new DOMException("Aborted", "AbortError");
      if (!settledHead) reject(err);
      else if (streamCtrl) {
        try {
          streamCtrl.error(err);
        } catch {}
      }
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    activeUpstreams.set(id, {
      head(status, resHeaders) {
        settledHead = true;
        const body = new ReadableStream({
          start(c) {
            streamCtrl = c;
          },
          cancel() {
            if (signal) signal.removeEventListener("abort", onAbort);
            activeUpstreams.delete(id);
            parentPort.postMessage({ t: "uabort", id });
          },
        });
        resolve(new Response(body, { status, headers: resHeaders }));
      },
      chunk(bytes) {
        if (streamCtrl) {
          try {
            streamCtrl.enqueue(new Uint8Array(bytes));
          } catch {}
        }
      },
      end() {
        if (signal) signal.removeEventListener("abort", onAbort);
        activeUpstreams.delete(id);
        if (streamCtrl) {
          try {
            streamCtrl.close();
          } catch {}
        }
      },
      fail(msg, name) {
        if (signal) signal.removeEventListener("abort", onAbort);
        activeUpstreams.delete(id);
        const err = name === "AbortError" ? new DOMException(msg || "Aborted", "AbortError") : new Error(msg || "Upstream transport failed");
        if (!settledHead) reject(err);
        else if (streamCtrl) {
          try {
            streamCtrl.error(err);
          } catch {}
        }
      },
    });

    parentPort.postMessage({
      t: "uexec",
      id,
      p: {
        u: String(url),
        m: init.method || "POST",
        h: headers,
        b: bodyBytes,
      },
    });
  });
}

const driver = createDriver({
  fetch: upstreamFetch,
  oauth: {
    codex: {
      methods: () => callHost("omethods", {}),
      authorize: () => Promise.reject(new Error("Handled in host")),
      fresh: (ctx) => callHost("ofresh", { opId: ctx.__opId }, ctx.signal),
    },
  },
});

const syncContinuation = () => {
  parentPort.postMessage({
    t: "cont",
    active: Boolean(driver.hasActiveToolContinuation?.()),
  });
};

driver.onToolContinuationIdle?.(() => {
  parentPort.postMessage({ t: "idle", active: Boolean(driver.hasActiveToolContinuation?.()) });
});

function serializeError(err) {
  if (!err || typeof err !== "object") return { message: String(err) };
  return {
    name: err.name,
    message: err.message || String(err),
    httpStatus: err.httpStatus,
    signIn: err.signIn,
    code: err.code,
    errorType: err.errorType,
    errorCode: err.errorCode,
    param: err.param,
    retryAfter: err.retryAfter,
  };
}

parentPort.on("message", async (msg) => {
  if (msg.t === "cres") {
    const entry = pendingHost.get(msg.id);
    if (!entry) return;
    pendingHost.delete(msg.id);
    if (msg.err) {
      const e = new Error(msg.err.message || "Host callback failed");
      if (msg.err.name) e.name = msg.err.name;
      if (msg.err.signIn) e.signIn = msg.err.signIn;
      entry.reject(e);
    } else {
      entry.resolve(msg.v);
    }
    return;
  }
  if (msg.t === "uhead") {
    activeUpstreams.get(msg.id)?.head(msg.status, msg.headers);
    return;
  }
  if (msg.t === "uchunk") {
    activeUpstreams.get(msg.id)?.chunk(msg.chunk);
    return;
  }
  if (msg.t === "uend") {
    activeUpstreams.get(msg.id)?.end();
    return;
  }
  if (msg.t === "uerr") {
    activeUpstreams.get(msg.id)?.fail(msg.message, msg.name);
    return;
  }
  if (msg.t === "abort") {
    activeOps.get(msg.id)?.abort();
    activeOps.delete(msg.id);
    return;
  }
  if (msg.t === "dispose") {
    for (const ctl of activeOps.values()) ctl.abort();
    activeOps.clear();
    await driver.dispose?.();
    parentPort.postMessage({ t: "disposed", id: msg.id });
    return;
  }

  const ctl = new AbortController();
  activeOps.set(msg.id, ctl);
  const ctx = {
    ...msg.ctx,
    __opId: msg.id,
    signal: ctl.signal,
  };

  try {
    if (msg.t === "models") {
      const v = await driver.models(ctx);
      syncContinuation();
      parentPort.postMessage({ t: "ok", id: msg.id, v });
    } else if (msg.t === "catalog") {
      const v = await driver.modelCatalog(ctx);
      syncContinuation();
      parentPort.postMessage({ t: "ok", id: msg.id, v });
    } else if (msg.t === "quota") {
      const v = await driver.quota(ctx);
      syncContinuation();
      parentPort.postMessage({ t: "ok", id: msg.id, v });
    } else if (msg.t === "fetch") {
      const reqInit = {
        method: msg.req.method,
        headers: msg.req.headers,
        signal: ctl.signal,
      };
      if (msg.req.body && msg.req.body.byteLength > 0) {
        reqInit.body = Buffer.from(msg.req.body);
      }
      const res = await driver.fetch(new Request(msg.req.url, reqInit), ctx);
      syncContinuation();
      const headers = [];
      res.headers.forEach((v, k) => headers.push([k, v]));
      parentPort.postMessage({ t: "rhead", id: msg.id, status: res.status, headers });
      if (res.body) {
        const reader = res.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              parentPort.postMessage({ t: "rchunk", id: msg.id, chunk: value });
            }
          }
        } finally {
          reader.releaseLock();
        }
      }
      syncContinuation();
      parentPort.postMessage({ t: "rend", id: msg.id });
    }
  } catch (err) {
    syncContinuation();
    parentPort.postMessage({ t: "err", id: msg.id, err: serializeError(err) });
  } finally {
    activeOps.delete(msg.id);
  }
});
`;
}
