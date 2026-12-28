import { basename, dirname, join } from "node:path";
import {
  isFileSystemPortError,
  type FileSystemPort,
  type TraceContext,
  type MessageId,
  type SessionId,
  type SessionStorePort,
} from "@lcode/contracts";
import { messagesOutsideMemoryReviewTurns } from "./extraction.js";
import { activeReviewWindowMessages } from "./review-session-window.js";
import { searchableRole } from "../session-context/session-history-search.js";
import { projectReviewToolEvidence } from "./review-tool-evidence.js";

export const MAINTENANCE_PAGE = 16000;
export const EXPLICIT_SESSION_MAX_CHARS = 256_000;
const EXPLICIT_SESSION_TOOL_EVIDENCE_MAX_CHARS = 4_000;

export type MemoryInventory = {
  status: "present" | "missing" | "unavailable";
  entries: { fileName: string; kind: string; sizeBytes?: number; revision?: string }[];
  reason?: string;
};

export type MemoryInventoryDiff = {
  onlyInAlternate: Array<{ fileName: string; sizeBytes?: number }>;
  inBoth: Array<{ fileName: string; activeSizeBytes?: number; alternateSizeBytes?: number }>;
  onlyInActive: Array<{ fileName: string; sizeBytes?: number }>;
};

export type ExplicitSessionEvidence = {
  lastUserQuery?: string;
  sourceMessageIds: ReadonlySet<string>;
  text: string;
  truncated: boolean;
  omittedMessageCount: number;
  totalMessageCount: number;
};

/** 按文件名比对当前活动根与另一存储位置，帮助用户一眼发现漏迁或残留副本。 */
export function diffMemoryInventories(
  active: MemoryInventory,
  alternate: MemoryInventory | null,
): MemoryInventoryDiff | null {
  if (!alternate || alternate.status !== "present") return null;
  const activeFiles = new Map(
    active.entries.filter((entry) => entry.kind === "file").map((entry) => [entry.fileName, entry]),
  );
  const alternateFiles = new Map(
    alternate.entries
      .filter((entry) => entry.kind === "file")
      .map((entry) => [entry.fileName, entry]),
  );
  const onlyInAlternate: MemoryInventoryDiff["onlyInAlternate"] = [];
  const inBoth: MemoryInventoryDiff["inBoth"] = [];
  const onlyInActive: MemoryInventoryDiff["onlyInActive"] = [];
  for (const [fileName, entry] of alternateFiles) {
    const activeEntry = activeFiles.get(fileName);
    if (activeEntry) {
      inBoth.push({
        fileName,
        activeSizeBytes: activeEntry.sizeBytes,
        alternateSizeBytes: entry.sizeBytes,
      });
    } else {
      onlyInAlternate.push({ fileName, sizeBytes: entry.sizeBytes });
    }
  }
  for (const [fileName, entry] of activeFiles) {
    if (!alternateFiles.has(fileName)) {
      onlyInActive.push({ fileName, sizeBytes: entry.sizeBytes });
    }
  }
  return { onlyInAlternate, inBoth, onlyInActive };
}

/** 清单不跟随链接，旧位置不注册成写入根，也不触发迁移。 */
export async function inventoryMemoryRoot(
  fs: FileSystemPort,
  root: string,
  trace: TraceContext,
  signal: AbortSignal,
): Promise<MemoryInventory> {
  const entries: MemoryInventory["entries"] = [];
  const options = { signal };
  const directories = [root];
  for (let path = root; dirname(path) !== path; ) {
    path = dirname(path);
    directories.unshift(path);
  }
  try {
    for (const path of directories) {
      // Node adapter 以 not_found 表示缺失；遍历已经开始后的同类错误则代表清单失效。
      const stat = await fs
        .stat({ path, trace, followSymlinks: false }, options)
        .catch((error: unknown) => {
          if (isFileSystemPortError(error) && error.code === "not_found") return undefined;
          throw error;
        });
      if (!stat || stat.kind === "missing") return { status: "missing", entries };
      if (!stat.symlinkChecked || stat.kind !== "directory") throw new Error("unsafe_directory");
    }
    const pending = [""];
    while (pending.length) {
      const prefix = pending.pop()!;
      const path = join(root, prefix);
      const stat = await fs.stat({ path, trace, followSymlinks: false }, options);
      if (!stat.symlinkChecked || stat.kind !== "directory") throw new Error("unsafe_directory");
      let page: { afterName?: string; revision?: string } = {};
      for (;;) {
        const result = await fs.listDirectory({ path, page, limit: 128, trace }, options);
        for (const entry of result.entries) {
          if (
            basename(entry.name) !== entry.name ||
            /[\\/]/u.test(entry.name) ||
            entry.name === "." ||
            entry.name === ".."
          )
            throw new Error("invalid_entry");
          const fileName = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.kind === "file") {
            const file = await fs.stat(
              { path: join(root, fileName), trace, followSymlinks: false },
              options,
            );
            if (!file.symlinkChecked || file.kind !== "file") throw new Error("changed_entry");
            entries.push({
              fileName,
              kind: entry.kind,
              sizeBytes: file.sizeBytes,
              revision: file.revision?.id,
            });
          } else {
            entries.push({ fileName, kind: entry.kind });
            if (entry.kind === "directory") pending.push(fileName);
          }
        }
        if (!result.nextPage) {
          if (result.truncated) throw new Error("incomplete_directory");
          break;
        }
        if (result.nextPage.afterName === page.afterName) throw new Error("invalid_cursor");
        page = result.nextPage;
      }
    }
    return { status: "present", entries };
  } catch (error) {
    signal.throwIfAborted();
    return {
      status: "unavailable",
      entries,
      reason: isFileSystemPortError(error)
        ? error.code
        : error instanceof Error
          ? error.message
          : "unavailable",
    };
  }
}

