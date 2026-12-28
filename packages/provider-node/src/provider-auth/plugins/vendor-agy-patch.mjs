import { patchAgyDecember } from "./vendor-agy-december-patch.mjs";
import { patchAgyP1 } from "./vendor-agy-p1-1218-patch.mjs";
import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";
import { patchAgyReads } from "./vendor-agy-read-patch.mjs";
import { patchAgyStartup } from "./vendor-agy-startup-patch.mjs";
import { patchAgyToolContinuation } from "./vendor-agy-tool-continuation-patch.mjs";
import { patchAgyPerf } from "./vendor-agy-perf-patch.mjs";
import { patchAgyUsage } from "./vendor-agy-usage-patch.mjs";
import {
  patchAgyAccountUnified,
  patchAgySigninUnified,
  patchAgyUsageLimit,
} from "./vendor-agy-1218-patch.mjs";

/** 保留原 ACP / MCP 协议，安装、身份和派发政策由 LCode 原 owner 决定。 */
export function patchAgy(path, source) {
  if (!path.startsWith("agy-cli/")) return source;
  source = patchAgyReads(path, source);
  // 独立应用的会话文件不能与正在运行的 Magpie 互相接管。
  source = source.replaceAll('"magpie-agy-bridge"', '"lcode-agy-bridge"');
  // 托管 CLI 与账号会话一样属于 LCode，不能覆盖 Magpie 的私有安装。
  if (path === "agy-cli/platform.mjs")
    return source.replaceAll('"magpie-agy-cli"', '"lcode-antigravity-cli"');
  if (path === "agy-cli/account.mjs") return patchAgyAccountUnified(source);
  if (path === "agy-cli/signin.mjs") {
    source = patchAgySigninUnified(source);
    source = replacePinned(
      source,
      '    return "raw" in v ? emailOf(v.raw) : ""',
      '    if (v.issue) throw Object.assign(new Error(v.issue), { code: v.issue })\n    return "raw" in v ? emailOf(v.raw) : ""',
    );
    source = replacePinned(
      source,
      '  } catch {\n    return ""\n  }',
      '  } catch (error) {\n    if (error?.code === "OAUTH_AGY_KEYRING_REQUIRED") throw error\n    return ""\n  }',
    );
    return patchAgyPerf(
      path,
      replacePinned(
        source,
        "export function cannotSignIn(s) {",
        `// 根因：storedEmail 将 readStoredValue 的瞬态 unknown（锁屏/超时）与 missing 一律返回空串，
// 导致 agy-cli.mjs 的 identity() 将瞬态读取失败误判为 signIn="expired" 持久化落盘。
// 修复依据：导出保留三态语义的 readStoredIdentity，并在非 unknown 读取时反哺 reads 缓存避免二次查钥匙串。
export async function readStoredIdentity(opts) {
  const v = await readStoredValue(opts)
  if (!opts?.exec && ("raw" in v || v.state === "missing")) {
    const homeKey = opts && "home" in opts ? opts.home : currentHome()
    const slot = readsOf(homeKey)
    const now = Date.now()
    slot.cached = { at: now, value: "raw" in v ? parseStored(v.raw, now) : v }
  }
  if (v.issue) throw Object.assign(new Error(v.issue), { code: v.issue })
  if ("raw" in v) {
    const parsed = parseStored(v.raw)
    if (parsed.state === "missing") return { state: "missing", email: "" }
    if (parsed.state === "unknown") return { state: "unknown", email: "" }
    return { state: "present", email: emailOf(v.raw) }
  }
  return { state: v.state === "missing" ? "missing" : "unknown", email: "" }
}

export function cannotSignIn(s) {
  if (s?.issue === "OAUTH_AGY_KEYRING_REQUIRED") return "agy keyring is not readable"`,
      ),
    );
  }
  if (path === "agy-cli/cloak.mjs")
    return 'export const outgoing = value => value; export const cloakUser = value => value; export const turnsAway = () => false; export const hint = () => "";';
  if (path === "agy-cli/step-usage.mjs")
    return replacePinned(
      source,
      "createRequire(import.meta.url)",
      "createRequire(process.execPath)",
    );
  if (path === "agy-cli/usage.mjs") return patchAgyUsage(path, source);
  if (path !== "agy-cli/index.mjs") return source;
  source = patchAgyUsageLimit(source);
  // 根因：原先按 [home, printOnly] 拆成两套 usageReader，导致后台刷新触发 held 退避后，
  // 设置页手动刷新（printOnly=true）即使成功恢复也无法清除后台 Reader 的退避状态。
  // 修复依据：每个 home 共享单一 usageReader；printOnly=true 绕过 held 并在成功后统一清零。
  source = replacePinned(
    source,
    'function readUsageOf(home) {\n  const key = home ?? ""',
    'function readUsageOf(home, options = {}) {\n  const key = home ?? ""',
  );
  source = replacePinned(
    source,
    "return inAccount(home, () => read())",
    "return inAccount(home, () => read(options))",
  );
  source = replacePinned(
    source,
    "usage: async (getAuth) => readUsageOf(await homeOfAuth(getAuth))",
    "usage: async (getAuth, _provider, options) => readUsageOf(await homeOfAuth(getAuth), options)",
  );
  // 纯图像型号也可能出现在 ACP offer，聊天目录和别名路由必须同时过滤。
  source = replacePinned(
    source,
    "list = list.filter(model => !isOrchestrator(model))",
    'list = list.filter(model => !isOrchestrator(model) && model.id !== "gemini-3.1-flash-image" && modelFamilyId(model) !== "gemini-3.1-flash-image")',
  );
  // 厂商可在不更换客户端路径的情况下更改套餐提供的模型；按当前账号和最近一次真实声明计时。
  source = replacePinned(
    source,
    "      offeredStale: false,",
    "      offeredStale: false,\n      offeredAt: null,",
  );
  source = replacePinned(
    source,
    "  ms().offeredStale = false\n  const names",
    "  ms().offeredStale = false\n  ms().offeredAt = Date.now()\n  const names",
  );
  source = replacePinned(
    source,
    "  ms().offeredStale = false\n  ms().offeredProbePromise",
    "  ms().offeredStale = false\n  ms().offeredAt = null\n  ms().offeredProbePromise",
  );
  source = replacePinned(
    source,
    "function probeOfferedOnce(agyPath) {",
    "function probeOfferedOnce(agyPath) {\n  if (ms().offeredAt !== null && Date.now() - ms().offeredAt >= 60 * 60 * 1000) ms().offeredStale = true",
  );
  // agy 将未声明字段的开放对象当成封闭对象，只在递归修整后的发送副本上明确其原始语义。
  source = replacePinned(
    source,
    "  sanitizePatternFields(out)\n  return out",
    `  sanitizePatternFields(out)
  const emptyMap = value => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0
  const object = resolvedType === "object" || (out.type === undefined && emptyMap(out.properties))
  if (object && (out.properties === undefined || emptyMap(out.properties)) &&
      (out.patternProperties === undefined || emptyMap(out.patternProperties)) && out.additionalProperties === undefined &&
      (out.unevaluatedProperties === undefined || out.unevaluatedProperties === true)) {
    out.additionalProperties = true
  }
  return out`,
  );
  source = replacePinnedRegion(
    source,
    "const CLIENT_INFO = (() => {",
    "const AGENT_NAME",
    'const CLIENT_INFO = { name: "lcode-agy-bridge", version: "0.1.95" }\n',
  );
  source = replacePinned(
    source,
    'fileURLToPath(new URL("./mcp-server.mjs", import.meta.url))',
    "globalThis.__lcodeAgyMcpPath",
  );
  source = replacePinned(source, "  keepAgyCurrent(findAgy)", "");
  // LCode 已单独提供「读取当前 agy 登录态」。Google 登录若沿用目录探测成功的短路，
  // 会再次导入已有状态，用户无法从主账号入口主动请求原生浏览器授权。
  source = replacePinned(
    source,
    '            if ((await probeSignedIn(agy)).ok) {\n              return { url: "", instructions: "", method: "auto", callback: async () => signedInAs() }\n            }\n',
    "",
  );
  // Linux/macOS 同样可能运行 Electron Helper；不能仅修 Windows 或依赖 agy 继承 Host 环境。
  source = replacePinned(
    source,
    "`#!/bin/sh\\nexec ${shellQuote(process.execPath)} ${shellQuote(MCP_SERVER_PATH)}\\n`",
    "globalThis.__lcodeAgyMcpShell(process.execPath, MCP_SERVER_PATH)",
  );
  source = replacePinnedRegion(
    source,
    "async function windowsNcDir() {",
    "// A build no host has started",
    "async function windowsNcDir() { return globalThis.__lcodeAgyWindowsNcDir() }\n\n",
  );
  // 上游会猜测同系列替代型号，却仍在响应中显示原型号；只接受目录及其声明的档位。
  source = replacePinnedRegion(
    source,
    "function resolveCatalogAlias(catalog, model) {",
    "function resolveAgyModel(",
    `function resolveCatalogAlias(catalog, model) {
  if (!model || catalog.routes.has(model) || catalog.rawIds?.has(model)) return { id: model, inlineEffort: "" }
  const match = /^(.*)-(minimal|low|medium|high|xhigh|max)$/i.exec(model)
  if (match && catalog.routes.get(match[1])?.efforts.includes(match[2].toLowerCase()))
    return { id: match[1], inlineEffort: match[2].toLowerCase() }
  return { id: model, inlineEffort: "" }
}

`,
  );
  // 裸空 EOF 与只有 thinking 一样不能冒充成功正文。
  source = replacePinned(
    source,
    "    return this.thoughtSinceCall || this.invalidOutput",
    "    return true",
  );
  // 空回复必须归还原 Runner；不能偷偷再发一个 prompt。
  source = replacePinnedRegion(
    source,
    "          if (!turn.emptyAsked) {",
    '          throw new AgentTurnError("agy bridge: the model ended its reply twice',
    "",
  );
  // 原因：流式 SDK 只保留 error.type 和 message，通用 api_error 会让空结束被判为不可重试。
  // 只给已排除拒绝、工具延期和取消的 emptyEnding 打标，重试仍由 Runner 准入和计数。
  source = replacePinned(
    source,
    `          throw new AgentTurnError("agy bridge: the model ended its reply twice with no text and no tool call" +
            (turn.invalidOutputSeen ? " (agy: Model produced invalid output)" : "") +
            "; send the request again, or try another model")`,
    `          const code = "OAUTH_AGY_EMPTY_RESPONSE"
          throw Object.assign(new AgentTurnError("agy bridge: the model ended its reply with no text and no tool call" +
            (turn.invalidOutputSeen ? " (agy: Model produced invalid output)" : "") +
            "; send the request again, or try another model", code), { code })`,
  );
  // 修复：工具超过 150s 触发 MCP defer 且 agy 提前结束本轮 prompt 时，不能在后台杀掉进程（否则客户端提交
  // tool_result 时租约已空必报 409）。保持 turn/proc 存活并等待客户端下一次已准入 HTTP tool_result 唤醒
  // waitLate()，仅在无已准入流或结果未就绪时拒绝自发二次 prompt。
  source = replacePinned(
    source,
    "        await turn.waitLate()\n        for (const call of late) call.lateDelivered = true",
    `        await turn.waitLate()
        if (!turn.attached || late.some((call) => !call.result)) {
          throw new AgentTurnError("agy bridge: a delayed tool result needs a new admitted client turn")
        }
        for (const call of late) call.lateDelivered = true`,
  );
  // agy 可能在续轮直接复述调用记录。只在终止时识别这类正文，不执行、不重发。
  source = replacePinned(
    source,
    "function makeAnthropicStream(proc, turn, body, msgId, signal, step = turn.registerResponse(body)) {",
    String.raw`function isTextOnlyToolContinuation(body, responseContent) {
  const previous = body.messages?.at(-1)
  if (previous?.role !== "user" || !Array.isArray(previous.content) ||
      !previous.content.some((block) => block?.type === "tool_result") || !body.tools?.length) return false
  const text = responseContent.filter((block) => block.type === "text").map((block) => block.text).join("")
  const lines = text.split(/\r?\n/u).filter((line) => line.trim())
  return lines.length > 0 && lines.every((line) => {
    const match = /^\[tool call ([^\s\]]+) id=[^\s\]]+ args=\{.*\}\]$/u.exec(line.trimEnd())
    return match && body.tools.some((tool) => tool.name === match[1])
  })
}

function makeAnthropicStream(proc, turn, body, msgId, signal, step = turn.registerResponse(body)) {`,
  );
  source = replacePinned(
    source,
    "          const event = await turn.next()\n          if (finished) return",
    `          let event = await turn.next()
          if (finished) return
          if (event.type === "result" && event.result.stopReason === "end_turn") {
            closeBlock()
            if (isTextOnlyToolContinuation(body, responseContent)) {
              event = {
                type: "error",
                error: Object.assign(new AgentTurnError(
                  "Antigravity returned tool calls as text. No tools were executed for this response.",
                  "invalid_request_error",
                ), { keepProcess: false, noRetry: true }),
              }
            }
          }`,
  );
  source = replacePinned(
    source,
    '  const out = { type, message: String(error?.message ?? error) }\n  if (type === "invalid_request_error") out.status = 400',
    `  const out = { type, message: String(error?.message ?? error) }
  if (typeof error?.code === "string" && error.code) out.code = error.code
  if (type === "OAUTH_AGY_EMPTY_RESPONSE") out.status = 502
  if (type === "OAUTH_AGY_TURN_OUTPUT_TIMEOUT") out.status = 504
  if (type === "invalid_request_error") out.status = out.code = 400`,
  );
  // 根因：agy 输出静默 300s 触发 TURN_TIMEOUT_MS 时原实现仅抛出通用 api_error，
  // 经 @ai-sdk/anthropic SSE schema 过滤后在零可见输出前会落成 unknown(retryable=false)。
  // 修复依据：仅对 !waitingForTools 的输出超时标注固定 kind/code=OAUTH_AGY_TURN_OUTPUT_TIMEOUT，
  // 透传到 SSE error.type 与非流式 HTTP 504，供 Adapter 识别为可重试超时。
  source = replacePinned(
    source,
    `      this.proc.timeoutTurn(this, new Error(
        \`agy bridge: timed out \${what} after \${timeout}ms; stderr tail: \${this.proc.stderrTail.trim() || "(empty)"}\`,
      ))`,
    `      this.proc.timeoutTurn(this, Object.assign(new Error(
        \`agy bridge: timed out \${what} after \${timeout}ms; stderr tail: \${this.proc.stderrTail.trim() || "(empty)"}\`,
      ), waitingForTools ? {} : { kind: "OAUTH_AGY_TURN_OUTPUT_TIMEOUT", code: "OAUTH_AGY_TURN_OUTPUT_TIMEOUT" }))`,
  );
  return patchAgyP1(
    patchAgyDecember(patchAgyPerf(path, patchAgyToolContinuation(patchAgyStartup(source)))),
  );
}
