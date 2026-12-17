import type { IBroadcastService } from "@lcode/services";
import { getRemoteWorkspaceHostAuthority } from "@lcode/shared";

export const SKILLS_STATE_BROADCAST_CHANNEL = "state:skills";

type SkillsInvalidationListener = (hostAuthority: string, originId?: string) => void;

const localListeners = new Set<SkillsInvalidationListener>();

export function getSkillsHostAuthority(workspaceIdentity?: string | null): string {
  const trimmed = workspaceIdentity?.trim();
  if (!trimmed) return "local";
  return getRemoteWorkspaceHostAuthority(trimmed) ?? trimmed;
}

export function notifyLocalSkillsInvalidated(
  workspaceIdentity?: string | null,
  originId?: string,
): void {
  const authority = getSkillsHostAuthority(workspaceIdentity);
  const snapshot = Array.from(localListeners);
  for (const listener of snapshot) {
    listener(authority, originId);
  }
}

export function broadcastSkillsChanged(
  broadcastService: Pick<IBroadcastService, "send"> | undefined,
  workspaceIdentity?: string | null,
  originId?: string,
): void {
  const hostAuthority = getSkillsHostAuthority(workspaceIdentity);
  notifyLocalSkillsInvalidated(workspaceIdentity, originId);
  if (!broadcastService?.send) return;
  void broadcastService
    .send({
      channel: SKILLS_STATE_BROADCAST_CHANNEL,
      payload: { hostAuthority },
    })
    .catch(() => {
      // 跨窗口广播属于尽力同步，失败不影响当前窗口已落盘的权威状态。
    });
}

export function subscribeSkillsInvalidated(params: {
  broadcastService?: Pick<IBroadcastService, "onMessage">;
  workspaceIdentity?: string | null;
  ignoreOriginId?: string;
  onInvalidated: () => void;
}): () => void {
  const targetAuthority = getSkillsHostAuthority(params.workspaceIdentity);
  const localHandler: SkillsInvalidationListener = (authority, originId) => {
    if (authority !== targetAuthority) return;
    if (params.ignoreOriginId && originId === params.ignoreOriginId) return;
    params.onInvalidated();
  };
  localListeners.add(localHandler);

  const broadcastSubscription = params.broadcastService?.onMessage?.((message) => {
    if (message.channel !== SKILLS_STATE_BROADCAST_CHANNEL) return;
    const payload = message.payload as { hostAuthority?: unknown } | null | undefined;
    const authority =
      typeof payload?.hostAuthority === "string" && payload.hostAuthority.trim()
        ? payload.hostAuthority.trim()
        : "local";
    if (authority === targetAuthority) {
      params.onInvalidated();
    }
  });

  return () => {
    localListeners.delete(localHandler);
    broadcastSubscription?.dispose();
  };
}
