import { useEffect, useState } from "react";
import type { LCodeTaskMeta } from "@lcode/shared";
import { buildTaskEntityKey } from "@/lib/taskQueryCache.js";
import { useTaskQueryCacheStore } from "@/store/taskQueryCacheStore.js";
import { useServices } from "@/hooks/useServices.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

import { ConversationUserInputBubble } from "./ConversationUserInputBubble.js";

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
  // 旧索引是混合角色的搜索前缀，直接绘制会在首帧前闪出一屏未排版的历史文本。
  const readable = Boolean(excerpt && excerpt.kind !== "history" && excerpt.text.trim());
  useEffect(() => {
    if (readable) return onExcerptMounted(sessionId);
  }, [onExcerptMounted, readable, sessionId]);
  if (!readable || !excerpt) {
    return (
      <div
        data-testid="reading-placeholder"
        aria-busy="true"
        aria-label={intl.formatMessage({ id: "common.loading" })}
        className="mx-auto w-full max-w-3xl space-y-3 px-4 py-5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200 motion-safe:[animation-delay:150ms] motion-safe:[animation-fill-mode:backwards]"
      >
        <div aria-hidden className="ms-auto h-8 w-1/3 rounded-xl bg-accent/40" />
        <div aria-hidden className="h-2 w-1/2 rounded-full bg-foreground/5" />
        <div aria-hidden className="h-2 w-1/3 rounded-full bg-foreground/5" />
      </div>
    );
  }
  const request = excerpt.kind === "request" ? excerpt.text : excerpt.request;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-5" aria-busy="true">
      {request && (
        <div className="flex justify-end">
          <ConversationUserInputBubble>
            <p className="line-clamp-3 whitespace-pre-wrap break-words">{request}</p>
          </ConversationUserInputBubble>
        </div>
      )}
      {excerpt.kind === "reply" && (
        <p className="line-clamp-4 whitespace-pre-wrap break-words text-ui-base text-foreground">
          {excerpt.text}
        </p>
      )}
    </div>
  );
}
