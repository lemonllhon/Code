import { access, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { normalize, resolve } from "node:path";
import {
  sessionImportRequestSchema,
  type SessionImportRequest,
  type LCodeImportSessionsResult,
  type LCodeTaskMeta,
  type LCodeImportableSessionCandidate,
} from "@lcode/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import {
  buildImportedSessionTaskFile,
  buildImportedTaskId,
} from "#src/session/claude-native/buildImportedClaudeTaskFile.js";
import type { ImportedSessionSource } from "#src/session/sessionImportTypes.js";
import { scanCodexSessions, readCodexImportSource } from "../externalSessionImportRepo.js";
import { requireImportWorkspace } from "../sessionImportSources.js";
import { claudeNativeSessionImportRepo } from "#src/session/claude-native/claudeNativeSessionImportRepo.js";
import { parseClaudeNativeSessionFile } from "#src/session/claude-native/claudeNativeSessionImportParser.js";
import {
  buildSearchableTextFromMessages,
  persistImportedClaudeTask,
  writeImportedClaudeTaskSnapshot,
} from "#src/session/claude-native/persistImportedClaudeTask.js";
import type { TaskIndexRepo } from "#src/session/taskIndexRepo.js";
import type { SessionImportTarget } from "../contract.js";

const logger = createServiceLogger("session-import");

