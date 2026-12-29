import { useSyncExternalStore } from "react";
import type {
  ConversationProjectionStore,
  ConversationStoreState,
} from "./conversationProjectionStore.js";
import type { SessionLease } from "@/features/conversation/transport/sessionDataLayer.js";

const CLOSED_STATE: ConversationStoreState = {
  status: "closed",
  snapshot: null,
  subscriptionId: null,
  lastError: null,
  optimisticCommands: [],
  loadingOlder: false,
  sessionPlans: [],
  planDirectoryRevision: 0,
  plansLoading: false,
  turnNavigatorDirectoryRevision: 0,
  fileChangesRevision: 0,
};

/** 直接订阅已知 projection store；供 render 期只读 peek 暖投影时避免空快照首帧闪烁。 */
export function useConversationProjectionStore(
  store: ConversationProjectionStore | null,
): ConversationStoreState {
  return useSyncExternalStore(
    (listener) => store?.subscribe(listener) ?? (() => {}),
    () => store?.getState() ?? CLOSED_STATE,
    () => CLOSED_STATE,
  );
}

/** 订阅 per-session projection store（useSyncExternalStore，row 级 selector 在组件内再做）。 */
export function useConversationProjection(lease: SessionLease | null): ConversationStoreState {
  return useConversationProjectionStore(lease?.store ?? null);
}
