import { create } from "zustand";
import type {
  FeedbackTicketModule,
  FeedbackTicketSeverity,
  FeedbackTicketType,
  FeedbackUnreadSummary,
} from "@lcode/shared";

type FeedbackTab = "submit" | "tickets";

export const EMPTY_FEEDBACK_UNREAD_SUMMARY: FeedbackUnreadSummary = {
  unreadCount: 0,
  unreadTicketIds: [],
  latestTicketId: null,
  latestUnreadReason: null,
};

interface FeedbackAttachmentDraft {
  readonly filename: string;
  readonly contentType: string;
  readonly dataBase64: string;
  readonly size: number;
}

export interface FeedbackSubmitDraft {
  readonly title?: string;
  readonly description?: string;
  readonly contact?: string;
  readonly type?: FeedbackTicketType;
  readonly module?: FeedbackTicketModule;
  readonly severity?: FeedbackTicketSeverity;
  readonly screenshots?: readonly FeedbackAttachmentDraft[];
  readonly includeLogs?: boolean;
  /** 群聊等跨会话反馈不应关联当前工作区打开的普通会话模型。 */
  readonly includeActiveModel?: boolean;
}

interface FeedbackUiState {
  open: boolean;
  tab: FeedbackTab;
  submitDraft: FeedbackSubmitDraft | null;
  /** 仅查看指定后台提交时设置；新建反馈必须保持为 null */
  submissionJobId: string | null;
  /** 打开"我的反馈"列表时，可选地高亮某条工单 */
  selectedTicketId: string | null;
  /** 宿主 IFeedbackService 广播的未读摘要只读镜像 */
  unreadSummary: FeedbackUnreadSummary;
  /** 由当前窗口的 FeedbackCenter 注册，用于打开帮助菜单时触发冷却内轻量同步 */
  syncHandler: (() => void) | null;
  /** 打开后立刻聚焦到提交表单 */
  openSubmit: (draft?: FeedbackSubmitDraft) => void;
  /** 打开指定后台提交任务的进度弹窗 */
  openSubmissionJob: (jobId: string) => void;
  /** 打开后立刻聚焦到工单列表，可选 highlight */
  openTickets: (ticketId?: string) => void;
  /** 切换 Tab，但不关闭 dialog */
  setTab: (tab: FeedbackTab) => void;
  setSelectedTicketId: (ticketId: string | null) => void;
  setUnreadSummary: (summary: FeedbackUnreadSummary) => void;
  registerSyncHandler: (handler: (() => void) | null) => void;
  requestUnreadSync: () => void;
  close: () => void;
}

export const useFeedbackStore = create<FeedbackUiState>((set, get) => ({
  open: false,
  tab: "submit",
  submitDraft: null,
  submissionJobId: null,
  selectedTicketId: null,
  unreadSummary: EMPTY_FEEDBACK_UNREAD_SUMMARY,
  syncHandler: null,
  openSubmit: (draft) =>
    set({
      // “问题上报”是新建入口，不能隐式续接上一次仍在上传的 job，
      // 否则新表单会继承旧 job 的 submitting 状态并阻止用户继续提交。
      open: true,
      tab: "submit",
      submitDraft: draft ?? null,
      submissionJobId: null,
      selectedTicketId: null,
    }),
  openSubmissionJob: (jobId) =>
    set({
      open: true,
      tab: "submit",
      submitDraft: null,
      submissionJobId: jobId,
      selectedTicketId: null,
    }),
  openTickets: (ticketId) =>
    set({
      open: true,
      tab: "tickets",
      submitDraft: null,
      submissionJobId: null,
      selectedTicketId: ticketId ?? null,
    }),
  setTab: (tab) =>
    set({
      tab,
      ...(tab === "submit" ? { submissionJobId: null } : {}),
    }),
  setSelectedTicketId: (ticketId) => set({ selectedTicketId: ticketId }),
  setUnreadSummary: (unreadSummary) => set({ unreadSummary }),
  registerSyncHandler: (syncHandler) => set({ syncHandler }),
  requestUnreadSync: () => {
    get().syncHandler?.();
  },
  close: () =>
    set({
      open: false,
      submitDraft: null,
      submissionJobId: null,
      selectedTicketId: null,
    }),
}));
