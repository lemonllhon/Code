import { useEffect, useState } from "react";
import type { LCodeTaskMeta } from "@lcode/shared";
import { buildTaskEntityKey } from "@/lib/taskQueryCache.js";
import { useTaskQueryCacheStore } from "@/store/taskQueryCacheStore.js";
import { useServices } from "@/hooks/useServices.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

/** 首帧之前的只读摘录，正式时间线、命令和回放水位都由原订阅接管。 */
export function SessionReadingPreview({
  sessionId,
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  onExcerptMounted,
}: {
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  onExcerptMounted: (sessionId: string) => (() => void) | undefined;
}) {
  const { lcodeTaskService: service } = useServices();
  const { intl } = useLCodeIntl();
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const scope = JSON.stringify([workspaceKey, remoteSessionId, sessionId]);
  const entityKey = buildTaskEntityKey({ workspacePath, workspaceIdentity, taskId: sessionId });
  const cached = useTaskQueryCacheStore((state) => {
    // 远端由当前 attachment 的 ServiceProvider 取数，避免同名路径命中其他 Host 的缓存。
    const meta = !remoteSessionId ? state.taskMetaByEntityKey[entityKey] : undefined;
    return meta?.taskId === sessionId &&
      (meta.workspaceIdentity?.trim() || meta.workspacePath) === workspaceKey
      ? meta.readingExcerpt
      : undefined;
  });
  const [saved, setSaved] = useState<{
    scope: string;
    service: typeof service;
    excerpt: LCodeTaskMeta["readingExcerpt"];
  }>();
  useEffect(() => {
    let current = true;
    void service
      .getTaskMeta({ workspacePath, workspaceIdentity, taskId: sessionId, indexOnly: true })
      .then((meta) => {
        if (!current) return;
        const matches =
          meta?.taskId === sessionId &&
          (meta.workspaceIdentity?.trim() || meta.workspacePath) === workspaceKey;
        setSaved({ scope, service, excerpt: matches ? meta.readingExcerpt : undefined });
      })
      .catch(() => {
        /* 索引不可用时原订阅仍会交付正文。 */
      });
    return () => {
      current = false;
    };
  }, [scope, service, sessionId, workspaceIdentity, workspaceKey, workspacePath]);
  const excerpt = saved?.scope === scope && saved.service === service ? saved.excerpt : cached;
  const readable = Boolean(excerpt);
  useEffect(() => {
    if (readable) return onExcerptMounted(sessionId);
  }, [onExcerptMounted, readable, sessionId]);
  if (!excerpt) return null;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-5">
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({
          id: excerpt.kind === "history" ? "chat.reading.history" : "chat.reading.recent",
        })}
      </p>
      {excerpt.request && (
        <p className="self-end whitespace-pre-wrap break-words text-ui-base">{excerpt.request}</p>
      )}
      <p className="whitespace-pre-wrap break-words text-ui-base">{excerpt.text}</p>
    </div>
  );
}
