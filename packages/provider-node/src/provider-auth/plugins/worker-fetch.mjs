import { geminiRequest, codeAssistResponse } from "../native/google-wire.ts";
import { prepareToolSchemas } from "../native/tool-schema.ts";
import { createHash, randomUUID } from "node:crypto";

export async function fetchPluginModel({
  channel,
  hooks,
  provider,
  loader,
  model,
  request: r,
  requestSessionKey,
  requestWorkspaceKey,
  requestTurnKey,
  signal,
  singleAttempt,
}) {
  const headers = new Headers(r.headers);
  for (const [key, value] of Object.entries(loader.headers ?? {}))
    if (!headers.has(key)) headers.set(key, value);
  let body = r.body ? new TextDecoder().decode(r.body) : undefined;
  let payload = body ? JSON.parse(body) : {};
  // 内部任务关联只能来自 Host 上下文，不能信任请求 JSON 中同名字段。
  const workbuddy = channel === "workbuddy" || channel === "workbuddy-ai";
  if (["qoder", "qoder-cn", "qoder-team"].includes(channel) || workbuddy)
    delete payload.__lcode_task_key;
  const addresses = [loader.baseURL, provider.api, model?.api?.url, model?.provider?.api].filter(
    Boolean,
  );
  const target = new URL(r.url);
  if (
    r.method !== "POST" ||
    !addresses.some((base) => new URL(base).origin === target.origin) ||
    !/\/(messages(?:\/count_tokens)?|chat\/completions|responses)$/.test(target.pathname)
  )
    throw new Error("Request is outside this provider's model endpoint");
  // Responses 同样要求 object 根；Factory 的 Messages 保留已有包装/解包。
  const messages = /\/messages(?:\/count_tokens)?$/.test(target.pathname);
  const responses = target.pathname.endsWith("/responses");
  if (!(messages && channel === "factory")) {
    payload = prepareToolSchemas(
      payload,
      messages ? "anthropic-messages" : responses ? "openai-responses" : "openai-chat-completions",
      {
        objectRoots: true,
        oneOfAsAnyOf: channel === "cline",
      },
    );
    body = JSON.stringify(payload);
  }
  const sessionID = headers.get("x-lcode-session-id");
  headers.delete("x-lcode-session-id");
  if (channel === "aws-quick") {
    // 社区插件的亲和头来自调用者时会跨 Host 复用线程；只接收完整 Host 作用域的哈希。
    for (const name of [
      "x-lcode-quick-scope",
      "x-magpie-session",
      "session_id",
      "x-session-id",
      "x-session-affinity",
      "x-client-request-id",
      "x-thread-id",
      "x-conversation-id",
    ])
      headers.delete(name);
    headers.set(
      "x-lcode-quick-scope",
      createHash("sha256")
        .update(requestSessionKey?.trim() || randomUUID())
        .digest("hex"),
    );
  }
  if (channel === "factory") {
    // 厂商会话原来共用进程 ID；只接收 Host 完整作用域，先哈希再交插件，避免截断长 workspace 前缀串会话。
    for (const name of [
      "x-magpie-factory-conversation",
      "x-magpie-session",
      "x-magpie-subagent",
      "x-opencode-session",
      "x-session-id",
    ])
      headers.delete(name);
    headers.set(
      "x-magpie-factory-conversation",
      createHash("sha256")
        .update(requestSessionKey?.trim() || randomUUID())
        .digest("hex"),
    );
  }
  // Cursor 的原 Run 与工具句柄必须按 Host 身份隔离，不能让调用者 header/body 借用其他工作区。
  if (channel === "cursor") {
    headers.delete("x-magpie-cursor-session");
    payload.prompt_cache_key = createHash("sha256")
      .update(requestSessionKey?.trim() || randomUUID())
      .digest("hex");
    headers.set("x-magpie-cursor-session", payload.prompt_cache_key);
    body = JSON.stringify(payload);
  }
  if (channel === "antigravity-cli") {
    // ACP 会话只使用原 Host 的 workspace / remote / session 关联；不按提示词猜会话。
    for (const key of [
      "x-magpie-session",
      "x-magpie-subagent",
      "x-session-id",
      "x-opencode-session",
      "x-opencode-session-id",
    ])
      headers.delete(key);
    headers.set(
      "x-magpie-session",
      createHash("sha256")
        .update(requestSessionKey?.trim() || randomUUID())
        .digest("hex"),
    );
  }
  if (channel === "opencode-zen-free") {
    // 厂商项目和会话只接受原 Host 的身份事实，调用者 header 不能探测或借用其他工作区。
    for (const key of [
      "x-opencode-project",
      "x-opencode-session",
      "x-opencode-session-id",
      "x-session-affinity",
      "x-session-id",
    ])
      headers.delete(key);
    headers.set(
      "x-opencode-project",
      createHash("sha256")
        .update(requestWorkspaceKey?.trim() || randomUUID())
        .digest("hex"),
    );
  }
  // 使用 Host 原会话事实，不能按首条提示词把不同 workspace/session 合成同一厂商会话。
  if (["qoder", "qoder-cn", "qoder-team"].includes(channel) && requestSessionKey?.trim()) {
    payload.prompt_cache_key = requestSessionKey;
    if (requestTurnKey?.trim())
      payload.__lcode_task_key = createHash("sha256")
        .update(JSON.stringify([requestSessionKey, requestTurnKey]))
        .digest("hex");
    body = JSON.stringify(payload);
  }
  if (workbuddy) {
    // 私有 header/body 不能由调用者伪造会话事实；Host 已冻结 workspace/remote/session/turn。
    for (const name of [
      "x-magpie-workbuddy-session",
      "x-conversation-id",
      "x-conversation-request-id",
      "x-lcode-workbuddy-turn",
      "x-lcode-workbuddy-session",
    ])
      headers.delete(name);
    // 仅 Host 的稳定会话键可跨进程重用；客户端自带的内部头已清除。
    if (requestSessionKey?.trim())
      headers.set(
        "x-lcode-workbuddy-session",
        createHash("sha256")
          .update(JSON.stringify([channel, requestSessionKey]))
          .digest("hex"),
      );
    if (requestSessionKey?.trim() && requestTurnKey?.trim())
      headers.set(
        "x-lcode-workbuddy-turn",
        createHash("sha256")
          .update(JSON.stringify([requestSessionKey, requestTurnKey]))
          .digest("hex"),
      );
    body = JSON.stringify(payload);
  }
  const scopedChannel = [
    "qoder",
    "qoder-cn",
    "qoder-team",
    "trae-cn",
    "trae-global",
    "workbuddy",
    "workbuddy-ai",
    "opencode-zen-free",
  ].includes(channel);
  const providerSession =
    channel === "factory"
      ? headers.get("x-magpie-factory-conversation")
      : channel === "cursor"
        ? payload.prompt_cache_key
        : scopedChannel && requestSessionKey?.trim()
          ? createHash("sha256").update(requestSessionKey).digest("hex")
          : channel === "opencode-zen-free"
            ? randomUUID()
            : sessionID;
  if (providerSession && hooks["chat.headers"]) {
    const output = { headers: {} };
    await hooks["chat.headers"](
      {
        sessionID: providerSession,
        model: { ...model, id: payload.model, providerID: provider.id },
        provider: { info: provider, source: "custom", options: loader },
      },
      output,
    );
    for (const [key, value] of Object.entries(output.headers)) headers.set(key, value);
  }
  const google =
    channel === "zed" &&
    ((model?.api?.npm ?? model?.provider?.npm ?? provider.npm)?.includes("google") ||
      String(payload.model).startsWith("gemini"));
  if (google) {
    body = JSON.stringify(geminiRequest(payload));
    target.pathname =
      new URL(loader.baseURL).pathname.replace(/\/$/, "") +
      "/models/" +
      encodeURIComponent(payload.model) +
      ":streamGenerateContent";
    target.search = "?alt=sse";
  }
  signal.throwIfAborted();
  const request = new Request(target, { method: r.method, headers, body, signal });
  let response;
  try {
    response = await loader.fetch(request, {
      method: r.method,
      headers,
      body,
      signal,
      routingSingleAttempt: !!singleAttempt,
    });
  } catch (error) {
    if (!singleAttempt?.violated) throw error;
    response = singleAttempt.failure();
  }
  if (singleAttempt?.violated) {
    await response.body?.cancel();
    response = singleAttempt.failure();
  }
  response = singleAttempt?.preserve(response) ?? response;
  return {
    response: google
      ? codeAssistResponse(response, payload.model, payload.stream === true, signal)
      : response,
    signIn: response.headers.get("x-magpie-sign-in"),
  };
}
