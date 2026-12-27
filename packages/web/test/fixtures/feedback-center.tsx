import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { IFeedbackService } from "@lcode/services";
import type {
  CreateFeedbackTicketInput,
  FeedbackListQuery,
  FeedbackTicketDetail,
  FeedbackTicketSummary,
  IPlatformService,
} from "@lcode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { WorkspaceHelpMenuButton } from "@/features/app-shell/header/WorkspaceHelpMenuButton.js";
import { TabStoreProvider, useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { FeedbackCenter } from "@/features/feedback/FeedbackCenter.js";
import { useFeedbackStore } from "@/features/feedback/feedbackStore.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { platform as basePlatform } from "./git-backup-platform.js";
import "@lcode/ui/styles.css";

interface FeedbackFixtureState {
  openedUrls: string[];
  copiedTexts: string[];
  listQueries: FeedbackListQuery[];
  deletedIds: string[];
  failNextDelete: boolean;
  failNextCreate: boolean;
  created: CreateFeedbackTicketInput[];
  submissionSteps: string[];
  openSubmit: () => void;
  openTickets: () => void;
}

declare global {
  var __feedbackFixture: FeedbackFixtureState | undefined;
}

const params = new URLSearchParams(location.search);
const locale = params.get("locale") === "en-US" ? "en-US" : "zh-CN";
const logs = params.get("logs");
const help = params.get("help");
// Web 根节点标记负责启用触屏输入字号下限，桌面端不设置。
if (help === "web") document.documentElement.dataset.lcodeBrowserThemeSurface = "light";

let tickets: FeedbackTicketSummary[] = [
  {
    id: "#128",
    title: "[Bug] Remote QR pairing diagnostics",
    type: "bug",
    module: "SSH连接失败",
    severity: "P2-中",
    status: "已提交",
    external_url: "https://github.com/lemon-casino/LemonCode/issues/128",
    created_at: new Date(Date.now() - 120_000).toISOString(),
    updated_at: new Date(Date.now() - 60_000).toISOString(),
  },
  {
    id: "#129",
    title: "[Feature] Feedback local delete",
    type: "feature",
    status: "开发中",
    external_url: null,
    created_at: new Date(Date.now() - 300_000).toISOString(),
    updated_at: new Date(Date.now() - 180_000).toISOString(),
  },
];

const fixtureState: FeedbackFixtureState = {
  openedUrls: [],
  copiedTexts: [],
  listQueries: [],
  deletedIds: [],
  failNextDelete: false,
  failNextCreate: false,
  created: [],
  submissionSteps: [],
  openSubmit: () => useFeedbackStore.getState().openSubmit(),
  openTickets: () => useFeedbackStore.getState().openTickets(),
};

globalThis.__feedbackFixture = fixtureState;

const fixturePlatform: IPlatformService = {
  ...basePlatform,
  openExternal: (url: string) => {
    fixtureState.openedUrls.push(url);
  },
  writeClipboardText: async (text: string) => {
    fixtureState.copiedTexts.push(text);
  },
};

const stubDetail: FeedbackTicketDetail = {
  id: "#130",
  title: "[Bug] Submitted issue",
  description: "Submitted issue body",
  type: "bug",
  status: "已提交",
  external_url: "https://github.com/lemon-casino/LemonCode/issues/130",
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  attachments: [],
  comments: [],
  events: [],
};

const feedbackService: IFeedbackService = {
  create: async (input) => {
    fixtureState.submissionSteps.push("create");
    if (fixtureState.failNextCreate) {
      fixtureState.failNextCreate = false;
      throw new Error("Fixture temporarily offline");
    }
    fixtureState.created.push(input);
    const created: FeedbackTicketDetail = {
      ...stubDetail,
      title: input.title,
      description: input.description,
      type: input.type,
    };
    tickets = [created, ...tickets];
    return created;
  },
  cancelCreate: async () => {},
  list: async (query) => {
    fixtureState.listQueries.push(query ?? {});
    if (query?.refreshStatuses) {
      tickets = tickets.map((item) => (item.id === "#129" ? { ...item, status: "已解决" } : item));
    }
    return { items: [...tickets], total: tickets.length };
  },
  deleteLocal: async (id) => {
    if (fixtureState.failNextDelete) {
      throw new Error("disk locked");
    }
    fixtureState.deletedIds.push(id);
    tickets = tickets.filter((item) => item.id !== id);
  },
  get: async () => stubDetail,
  comment: async (_id, body) => ({
    id: 1,
    body,
    is_staff: false,
    created_at: new Date().toISOString(),
  }),
  uploadAttachmentWithProgress: async (_id, kind, file) => {
    const resumed = fixtureState.submissionSteps.includes("upload");
    fixtureState.submissionSteps.push("upload");
    if (logs === "failure") throw new Error("fetch failed");
    if (logs === "retry" && !resumed) {
      throw Object.assign(new Error("paused"), { name: "FeedbackUploadCanceledError" });
    }
    return {
      id: 1,
      kind,
      filename: file.filename ?? "diagnostic-logs.zip",
      size: 128,
      redacted: true,
      created_at: new Date().toISOString(),
    };
  },
  cancelUpload: async () => {},
  onDynamicUploadProgress: () => () => ({
    dispose: () => {
      fixtureState.submissionSteps.push("dispose");
    },
  }),
  uploadAttachmentData: async (id, kind, file) => {
    fixtureState.submissionSteps.push([id, kind, file.filename].join("/"));
    return {
      id: 2,
      kind,
      filename: file.filename,
      size: 64,
      redacted: false,
      created_at: new Date().toISOString(),
    };
  },
  getDeviceSnapshot: async () => ({
    appVersion: "6.6.32",
    osPlatform: "win32",
    osArch: "x64",
  }),
  prepareCompactLogArchive: async () => {
    fixtureState.submissionSteps.push("prepare");
    const archive = { path: "/tmp/diagnostic-logs.zip", size: 128 };
    if (!logs || logs === "legacy") return archive;
    if (logs === "count") return { ...archive, includedLogFiles: 1 };
    return {
      ...archive,
      includedLogFiles: logs === "empty" ? 0 : 3,
      truncatedLogFiles: logs === "partial" || logs === "retry" ? 2 : 0,
    };
  },
  cleanupPreparedLogArchive: async () => {
    fixtureState.submissionSteps.push("cleanup");
  },
};

function HelpEntry() {
  const tabs = useTabStoreApi();
  useEffect(() => {
    // 桌面有其他活动会话，Web 未打开工作区。两种情况都只应提交用户写下的建议。
    if (help !== "desktop") return;
    const workspacePath = "/fixture/unrelated";
    useLCodeSessionStore.getState().setConfigOptions(workspacePath, [
      {
        id: "model",
        category: "model",
        name: "Model",
        type: "select",
        currentValue: "unrelated-model",
        options: [{ value: "unrelated-model", name: "unrelated-display" }],
      },
    ]);
    tabs.setState({ activeWorkspacePath: workspacePath });
  }, [tabs]);
  return <WorkspaceHelpMenuButton isDesktop={help === "desktop"} />;
}

if (!help) useFeedbackStore.getState().openSubmit();

createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider initialLocale={locale}>
    <PlatformProvider platform={fixturePlatform}>
      <TabStoreProvider>
        <TooltipProvider>
          {help && <HelpEntry />}
          <FeedbackCenter feedbackService={feedbackService} platform={fixturePlatform} />
        </TooltipProvider>
      </TabStoreProvider>
    </PlatformProvider>
  </LCodeIntlProvider>,
);
