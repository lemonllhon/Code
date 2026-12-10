import type {
  WorkspaceSidePaneState,
  SelectionSideChatPendingTab,
} from "@/features/app-shell/model/workspaceSidePane.js";

export interface SelectionSideChatCreationEvent {
  commandId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  firstInput: boolean;
  status: "creating" | "unconfirmed" | "failed" | "resolved";
  childSessionId?: string;
}
const listeners = new Set<(event: SelectionSideChatCreationEvent) => boolean>();
export function subscribeSelectionSideChatCreation(
  listener: (event: SelectionSideChatCreationEvent) => boolean,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
/** 事件只交付命令观察；标签事实仍只经 useAppPanels 写入，未被消费时保留原查询线索。 */
export function publishSelectionSideChatCreation(event: SelectionSideChatCreationEvent): boolean {
  let delivered = false;
  for (const listener of listeners) delivered = listener(event) || delivered;
  return delivered;
}

export function applySelectionSideChatCreation(
  current: WorkspaceSidePaneState | null,
  event: SelectionSideChatCreationEvent,
): WorkspaceSidePaneState | null {
  const workspaceKey = event.workspaceIdentity?.trim() || event.workspacePath;
  const id = `side-chat-create:${event.commandId}`;
  const existing = current?.tabs.find((tab) => tab.id === id);
  if (
    existing &&
    (existing.workspaceKey !== workspaceKey ||
      !("parentSessionId" in existing) ||
      existing.parentSessionId !== event.parentSessionId ||
      ("remoteSessionId" in existing && existing.remoteSessionId !== event.remoteSessionId))
  )
    return current;
  if (event.status === "resolved") {
    if (!existing || existing.type !== "selection-side-chat-pending" || !event.childSessionId)
      return current;
    const {
      status: _status,
      commandId: _commandId,
      firstInput: _firstInput,
      ...pending
    } = existing;
    return {
      ...current!,
      tabs: current!.tabs.map((tab) =>
        tab.id === id
          ? {
              ...pending,
              type: "selection-side-chat" as const,
              childSessionId: event.childSessionId!,
            }
          : tab,
      ),
    };
  }
  if (existing && existing.type !== "selection-side-chat-pending") return current;
  if (!existing && event.status !== "creating") return current;
  const ordinal =
    existing?.ordinal ??
    Math.max(
      0,
      ...(current?.tabs ?? []).flatMap((tab) =>
        (tab.type === "selection-side-chat" || tab.type === "selection-side-chat-pending") &&
        tab.workspaceKey === workspaceKey &&
        tab.parentSessionId === event.parentSessionId
          ? [tab.ordinal]
          : [],
      ),
    ) + 1;
  const tab: SelectionSideChatPendingTab = {
    id,
    type: "selection-side-chat-pending",
    workspaceKey,
    workspacePath: event.workspacePath,
    workspaceIdentity: event.workspaceIdentity,
    remoteSessionId: event.remoteSessionId,
    ownerTaskId: event.parentSessionId,
    parentSessionId: event.parentSessionId,
    commandId: event.commandId,
    firstInput: event.firstInput,
    status: event.status,
    ordinal,
    openedAt: existing?.openedAt ?? Date.now(),
  };
  return {
    tabs: existing
      ? current!.tabs.map((item) => (item.id === id ? tab : item))
      : [
          ...(current?.tabs ?? []).filter(
            (item) =>
              !(
                item.type === "selection-side-chat-pending" &&
                item.workspaceKey === workspaceKey &&
                item.parentSessionId === event.parentSessionId &&
                item.status === "failed"
              ),
          ),
          tab,
        ],
    activeTabId: existing ? current!.activeTabId : id,
  };
}
