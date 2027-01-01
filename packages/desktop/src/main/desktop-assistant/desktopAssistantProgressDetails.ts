import type {
  ConversationDelta,
  ConversationRow,
  ConversationSnapshot,
  PlanState,
} from "@lcode/shared/lcode-protocol-v4";

export interface ProgressDetails {
  planSummary?: string;
  toolSummary?: string;
  replySummary?: string;
  replyFull?: string;
}

const previewLimit = 512;
const fullReplyLimit = 8_192;
// 小窗可能浮在其他应用上。仅展示界面正文，遇到凭据、私有路径、代码块或内部标记就隐藏整条。
const privateMarker =
  /<\/?(?:think|analysis|reasoning|tool_call)|```|-----BEGIN |(?:api[-_ ]?key|password|passwd|passphrase|secret|token|credential|authorization|cookie|bearer|密码|口令|令牌|密钥|验证码)|(?:sk|rk|pk)-[\w-]|gh[pousr]_|\bAKIA[A-Z0-9]|https?:\/\/|[a-z]:[\\/]|\/(?:home|Users)\/|\S+@\S+|[A-Za-z0-9_+/-]{32,}/iu;

const internalTagRe =
  /<\s*(?:(\/)\s*)?(?:[|｜][\s|｜]*DSML[\s|｜]*([\w:-]*)|(?:antml:)?(function_calls|invoke|parameter|think|analysis|reasoning|tool_call)\b)[^<>]*>?/giu;
// 跨帧或字符上限恰好截断标签名时，仅隐藏尚未确认的末尾片段；下一次从原文重新投影。
const partialTagRe =
  /<\s*(?:\/\s*)?(?:[|｜][\s|｜]*[a-z]{0,3}|antml:[\w-]*|(?:inv|func|tool_|para)[\w-]*)$/iu;

function stripInternalBlocks(text: string): string {
  // 旧会话可能把整个工具调用作为文本返回。外层调用未闭合时，不能因内部 invoke 提前结束就露出其余脚本。
  const stack: string[] = [];
  let result = "";
  let offset = 0;
  for (const tag of text.matchAll(internalTagRe)) {
    if (!stack.length) result += text.slice(offset, tag.index);
    const name = (tag[2] ?? tag[3]!).toLowerCase();
    if (tag[1]) {
      if (stack.at(-1) === name) stack.pop();
    } else if (!tag[0].endsWith("/>")) {
      stack.push(name);
    }
    offset = tag.index + tag[0].length;
  }
  return stack.length ? result : result + text.slice(offset);
}
const fullReplySecretRe =
  /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)|(?:authorization\s*:\s*bearer|bearer)\s+\S+|(?:api[-_ ]?key|password|passwd|passphrase|secret|token|credential|cookie)\s*[:=]\s*\S+|(?:sk|rk|pk)-[\w-]{8,}|gh[pousr]_[\w-]{8,}|\bAKIA[A-Z0-9]{12,}/giu;

function prefix(text: string, limit = previewLimit): string {
  // 大回复必须断开对整串的引用。分帧可能恰好切开一个代理对，先保留 UTF-16 码元，到展示时再截断。
  if (text.length <= limit) return text;
  return Buffer.from(text.slice(0, limit), "utf16le").toString("utf16le");
}

export function progressPreview(text: string): string | undefined {
  const reply = prefix(text, fullReplyLimit);
  if (reply.search(internalTagRe) !== -1 || partialTagRe.test(reply)) return undefined;
  const value = prefix(text)
    .replace(/[\ud800-\udbff]$/, "")
    .toWellFormed()
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .trim();
  return value && !privateMarker.test(value) ? value : undefined;
}

/** 展开面板保留段落、普通路径和 URL，移除内部思考、伪工具调用并局部脱敏密钥。 */
export function fullReplyPreview(text: string): string | undefined {
  const cleaned = stripInternalBlocks(prefix(text, fullReplyLimit))
    .replace(partialTagRe, "")
    .replace(/[\ud800-\udbff]$/, "")
    .toWellFormed()
    .replace(/\r\n?/g, "\n")
    .replace(fullReplySecretRe, "[已脱敏]")
    .replace(/[^\S\n\t]+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, (ch) => (ch === "\n" ? "\n" : ch === "\t" ? "  " : ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!cleaned || /^(\[已脱敏\]|\s)+$/u.test(cleaned)) return undefined;
  return cleaned.length <= fullReplyLimit ? cleaned : prefix(cleaned, fullReplyLimit).trim();
}

function planPreview(plan: PlanState | null): string | undefined {
  if (!plan) return undefined;
  const current =
    plan.items.find((item) => item.status === "inProgress") ??
    plan.items.find((item) => item.status === "pending") ??
    plan.items.at(-1);
  return current && progressPreview(current.content);
}

const toolState = {
  inputStreaming: "…",
  pendingApproval: "?",
  running: "…",
  success: "✓",
  error: "!",
  cancelled: "×",
};

/** 每个绑定只保留当前轮次的有界显示片段。工具仅取标识符和状态，永远不投影其输入、输出或 display。 */
export function createProgressDetails() {
  let turn: string | undefined;
  let firstRowId = -1;
  let lastRowId = -1;
  let turnStartedAt: number | undefined;
  let planSummary: string | undefined;
  let tool: { rowId: number; summary?: string } | undefined;
  let reply: { rowId: number; text: string; streaming: boolean } | undefined;

  function reset() {
    turn = undefined;
    firstRowId = -1;
    lastRowId = -1;
    turnStartedAt = undefined;
    planSummary = undefined;
    tool = undefined;
    reply = undefined;
  }

  function projectRow(row: ConversationRow) {
    const rowTurn = row.productTurnId ?? row.turnId;
    if (rowTurn !== turn) {
      // 前一轮工具的迟到整行更新不得覆盖当前轮次。
      if (row.rowId <= lastRowId || !rowTurn) return;
      if (turn !== undefined) reset();
      turn = rowTurn;
      firstRowId = row.rowId;
    }
    lastRowId = Math.max(lastRowId, row.rowId);
    if (row.kind === "turnHeader") turnStartedAt = row.startedAt;
    if (row.kind === "toolCall" && (!tool || tool.rowId <= row.rowId)) {
      const name = /^[\p{L}\p{N}_.:-]{1,96}$/u.test(row.toolName) && progressPreview(row.toolName);
      tool = { rowId: row.rowId, summary: name ? name + " " + toolState[row.status] : undefined };
    }
    if (row.kind === "assistantText" && (!reply || reply.rowId <= row.rowId)) {
      reply = {
        rowId: row.rowId,
        text: prefix(row.text, fullReplyLimit),
        streaming: row.state === "streaming",
      };
    }
  }

  function updatePlan(plan: PlanState | null) {
    planSummary =
      plan && turnStartedAt !== undefined && plan.updatedAt < turnStartedAt
        ? undefined
        : planPreview(plan);
  }

  return {
    reset,
    snapshot(snapshot: ConversationSnapshot) {
      reset();
      for (const row of snapshot.rows.window) projectRow(row);
      updatePlan(snapshot.plan);
    },
    apply(deltas: readonly ConversationDelta[]) {
      let plan: PlanState | null | undefined;
      for (const delta of deltas) {
        switch (delta.op) {
          case "row.appended":
            projectRow(delta.row);
            break;
          case "row.upserted":
            // 与 V4 applyConversationDelta 保持一致，已截断或没有加载的行不能被 upsert 复活。
            if (delta.row.rowId === reply?.rowId || delta.row.rowId === tool?.rowId) {
              if (delta.row.rowId === reply?.rowId) reply = undefined;
              if (delta.row.rowId === tool?.rowId) tool = undefined;
              projectRow(delta.row);
            }
            break;
          case "row.delta":
            // reasoning 和工具都能携带 text 字段，必须通过已知 assistantText 行号验证。
            if (
              delta.path === "text" &&
              reply?.streaming &&
              reply.rowId === delta.rowId &&
              reply.text.length < fullReplyLimit
            ) {
              reply.text = prefix(
                reply.text + prefix(delta.append, fullReplyLimit),
                fullReplyLimit,
              );
            }
            break;
          case "row.removed":
            if (firstRowId >= delta.fromRowId) reset();
            if (reply && reply.rowId >= delta.fromRowId) reply = undefined;
            if (tool && tool.rowId >= delta.fromRowId) tool = undefined;
            break;
          case "state.updated":
            if (delta.patch.plan !== undefined) plan = delta.patch.plan;
            break;
        }
      }
      if (plan !== undefined) updatePlan(plan);
    },
    read(): ProgressDetails {
      return {
        planSummary,
        toolSummary: tool?.summary,
        replySummary: reply && progressPreview(reply.text),
        replyFull: reply && fullReplyPreview(reply.text),
      };
    },
  };
}
