import { createHmac, randomBytes } from "node:crypto";
import type { ToolExecutionContext } from "../types.js";

const secret = randomBytes(32);

type Observation = { start: number; digest?: string; failure?: string };
const recent = new Map<string, Observation>();
// 只记录不可逆摘要，迟到的旧请求不能覆盖较新的观察。历史仅提示复核，不能替代实时查询。
export function observeLookup(
  context: ToolExecutionContext,
  filePath: string,
  input: { operation: string },
) {
  const key = createHmac("sha256", secret)
    .update(JSON.stringify([evidenceKey(context, filePath), input]))
    .digest("hex");
  const prior = recent.get(key);
  const current: Observation = { start: performance.now() };
  const enabled = !!context.sessionId && input.operation !== "workspaceDiagnostics";
  if (enabled) {
    recent.delete(key);
    if (recent.size >= 128) recent.delete(recent.keys().next().value!);
    recent.set(key, current);
  }
  return (outcome: import("@lcode/shared").LspToolResult | string) => {
    if (!enabled || recent.get(key) !== current) return;
    if (typeof outcome === "string") {
      if (
        !["timeout", "busy", "server_error", "unsupported_operation", "unavailable"].includes(
          outcome,
        )
      )
        return;
      current.failure = outcome;
    } else if (outcome.status !== "partial" && !outcome.additionalResults && outcome.locations) {
      current.digest = createHmac("sha256", secret)
        .update(JSON.stringify(outcome.locations))
        .digest("hex");
    }
    if (!prior || current.start - prior.start > 120000) return;
    if (current.failure && prior.failure === current.failure)
      return "Repeated failure. Change the query or use same-member Grep and Read.";
    if (current.digest && prior.digest && prior.digest !== current.digest)
      return "Results differ from the previous lookup. Check source changes, project readiness and symbol identity before editing.";
    return;
  };
}

export function evidenceKey(context: ToolExecutionContext, filePath: string) {
  return JSON.stringify([
    context.sessionId,
    context.workspaceIdentity?.trim() || context.workspaceRoot,
    context.workspaceRoot,
    context.remoteSessionId,
    context.lspMemberId,
    filePath,
  ]);
}

// 目标服务的摘要只描述编辑内容。再绑定当前 CLI 进程、会话和原始请求，阻止跨成员复用。
export function previewDigest(
  context: ToolExecutionContext,
  filePath: string,
  operation: string,
  line: number,
  character: number,
  query: string,
  digest: string,
) {
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([evidenceKey(context, filePath), operation, line, character, query, digest]),
    )
    .digest("hex");
}
