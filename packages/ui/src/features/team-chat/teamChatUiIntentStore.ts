import { create } from "zustand";

interface TeamChatUiIntentState {
  pendingBuilderProjectKey: string | null;
  requestBuilderForProject: (workspaceKey: string) => void;
  consumeBuilderProjectKey: () => void;
}

/** 轻量跨区导航意图：侧栏项目行点击「+群」后，自动在团队群聊工作台打开并预选该项目。 */
export const useTeamChatUiIntentStore = create<TeamChatUiIntentState>((set) => ({
  pendingBuilderProjectKey: null,
  requestBuilderForProject: (workspaceKey) => set({ pendingBuilderProjectKey: workspaceKey }),
  consumeBuilderProjectKey: () => set({ pendingBuilderProjectKey: null }),
}));