export async function explicitSessionEvidence(
  store: SessionStorePort,
  sessionID: SessionId,
  command: MessageId,
  options?: { maxChars?: number },
): Promise<ExplicitSessionEvidence> {
  const session = await store.getSession(sessionID);
  if (!session) throw new Error("Current session is unavailable");
  const history = await store.messages({ sessionID });
  const boundary = history.findIndex((m) => m.info.id === command);
  const messages = history.slice(0, boundary + 1);
  const after = await store.getSession(sessionID);
  if (!after || JSON.stringify(after.revert) !== JSON.stringify(session.revert) || boundary < 0)
    throw new Error("Current session boundary changed");
  const active = activeReviewWindowMessages(
    {
      session,
      messages,
      throughMessageID: command,
      boundaryFound: true,
      prefixTruncated: false,
      truncated: false,
      loadedMessageCount: messages.length,
      loadedPartCount: 0,
      loadedDataBytes: 0,
    },
    session,
    command,
    "before-command",
  );
  if (!active) throw new Error("Current session branch is unavailable");
  const evidence = messagesOutsideMemoryReviewTurns(active.slice(0, -1));
  const maxChars = options?.maxChars ?? EXPLICIT_SESSION_MAX_CHARS;
  let lastUserQuery: string | undefined;
  const blocks = evidence.flatMap((message) => {
    const role = searchableRole(message);
    if (!role) return [];
    const parts = message.parts.flatMap((p) =>
      p.type === "text" && !p.synthetic && !p.ignored ? [p.text] : [],
    );
    if (role === "user") {
      const text = parts.join("\n").trim();
      // 未指定主题时只尝试最近的真实问题，不用模型给出的标题或文件名自证召回。
      lastUserQuery = text && text.length <= 768 && !text.startsWith("/") ? text : undefined;
    }
    const rawTools = projectReviewToolEvidence([message]).text;
    const tools =
      rawTools.length > EXPLICIT_SESSION_TOOL_EVIDENCE_MAX_CHARS
        ? `${rawTools.slice(0, EXPLICIT_SESSION_TOOL_EVIDENCE_MAX_CHARS)}\n[tool evidence truncated]`
        : rawTools;
    return parts.length || tools ? [`${role}: ${parts.join("\n")}${tools}`] : [];
  });
  // 超长会话按最新活动后缀有界裁剪，避免把数 MB 历史原文一次性塞爆内存与模型上下文。
  let usedChars = 0;
  const kept: string[] = [];
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    const separator = kept.length > 0 ? 2 : 0;
    if (usedChars + separator + block.length > maxChars) {
      if (kept.length === 0 && maxChars > 0) {
        kept.push(block.slice(block.length - maxChars));
      }
      break;
    }
    kept.push(block);
    usedChars += separator + block.length;
  }
  kept.reverse();
  const omittedMessageCount = blocks.length - kept.length;
  return {
    // 只用于匹配生效分支的历史注入，不能因模型原文预算裁剪丢失早期轮次。
    sourceMessageIds: new Set(
      active
        .slice(0, -1)
        .filter((m) => m.info.role === "user")
        .map((m) => m.info.id),
    ),
    ...(lastUserQuery ? { lastUserQuery } : {}),
    text: kept.join("\n\n"),
    truncated: omittedMessageCount > 0,
    omittedMessageCount,
    totalMessageCount: blocks.length,
  };
}

export async function explicitSessionText(
  store: SessionStorePort,
  sessionID: SessionId,
  command: MessageId,
): Promise<string> {
  return (await explicitSessionEvidence(store, sessionID, command)).text;
}

export interface ExplicitMemoryReceiptFacts {
  memoryEnabled: boolean;
  memoryUse: boolean;
  storageLocation: string;
  activeMemoryRoot: string | null;
  alternateMemoryRoot: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
  workingDirectory: string;
  projectContext: {
    projectId: string;
    name: string;
    revision: number;
    primary: string;
    execution: string;
    members: Array<{
      memberId: string;
      label: string;
      role: string;
      workspacePath: string;
      sourcePath: string;
      workspaceIdentity?: string;
      description: string;
      environment?: string;
    }>;
  } | null;
}

