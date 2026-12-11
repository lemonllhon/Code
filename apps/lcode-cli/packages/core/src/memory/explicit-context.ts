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
export type MemoryInventory = {
  status: "present" | "missing" | "unavailable";
  entries: { fileName: string; kind: string; sizeBytes?: number; revision?: string }[];
  reason?: string;
};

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

export async function explicitSessionText(
  store: SessionStorePort,
  sessionID: SessionId,
  command: MessageId,
) {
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
  return evidence
    .flatMap((message) => {
      const role = searchableRole(message);
      if (!role) return [];
      const parts = message.parts.flatMap((p) =>
        p.type === "text" && !p.synthetic && !p.ignored ? [p.text] : [],
      );
      const tools = projectReviewToolEvidence([message]).text;
      return parts.length || tools ? [`${role}: ${parts.join("\n")}${tools}`] : [];
    })
    .join("\n\n");
}
