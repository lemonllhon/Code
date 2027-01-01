import { useEffect } from "react";
import type { IFeedbackService } from "@lcode/services";
import type { CreateFeedbackTicketInput, IPlatformService } from "@lcode/shared";
import { useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { FeedbackCenter } from "@/features/feedback/FeedbackCenter.js";
import { useActiveFeedbackModelContext } from "@/features/feedback/feedbackSubmitModelContext.js";
import { platform } from "./git-backup-platform.js";

const feedback = {
  urls: [] as string[],
  created: [] as CreateFeedbackTicketInput[],
  archiveSteps: [] as string[],
};
const feedbackPlatform: IPlatformService = {
  ...platform,
  openExternal(url) {
    feedback.urls.push(url);
  },
};

async function unexpectedCall(): Promise<never> {
  throw new Error("Unexpected feedback operation in the team chat fixture");
}

// 真实表单与上传流程只连接内存桩，不访问用户日志或外部工单服务。
const service: IFeedbackService = {
  getDeviceSnapshot: async () => ({ appVersion: "fixture", osPlatform: "win32", osArch: "x64" }),
  async create(input) {
    feedback.created.push(input);
    const now = new Date().toISOString();
    return {
      id: "#1",
      title: input.title,
      description: input.description,
      type: input.type,
      status: "已提交",
      created_at: now,
      updated_at: now,
      attachments: [],
      comments: [],
      events: [],
    };
  },
  list: async () => ({ items: [], total: 0 }),
  getUnreadSummary: async () => ({
    unreadCount: 0,
    unreadTicketIds: [],
    latestTicketId: null,
    latestUnreadReason: null,
  }),
  syncUpdates: async () => ({
    unreadCount: 0,
    unreadTicketIds: [],
    latestTicketId: null,
    latestUnreadReason: null,
  }),
  markRead: async () => ({
    unreadCount: 0,
    unreadTicketIds: [],
    latestTicketId: null,
    latestUnreadReason: null,
  }),
  onDidChangeUnread: () => ({ dispose() {} }),
  cancelCreate: unexpectedCall,
  deleteLocal: unexpectedCall,
  get: unexpectedCall,
  comment: unexpectedCall,
  cancelUpload: unexpectedCall,
  uploadAttachmentData: unexpectedCall,
  onDynamicUploadProgress: () => () => ({ dispose() {} }),
  async prepareCompactLogArchive() {
    feedback.archiveSteps.push("prepare");
    return { path: "/fixture/logs.zip", size: 128, includedLogFiles: 1 };
  },
  async uploadAttachmentWithProgress(_id, kind) {
    feedback.archiveSteps.push("upload");
    return {
      id: 1,
      kind,
      filename: "logs.zip",
      size: 128,
      redacted: true,
      created_at: new Date().toISOString(),
    };
  },
  async cleanupPreparedLogArchive() {
    feedback.archiveSteps.push("cleanup");
  },
};

export const teamFeedbackService = new URLSearchParams(location.search).has("feedback")
  ? service
  : undefined;

export function TeamFeedbackFixture() {
  const tabs = useTabStoreApi();
  const model = useActiveFeedbackModelContext();
  useEffect(() => {
    Object.assign(globalThis, { __teamFeedback: feedback });
    // 预置另一个活动会话，使错用当前会话模型的回归能在工单及 GitHub 两条出口暴露。
    const workspacePath = "/fixture/unrelated";
    useLCodeSessionStore.getState().setConfigOptions(workspacePath, [
      {
        id: "model",
        category: "model",
        name: "Model",
        type: "select",
        currentValue: "other-session-model",
        options: [{ value: "other-session-model", name: "other-session-display" }],
      },
    ]);
    tabs.setState({ activeWorkspacePath: workspacePath });
  }, [tabs]);
  return (
    <>
      <span hidden data-testid="team-fixture-active-model">
        {model.display}
      </span>
      <FeedbackCenter feedbackService={teamFeedbackService} platform={feedbackPlatform} />
    </>
  );
}
