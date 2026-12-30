/*
Portions of the protocol adapter are derived from the user-provided lemon-codex-x 0.1.0 package, declared MIT in its package.json. The source package did not include a separate copyright notice or license file.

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
  getMaxModelContextWindow,
  normalizeServiceTier,
  stripProviderPrefix,
  VALID_EFFORTS,
} from "./lib/constants.mjs";
import {
  AeonChildSessionManager,
  UnconfirmedToolAcknowledgementError,
  listLiveModels,
  readAccountRateLimits,
} from "./lib/aeon-client.mjs";
import {
  completeToolBatch,
  replySource,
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
// 原因：ProviderAccountTransport 会在转发前剥离内部头 x-lcode-driver-error-code，若 JSON 错误体缺少 error.code，
// CLI 会跌回 SDK 默认策略把确定性 409 continuation_conflict 误判为可重试并连续退避重试 10 次（耗时约 5 分钟）。
// 修复依据：在标准 OpenAI 错误体 error.code 同步写入机器可读错误码，使 CLI 业务失败分类器直接识别为不可重试并快速失败。
const failure = (
  status,
  message,
  code = status === 409 ? "continuation_conflict" : "invalid_request_error",
) =>
  Response.json(
    { error: { message, type: "invalid_request_error", code } },
    { status, headers: { "x-lcode-driver-error-code": code } },
  );
const allowed = new Set(["browser", "device"]);
const retiredModels = new Set(["gpt-6.3-astra", "gpt-6.3-astra-fast"]);
const isRetiredModel = (id) => retiredModels.has(stripProviderPrefix(id).toLowerCase());
const retiredModelFailure = () =>
  failure(404, "Model is unavailable in Lemon Codex", "model_not_found");

const services = new Set(["orbit_cca", "orbit_cca_desktop", "orbit_cca_web", "codex_work_desktop"]);
function windowLimit(id, maximum) {
  const limit = getMaxModelContextWindow(id);
  return maximum > 0 ? Math.min(limit, maximum) : limit;
}

function toModel(row) {
  const image = row.imageOutput || isImageGenerationModel(row.id);
  return {
    id: row.id,
    name: row.displayName || row.name || row.id,
    baseURL,
    // LCode 账号池按首个模型选择协议，图片也通过 Responses 交给对应转换器。
    protocol: "openai-responses",
    contextWindow: row.maxContext,
    maxContextWindow: row.maxContext,
    maxOutputTokens: row.output,
    images: row.image !== false,
    inputModalities: row.image === false ? ["text"] : ["text", "image"],
    reasoning: !image && row.efforts.length > 0,
    reasoningEfforts: image ? [] : row.efforts,
    serviceTiers: image ? [] : row.serviceTiers.map((t) => (t === "fast" ? "priority" : t)),
    toolCall: !image,
    supportsJsonSchemaOutput: !image,
    ...(image ? { supportsResponsesImageGeneration: true } : {}),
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
function principal(grant, context, service) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        context.connectionId,
        grant.identityKey,
        grant.accountId,
        context.requestWorkspaceKey,
        context.requestSessionKey,
        service,
      ]),
    )
    .digest("hex");
}

export function createDriver({ fetch: transport, oauth, unconfirmedPendingTtlMs }) {
  const lifetime = new AbortController();
  const sessions = new AeonChildSessionManager(
    unconfirmedPendingTtlMs === undefined ? undefined : { unconfirmedPendingTtlMs },
  );
  const idleListeners = new Set();
  // Host 在请求中传入所选账号模型，独立网关复用本驱动最近发现的目录。
  const catalogs = new Map();
  let leaseTimer;
  sessions.pendingChanged = () => {
    clearTimeout(leaseTimer);
    if (!sessions.pendingTurns.size) {
      for (const listener of idleListeners) listener();
      return;
    }
    const deadlines = [...sessions.pendingTurns.values()]
      .filter((p) => !p.inFlight)
      .map((p) => sessions.pendingDeadline(p));
    if (deadlines.length)
      leaseTimer = setTimeout(
        () => sessions._prune(),
        Math.max(1, Math.min(...deadlines) - Date.now() + 1),
      ).unref();
  };
  const join = (...signals) => AbortSignal.any([lifetime.signal, ...signals.filter(Boolean)]);
  const fetchImpl = (url, init) =>
    transport(url, { ...init, signal: join(init.signal), redirect: "error" });
  async function access(context, signal, service) {
    signal.throwIfAborted();
    const grant = await oauth.codex.fresh({ ...context, signal });
    signal.throwIfAborted();
    if (!grant?.access) throw new Error("Lemon Codex requires sign-in");
    return {
      accessToken: grant.access,
      accountId: grant.accountId,
      principalKey: principal(grant, context, service),
      catalogKey: JSON.stringify([context.connectionId, grant.identityKey, grant.accountId]),
      isFedramp: grant.isFedramp,
    };
  }
  async function catalog(context) {
    const signal = join(context.signal);
    const cred = await access(context, signal);
    let data;
    try {
      data = (await listLiveModels(cred, { fetchImpl, signal })).filter(
        (row) => !isRetiredModel(row.id),
      );
    } catch (error) {
      signal.throwIfAborted();
      if (error.httpStatus && error.httpStatus < 500) throw error;
      data = undefined;
    }
    signal.throwIfAborted();
    // 厂商明确给出的空目录是账号事实，只有暂时不可用时才使用标记过的静态目录。
    if (data?.length === 0) {
      catalogs.delete(cred.catalogKey);
      return { rows: [], fallback: false };
    }
    const rows = data ?? DEFAULT_MODELS.filter((row) => !isRetiredModel(row.id));
    const ids = new Set(rows.map((row) => row.id));
    const models = [...rows, ...DEFAULT_IMAGE_MODELS.filter((row) => !ids.has(row.id))].map(
      (row) => ({
        ...row,
        maxContext: windowLimit(row.id, row.maxContext ?? row.context),
      }),
    );
    if (data) catalogs.set(cred.catalogKey, new Map(models.map((row) => [row.id, toModel(row)])));
    return { rows: models, fallback: data === undefined };
  }
  async function modelCatalog(context) {
    const { rows, fallback } = await catalog(context);
    return { models: rows.map(toModel), fallback };
  }
  return {
    routingSingleAttempt: true,
    concurrentAccountRequests: true,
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
        return Response.json(
          buildModelsListResponse((await catalog({ ...context, signal })).rows, {
            maxContextWindow: true,
          }),
        );
      const image = ["/v1/images/generations", "/v1/images/edits"].includes(path);
      const route = routes.get(path);
      if (request.method !== "POST" || (!image && !route))
        return failure(404, "Unsupported Lemon Codex endpoint");
      const [protocol, parse] = route || ["chat"];
      try {
        const service = request.headers.get("x-codex-aeon-service") || "orbit_cca";
        if (!services.has(service)) return failure(400, "Unsupported Lemon Codex service");
        const opts = {
          sessionManager: sessions,
          fetchImpl,
          signal,
          imageRoute: request.headers.get("x-codex-image-route")?.trim().toLowerCase() || "auto",
          backendModel: request.headers.get("x-codex-image-backend")?.trim(),
        };
        if (opts.backendModel && isRetiredModel(opts.backendModel)) return retiredModelFailure();
        const headerServiceTier = request.headers.get("x-codex-service-tier");
        if (image) {
          const data = await parseImageRequestPayload({
            contentType: request.headers.get("content-type") || "",
            rawBody: new Uint8Array(await request.arrayBuffer()),
            isEdit: path.endsWith("edits"),
          });
          if (isRetiredModel(data.model)) return retiredModelFailure();
          return await executeImageGenerationRequest(data, await access(context, signal, service), {
            ...opts,
            serviceTier: normalizeServiceTier(headerServiceTier),
          });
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
        if (isRetiredModel(body.model)) return retiredModelFailure();
        // 空数组本会被原格式转换器补成空格并发出计费请求，必须在转换前验证。
        const input = protocol === "responses" ? body.input : body.messages;
        if (
          !(Array.isArray(input) && input.length > 0) &&
          !(protocol === "responses" && typeof input === "string" && input.trim())
        )
          return failure(400, "Input is required");
        const cred = await access(context, signal, service);
        const modelId = stripProviderPrefix(body.model);
        const row =
          context.requestModel?.id === modelId
            ? context.requestModel
            : catalogs.get(cred.catalogKey)?.get(modelId);
        const limit = windowLimit(modelId, row?.maxContextWindow ?? row?.contextWindow);
        const parsed = parse(body, {
          defaultEffort:
            VALID_EFFORTS.findLast(
              (level) => !row?.reasoningEfforts || row.reasoningEfforts.includes(level),
            ) ?? "medium",
          headerEffort: request.headers.get("x-codex-reasoning-effort"),
          headerServiceTier,
          modelContextWindow: limit,
          // 小于协议可指定的最小窗口时，按目录裁剪历史，预热使用厂商默认值。
          observedContextWindow: limit < 32000 ? Math.floor(limit * 0.95) : undefined,
          // Headers.get 缺省返回 null，而协议把 null 解释成明确关闭大窗口。
          headerContextWindow:
            limit < 32000 ? null : (request.headers.get("x-codex-context-window") ?? undefined),
          reasoningSummary: true,
        });
        const first = parsed.filteredTurns.find((turn) => turn.text?.trim() || turn.images?.length);
        if (!first) return failure(400, "A text or image input is required");
        // 助手回复或工具记录只能证明存在上轮，无法替代重建线程所需的用户问题。
        parsed.canReplayFullHistory &&= first.role === "user" || first.isCompaction === true;
        if (!context.requestSessionKey) parsed.conversationPrefixHash = null;
        const chain = sessions.getChain(parsed.previousResponseId, cred);
        if (parsed.previousResponseId && chain?.requestedModel !== parsed.model)
          return failure(409, "Previous response expired or belongs to another session or model");
        // 无效输出格式由协议层直接返回 400，不能提前消耗排队输入的交接资格。
        if (parsed.toolResults?.length && !parsed.outputSchemaError) {
          const pending = sessions.matchPendingToolResults(cred, parsed.toolResults);
          const received = new Set(parsed.toolResults.map((result) => result.callId));
          if (received.has("") || received.size !== parsed.toolResults.length)
            return failure(409, "Missing or duplicate tool result ID");
          parsed.canReplayFullHistory =
            parsed.canReplayFullHistory && completeToolBatch(protocol, input, received);
          if (pending) {
            const turnKey = context.requestTurnKey?.trim();
            if (
              protocol === "responses" &&
              turnKey &&
              context.requestSessionKey?.trim() &&
              received.size === pending.calls.size &&
              [...received].every((id) => pending.calls.has(id))
            )
              parsed.replySource = () => replySource(input, parsed, turnKey);
            parsed.detachedFrom = sessions.claimQueuedInput(
              pending,
              parsed,
              context.allowDetachedToolContinuation,
            );
            if (parsed.detachedFrom) {
              parsed.toolResults = [];
              parsed.replySource = undefined;
            } else if (
              pending.requestedModel !== parsed.model ||
              (chain && chain.threadId !== pending.threadId) ||
              !sessions.acceptsToolResults(pending, parsed.toolResults)
            ) {
              // 原因：异常轮次残留的 pendingTurns TTL 长达 10 分钟；用户开启新回合、rewind/改写或切换模型时，
              // translator 倒扫历史 tool_result 仍会命中该空闲旧 pending 并因结果/模型失配持续报 409。
              // 修复依据：严格保留并发在途（inFlight）、发后未知（unconfirmed）、显式响应链（chain）及无宿主授权的
              // 409 防护；仅当旧 pending 空闲且非 unconfirmed、无 chain、宿主授权 detached 恢复且历史完整时退役旧 pending。
              const canRetireStalePending =
                !pending.inFlight &&
                !pending.unconfirmed &&
                !chain &&
                context.allowDetachedToolContinuation === true &&
                parsed.canReplayFullHistory === true;
              if (canRetireStalePending) {
                sessions.clearPendingTurn(pending.threadId);
              } else {
                // 继续请求仍受首次失败的保护期限约束。保留不可重发的类别，仅提示剩余时间。
                if (pending.unconfirmed)
                  return failure(
                    409,
                    pending.unconfirmed.messageForRemaining(
                      sessions.pendingDeadline(pending) - Date.now(),
                    ),
                    pending.unconfirmed.errorCode,
                  );
                return failure(409, "Tool results do not match the active turn");
              }
            } else {
              const toolsExplicitlyCleared =
                parsed.toolChoiceNone === true ||
                (Array.isArray(body.tools) &&
                  body.tools.length === 0 &&
                  (pending.toolMetaMap?.size ?? 0) > 0);
              // 回执 ID 已失效时仍由原批次核验是否已部分送达，禁用工具不代表可以重发。
              if (
                toolsExplicitlyCleared &&
                parsed.canReplayFullHistory &&
                !pending.requestMissing
              ) {
                // 原因：已挂起线程在首轮建链时已注册动态工具表，续写回传工具结果无法卸载已注册工具，模型在收口步仍会继续发工具调用；
                // 修复依据：在核验通过当前活跃工具租约后主动释放挂起回合，切入 dynamicTools=[] 的无工具线程完成纯文本收口。
                sessions.clearPendingTurn(pending.threadId);
                if (parsed.previousResponseId) {
                  sessions.deleteChain(parsed.previousResponseId);
                  parsed.previousResponseId = "";
                  parsed.chainedInputItems = null;
                }
              } else if (parsed.toolChoiceNone === true && parsed.toolResults.length > 0) {
                const lastRes = parsed.toolResults[parsed.toolResults.length - 1];
                const directive =
                  "\n\n[System directive: Tool execution is disabled for this turn (tool_choice=none). Do NOT invoke any tools; respond directly in plain text.]";
                if (typeof lastRes.content === "string") lastRes.content += directive;
              }
            }
          } else if (
            chain ||
            !context.allowDetachedToolContinuation ||
            !parsed.canReplayFullHistory
          ) {
            // 带响应 ID 的增量续写会丢掉历史调用名和参数，不能借用无关线程冷恢复。
            return failure(409, "No matching tool turn or complete history");
          }
        }
        return await executeProtocolRequest(parsed, cred, {
          ...opts,
          warmPool: false,
          aeonThreadSource: "aeon",
          aeonServiceName: service,
        });
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof UnconfirmedToolAcknowledgementError)
          return failure(409, error.message, error.errorCode);
        return buildProtocolErrorResponse(protocol, error);
      }
    },
    dispose() {
      lifetime.abort();
      clearTimeout(leaseTimer);
      idleListeners.clear();
      catalogs.clear();
      sessions.pendingChanged = undefined;
      sessions.clear();
    },
  };
}
