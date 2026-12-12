/*
Portions of the protocol adapter are derived from the user-provided magpie-codex-aeon 0.1.0 package, declared MIT in its package.json. The source package did not include a separate copyright notice or license file.

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import { createHash } from "node:crypto";
import {
  ASB_BASE_URL,
  DEFAULT_MODELS,
  DEFAULT_IMAGE_MODELS,
  isImageGenerationModel,
} from "./lib/constants.mjs";
import {
  AeonChildSessionManager,
  listLiveModels,
  readAccountRateLimits,
} from "./lib/aeon-client.mjs";
import {
  parseResponsesRequest,
  parseChatRequest,
  parseAnthropicRequest,
  executeProtocolRequest,
  parseImageRequestPayload,
  executeImageGenerationRequest,
  buildModelsListResponse,
  buildProtocolErrorResponse,
} from "./lib/translator.mjs";

const baseURL = `${ASB_BASE_URL}/v1`;
const routes = new Map([
  ["/v1/responses", ["responses", parseResponsesRequest]],
  ["/v1/chat/completions", ["chat", parseChatRequest]],
  ["/v1/messages", ["anthropic", parseAnthropicRequest]],
]);
const failure = (status, message) =>
  Response.json({ error: { message, type: "invalid_request_error" } }, { status });
const allowed = new Set(["browser", "device"]);

function toModel(row) {
  const image = row.imageOutput || isImageGenerationModel(row.id);
  return {
    id: row.id,
    name: row.displayName || row.name || row.id,
    baseURL,
    // LCode 账号池按首个模型选择协议，图片也通过 Responses 交给对应转换器。
    protocol: "openai-responses",
    contextWindow: row.context,
    maxContextWindow: row.maxContext,
    maxOutputTokens: row.output,
    images: row.image !== false,
    inputModalities: row.image === false ? ["text"] : ["text", "image"],
    reasoning: !image && row.efforts.length > 0,
    reasoningEfforts: image ? [] : row.efforts,
    serviceTiers: image ? [] : row.serviceTiers.map((t) => (t === "fast" ? "priority" : t)),
    toolCall: !image,
    routingPortability: "provider-session-bound",
  };
}

function toQuota(raw) {
  const windows = [];
  for (const id of ["primary", "secondary"]) {
    const row = raw?.[id];
    if (!row) continue;
    const mins = Number(row.windowDurationMins || (id === "primary" ? 300 : 10080));
    const name =
      mins % 1440 === 0 ? `${mins / 1440}d` : mins % 60 === 0 ? `${mins / 60}h` : `${mins}m`;
    windows.push({ id, name, kind: "rate", used: row.usedPercent, resetsAt: row.resetsAt });
  }
  const name = String(raw?.planType || "")
    .replace(/^PLAN_TYPE_/i, "")
    .toLowerCase();
  return {
    windows,
    plan: name.slice(0, 1).toUpperCase() + name.slice(1),
    ...(raw?.credits?.hasCredits && raw.credits.balance != null
      ? { balance: String(raw.credits.balance) }
      : {}),
  };
}

// 以 Host 的连接和会话身份隔离预热、续写及并行工具回合。无会话归属时不隐式复用历史。
function principal(grant, context) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        context.connectionId,
        grant.identityKey,
        grant.accountId,
        context.requestWorkspaceKey,
        context.requestSessionKey,
      ]),
    )
    .digest("hex");
}

export function createDriver({ fetch: transport, oauth }) {
  const lifetime = new AbortController();
  const sessions = new AeonChildSessionManager();
  const idleListeners = new Set();
  let leaseTimer;
  sessions.pendingChanged = () => {
    clearTimeout(leaseTimer);
    if (!sessions.pendingTurns.size) {
      for (const listener of idleListeners) listener();
      return;
    }
    const deadlines = [...sessions.pendingTurns.values()]
      .filter((p) => !p.inFlight)
      .map((p) => p.updatedAt + sessions.pendingTtlMs);
    if (deadlines.length)
      leaseTimer = setTimeout(
        () => sessions._prune(),
        Math.max(1, Math.min(...deadlines) - Date.now() + 1),
      ).unref();
  };
  const join = (...signals) => AbortSignal.any([lifetime.signal, ...signals.filter(Boolean)]);
  const fetchImpl = (url, init) =>
    transport(url, { ...init, signal: join(init.signal), redirect: "error" });
  async function access(context, signal) {
    signal.throwIfAborted();
    const grant = await oauth.codex.fresh({ ...context, signal });
    signal.throwIfAborted();
    if (!grant?.access) throw new Error("Lemon Codex requires sign-in");
    return {
      accessToken: grant.access,
      accountId: grant.accountId,
      principalKey: principal(grant, context),
      isFedramp: grant.isFedramp,
    };
  }
  async function catalog(context) {
    const signal = join(context.signal);
    const cred = await access(context, signal);
    let data;
    try {
      data = await listLiveModels(cred, { fetchImpl, signal });
    } catch (error) {
      signal.throwIfAborted();
      if (error.httpStatus && error.httpStatus < 500) throw error;
      data = undefined;
    }
    signal.throwIfAborted();
    // 厂商明确给出的空目录是账号事实，只有暂时不可用时才使用标记过的静态目录。
    if (data?.length === 0) return { rows: [], fallback: false };
    const rows = data ?? DEFAULT_MODELS;
    const ids = new Set(rows.map((row) => row.id));
    return {
      rows: [...rows, ...DEFAULT_IMAGE_MODELS.filter((row) => !ids.has(row.id))],
      fallback: data === undefined,
    };
  }
  async function modelCatalog(context) {
    const { rows, fallback } = await catalog(context);
    return { models: rows.map(toModel), fallback };
  }
  return {
    routingSingleAttempt: true,
    async methods() {
      lifetime.signal.throwIfAborted();
      return (await oauth.codex.methods()).filter((method) => allowed.has(method.id));
    },
    async authorize(method, inputs, signal) {
      lifetime.signal.throwIfAborted();
      if (!allowed.has(method)) throw new Error("Choose an interactive authorization method");
      return oauth.codex.authorize(method, inputs, join(signal));
    },
    modelCatalog,
    async models(context) {
      return (await modelCatalog(context)).models;
    },
    async quota(context) {
      const signal = join(context.signal);
      const cred = await access(context, signal);
      const raw = await readAccountRateLimits(cred, { signal, fetchImpl });
      signal.throwIfAborted();
      return toQuota(raw);
    },
    hasActiveToolContinuation() {
      return sessions.pendingTurns.size > 0;
    },
    onToolContinuationIdle(listener) {
      idleListeners.add(listener);
      return () => idleListeners.delete(listener);
    },
    async fetch(request, context) {
      const signal = join(context.signal, request.signal);
      signal.throwIfAborted();
      const url = new URL(request.url);
      if (url.origin !== ASB_BASE_URL || url.username || url.password)
        return failure(400, "Invalid Lemon Codex origin");
      const path = url.pathname.replace(/\/$/, "");
      if (request.method === "GET" && path === "/v1/models")
        return Response.json(buildModelsListResponse((await catalog({ ...context, signal })).rows));
      const image = ["/v1/images/generations", "/v1/images/edits"].includes(path);
      const route = routes.get(path);
      if (request.method !== "POST" || (!image && !route))
        return failure(404, "Unsupported Lemon Codex endpoint");
      const [protocol, parse] = route || ["chat"];
      try {
        const opts = { sessionManager: sessions, fetchImpl, signal };
        const headerServiceTier = request.headers.get("x-codex-service-tier");
        if (image) {
          const data = await parseImageRequestPayload({
            contentType: request.headers.get("content-type") || "",
            rawBody: new Uint8Array(await request.arrayBuffer()),
            isEdit: path.endsWith("edits"),
          });
          return await executeImageGenerationRequest(data, await access(context, signal), opts);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          signal.throwIfAborted();
          return failure(400, "Invalid JSON request body");
        }
        if (!body || typeof body.model !== "string" || !body.model.trim())
          return failure(400, "Model is required");
        // 空数组本会被原格式转换器补成空格并发出计费请求，必须在转换前验证。
        const input = protocol === "responses" ? body.input : body.messages;
        if (
          !(Array.isArray(input) && input.length > 0) &&
          !(protocol === "responses" && typeof input === "string" && input.trim())
        )
          return failure(400, "Input is required");
        const parsed = parse(body, {
          defaultEffort: "medium",
          headerEffort: request.headers.get("x-codex-reasoning-effort"),
          headerServiceTier,
          modelContextWindow: null,
          headerContextWindow: request.headers.get("x-codex-context-window"),
          reasoningSummary: true,
        });
        const cred = await access(context, signal);
        if (!context.requestSessionKey) parsed.conversationPrefixHash = null;
        if (
          parsed.previousResponseId &&
          sessions.getChain(parsed.previousResponseId, cred)?.model !== parsed.model
        )
          return failure(409, "Previous response expired or belongs to another session or model");
        if (parsed.toolResults?.length) {
          const pending = sessions.matchPendingToolResults(cred, parsed.toolResults);
          const expected = pending && [...pending.calls.values()].filter((call) => !call.answered);
          const received = new Set(parsed.toolResults.map((result) => result.callId));
          if (
            pending
              ? pending.model !== parsed.model ||
                received.size !== expected.length ||
                expected.some((call) => !received.has(call.callId))
              : !context.allowDetachedToolContinuation || !parsed.canReplayFullHistory
          )
            return failure(409, "Tool results do not match the active turn");
        }
        return await executeProtocolRequest(parsed, cred, {
          ...opts,
          warmPool: true,
          aeonThreadSource: "aeon_child",
          aeonServiceName: "",
        });
      } catch (error) {
        signal.throwIfAborted();
        return buildProtocolErrorResponse(protocol, error);
      }
    },
    dispose() {
      lifetime.abort();
      clearTimeout(leaseTimer);
      idleListeners.clear();
      sessions.pendingChanged = undefined;
      sessions.clear();
    },
  };
}