function normalizePathForComparison(path: string): string {
  const normalized = normalize(resolve(path));
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

async function workspacePathExists(workspacePath: string): Promise<boolean> {
  try {
    await access(workspacePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function cleanupCreatedArtifacts(paths: readonly string[]): Promise<void> {
  for (const path of new Set(paths)) {
    try {
      await rm(path, { force: true });
    } catch {
      // 清理失败不阻断主流程
    }
  }
}

export async function importClaudeNativeSessions(
  params: SessionImportRequest & {
    taskIndexRepo: TaskIndexRepo;
    workspacePath?: string;
    workspaceIdentity?: string;
    sessionIds: string[];
    createImportedSession?: (source: ImportedSessionSource) => Promise<LCodeTaskMeta>;
    resolveImportTarget?: (
      candidate: LCodeImportableSessionCandidate,
    ) => Promise<SessionImportTarget>;
    onTaskImported: (meta: LCodeTaskMeta) => void;
  },
): Promise<LCodeImportSessionsResult> {
  const request = sessionImportRequestSchema.parse({
    provider: params.provider,
    workspacePath: params.workspacePath,
    workspaceIdentity: params.workspaceIdentity,
    includeArchived: params.includeArchived,
    sessionIds: params.sessionIds,
  });
  params = { ...params, ...request };
  const provider = request.provider;
  const codexCandidates = provider === "codex" ? await scanCodexSessions(request) : [];
  const normalizedSessionIds = [
    ...new Set(params.sessionIds.map((item) => item.trim()).filter(Boolean)),
  ];
  const result: LCodeImportSessionsResult = {
    imported: [],
    skipped: [],
    failed: [],
  };

  logger.info(undefined, `开始导入历史 provider=${provider} count=${normalizedSessionIds.length}`);

  for (const sessionId of normalizedSessionIds) {
    let createdOutputPaths: string[] = [];
    let importedWorkspacePath: string | undefined;
    try {
      const candidate =
        provider === "codex"
          ? codexCandidates.find((source) => source.sessionId === sessionId)
          : await claudeNativeSessionImportRepo.findImportableSession({
              workspacePath: params.workspacePath,
              sessionId,
            });
      if (!candidate) {
        result.skipped.push({
          provider,
          sessionId,
          reason: "session_not_found_or_workspace_mismatch",
          ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
        });
        continue;
      }

      importedWorkspacePath = candidate.workspacePath;
      if (!(await workspacePathExists(importedWorkspacePath))) {
        result.skipped.push({
          provider,
          sessionId,
          reason: "workspace_path_missing",
          workspacePath: importedWorkspacePath,
        });
        continue;
      }

      if (
        params.workspacePath &&
        normalizePathForComparison(importedWorkspacePath) !==
          normalizePathForComparison(params.workspacePath)
      ) {
        result.skipped.push({
          provider,
          sessionId,
          reason: "session_not_found_or_workspace_mismatch",
          workspacePath: importedWorkspacePath,
        });
        continue;
      }

      await requireImportWorkspace(importedWorkspacePath);
      const source =
        provider === "codex"
          ? await readCodexImportSource(candidate)
          : await parseClaudeNativeSessionFile({
              filePath: candidate.sourcePath,
              workspacePath: importedWorkspacePath,
              sessionId,
              sourcePath: candidate.sourcePath,
              fallbackCreatedAt: candidate.createdAt,
              fallbackUpdatedAt: candidate.updatedAt,
            });

      const target = params.resolveImportTarget
        ? await params.resolveImportTarget({ ...candidate, provider })
        : {
            workspacePath: importedWorkspacePath,
            workspaceIdentity: params.workspacePath ? params.workspaceIdentity : undefined,
          };
      await requireImportWorkspace(target.workspacePath);
      const targetWorkspaceIdentity = target.workspaceIdentity;
      if (provider === "claude") {
        // 多目录项目复用后，原生备份与会话快照必须共用目标 scope，不能继续写来源 cwd 的哈希目录。
        const copiedArtifacts = await claudeNativeSessionImportRepo.copySessionFileToWorkspace({
          workspacePath: target.workspacePath,
          workspaceIdentity: targetWorkspaceIdentity,
          sourcePath: candidate.sourcePath,
        });
        createdOutputPaths = copiedArtifacts.createdOutputPaths;
      }
      const importedSource = {
        ...source,
        workspacePath: target.workspacePath,
        workspaceIdentity: targetWorkspaceIdentity,
      };
      let meta: LCodeTaskMeta;
      if (params.createImportedSession) {
        meta = await params.createImportedSession(importedSource);
        const sessionFile = buildImportedSessionTaskFile(importedSource, undefined, meta.taskId);
        await writeImportedClaudeTaskSnapshot({
          sessionFile: {
            ...sessionFile,
            meta: {
              ...sessionFile.meta,
              ...(targetWorkspaceIdentity ? { workspaceIdentity: targetWorkspaceIdentity } : {}),
            },
          },
        });
        meta = await params.taskIndexRepo.syncTaskMeta({
          meta: {
            ...meta,
            migrationSource: provider === "claude" ? "claudeCode" : provider,
            workspaceIdentity: targetWorkspaceIdentity ?? meta.workspaceIdentity,
          },
          searchableText: buildSearchableTextFromMessages(sessionFile.messages),
          // 已导入会话被删除/归档后再次导入，不能继承旧行隐藏状态，
          // 否则导入结果成功但 active 列表查不到对应会话。
          archived: false,
          deleted: false,
        });
      } else {
        // 兼容路径过去只用 path 生成 ID，与 runtime 路径不一致；按同一 identity key
        // 生成目标，避免重复导入在同一远端工作区创建两条会话。
        const sessionFile = buildImportedSessionTaskFile(
          importedSource,
          undefined,
          buildImportedTaskId({ ...importedSource, workspaceIdentity: targetWorkspaceIdentity }),
        );
        meta = await persistImportedClaudeTask({
          taskIndexRepo: params.taskIndexRepo,
          sessionFile,
          workspaceIdentity: targetWorkspaceIdentity,
        });
      }
      params.onTaskImported(meta);

      result.imported.push({
        provider,
        sessionId,
        taskId: meta.taskId,
        workspacePath: meta.workspacePath,
        ...(meta.workspaceIdentity ? { workspaceIdentity: meta.workspaceIdentity } : {}),
        ...(target.project ? { project: target.project } : {}),
      });
    } catch (error) {
      await cleanupCreatedArtifacts(createdOutputPaths);
      const reason = error instanceof Error ? error.message : String(error);
      logger.warn(undefined, `导入历史失败 provider=${provider} session=${sessionId}`);
      result.failed.push({
        provider,
        sessionId,
        reason,
        ...(importedWorkspacePath ? { workspacePath: importedWorkspacePath } : {}),
      });
    }
  }

  logger.info(
    undefined,
    `历史导入完成 provider=${provider} imported=${result.imported.length} skipped=${result.skipped.length} failed=${result.failed.length}`,
  );
  return result;
}
