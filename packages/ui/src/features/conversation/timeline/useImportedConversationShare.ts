import { useEffect, useMemo, useState } from "react";
import type { ImportedConversationShare } from "@lcode/services";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import { logger } from "@/shared/lib/logger.js";
import { resolveMatchedImportedShare } from "./conversationTimelineIsolation.js";

/** 读取并按当前会话/contextId 门控导入的分享副本，避免切任务首帧泄漏上一会话只读块。 */
export function useImportedConversationShare(params: {
  isDraft: boolean;
  timelineSnapshot: ConversationSnapshot | null;
  workspacePath: string;
  conversationShareService: {
    getImportedConversation: (input: {
      workspacePath: string;
      contextId: string;
    }) => Promise<ImportedConversationShare | null>;
  };
}) {
  const { isDraft, timelineSnapshot, workspacePath, conversationShareService } = params;
  const shareHandoverContext =
    timelineSnapshot?.sharedContextImport && "contextId" in timelineSnapshot.sharedContextImport
      ? timelineSnapshot.sharedContextImport
      : null;
  const [importedShare, setImportedShare] = useState<ImportedConversationShare | null>(null);
  const importedShareContextId =
    shareHandoverContext && shareHandoverContext.status !== "discarded"
      ? shareHandoverContext.contextId
      : null;
  const activeImportedShare = resolveMatchedImportedShare({
    isDraft,
    expectedContextId: importedShareContextId,
    importedShare,
  });
  useEffect(() => {
    if (!importedShareContextId) {
      setImportedShare(null);
      return;
    }
    let disposed = false;
    void conversationShareService
      .getImportedConversation({ workspacePath, contextId: importedShareContextId })
      .then((imported) => {
        if (!disposed) setImportedShare(imported);
      })
      .catch((error: unknown) => {
        if (disposed) return;
        logger.warn("[conversation-share] 读取导入的分享对话失败", { error });
        setImportedShare(null);
      });
    return () => {
      disposed = true;
    };
  }, [conversationShareService, importedShareContextId, workspacePath]);
  const importedShareArtifactNames = useMemo(
    () =>
      new Map(
        (activeImportedShare?.artifacts ?? []).map((artifact) => [
          artifact.artifactId,
          artifact.displayName,
        ]),
      ),
    [activeImportedShare],
  );
  const importedShareArtifactWorkspaceRelativePaths = useMemo(() => {
    const entries: Array<[string, string]> = [];
    for (const artifact of activeImportedShare?.artifacts ?? []) {
      if (artifact.workspaceRelativePath) {
        entries.push([artifact.artifactId, artifact.workspaceRelativePath]);
      }
    }
    return new Map(entries);
  }, [activeImportedShare]);
  return {
    shareHandoverContext,
    activeImportedShare,
    importedShareArtifactNames,
    importedShareArtifactWorkspaceRelativePaths,
  };
}