/** 将盘点事实格式化为紧凑可读 Markdown，避免在聊天区裸吐整屏 JSON 与内部 revision 哈希。 */
export function formatExplicitMemoryReceipt(input: {
  en: boolean;
  heading: string;
  reason?: string;
  facts: ExplicitMemoryReceiptFacts;
  active?: MemoryInventory;
  alternate?: MemoryInventory | null;
  alternateDiff?: MemoryInventoryDiff | null;
}): string {
  const { en, heading, reason, facts, active, alternate, alternateDiff } = input;
  const lines: string[] = [`**${heading}**`];
  if (reason) lines.push(reason);
  const locationLabel =
    facts.storageLocation === "workspace"
      ? en
        ? "workspace (`.lcode/memory`)"
        : "工作区目录（`.lcode/memory`）"
      : en
        ? "profile (`~/.lcode/cli/memories`)"
        : "用户配置目录（`~/.lcode/cli/memories`）";
  lines.push(
    en
      ? `- Settings: enabled=${facts.memoryEnabled}, use=${facts.memoryUse}, storage=${locationLabel}`
      : `- 记忆设置：启用=${facts.memoryEnabled ? "开" : "关"}，使用=${facts.memoryUse ? "开" : "关"}，存储位置=${locationLabel}`,
  );
  lines.push(
    en
      ? `- Active root: \`${facts.activeMemoryRoot ?? "unavailable"}\``
      : `- 当前生效目录：\`${facts.activeMemoryRoot ?? "不可用"}\``,
  );
  if (facts.alternateMemoryRoot) {
    lines.push(
      en
        ? `- Alternate root (file names and sizes only, no content reads): \`${facts.alternateMemoryRoot}\``
        : `- 另一存储位置（仅比对文件名和大小，不读取正文）：\`${facts.alternateMemoryRoot}\``,
    );
  }
  if (facts.projectContext) {
    const memberSummary = facts.projectContext.members
      .map((member) => {
        const tag = member.label ? `${member.label} (${member.memberId})` : member.memberId;
        return `${tag}: \`${member.workspacePath}\``;
      })
      .join("；");
    lines.push(
      en
        ? `- Project: ${facts.projectContext.name} (${facts.projectContext.projectId}) — members: ${memberSummary}`
        : `- 会话项目：${facts.projectContext.name}（${facts.projectContext.projectId}），成员：${memberSummary}`,
    );
  } else {
    lines.push(
      en ? `- Workspace: \`${facts.workspacePath}\`` : `- 工作区：\`${facts.workspacePath}\``,
    );
  }
  if (active) {
    const activeFiles = active.entries.filter((entry) => entry.kind === "file");
    const emptyCount = activeFiles.filter((entry) => entry.sizeBytes === 0).length;
    if (active.status === "present") {
      const fileList =
        activeFiles.length > 0
          ? activeFiles
              .map((entry) =>
                entry.sizeBytes === 0 ? `\`${entry.fileName}\` (0 B)` : `\`${entry.fileName}\``,
              )
              .join(", ")
          : en
            ? "none"
            : "无";
      lines.push(
        en
          ? `- Active files (${activeFiles.length}${emptyCount ? `, ${emptyCount} empty` : ""}): ${fileList}`
          : `- 当前目录文件（${activeFiles.length} 项${emptyCount ? `，含 ${emptyCount} 个空文件` : ""}）：${fileList}`,
      );
    } else {
      lines.push(
        en
          ? `- Active directory status: ${active.status}${active.reason ? ` (${active.reason})` : ""}`
          : `- 当前目录状态：${active.status === "missing" ? "尚未创建（将按需初始化）" : `不可用（${active.reason ?? "unavailable"}）`}`,
      );
    }
  }
  if (alternate) {
    const altFiles = alternate.entries.filter((entry) => entry.kind === "file");
    if (alternate.status === "present" && altFiles.length > 0) {
      const onlyAlt = alternateDiff?.onlyInAlternate ?? [];
      const inBoth = alternateDiff?.inBoth ?? [];
      const altNames = altFiles.map((entry) => `\`${entry.fileName}\``).join(", ");
      lines.push(
        en
          ? `- Alternate files (${altFiles.length}; ${onlyAlt.length} only in alternate, ${inBoth.length} also in active): ${altNames}`
          : `- 另一位置残留文件（${altFiles.length} 项；仅旧位置有 ${onlyAlt.length} 项，两处共有 ${inBoth.length} 项）：${altNames}`,
      );
    } else if (alternate.status === "unavailable") {
      lines.push(
        en
          ? `- Alternate directory status: unavailable (${alternate.reason ?? "unavailable"})`
          : `- 另一位置状态：不可访问（${alternate.reason ?? "unavailable"}）`,
      );
    }
  }
  return lines.join("\n");
}
