import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  appSettingsSchema,
  BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES,
  builtinSlashCommandSuggestions,
} from "@lcode/shared";
import type { IServiceAccessor } from "@lcode/services";
import type { ConversationRow } from "@lcode/shared/lcode-protocol-v4";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider, useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { ConversationTimeline } from "@/features/conversation/timeline/ConversationTimeline.js";
import { ChatPromptEditor } from "@/features/composer/editor/ChatPromptEditor.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/features/preview/model/codePreviewSettings.js";
import { platform } from "./git-backup-platform.js";
import "@lcode/ui/styles.css";

const WORKSPACE_PATH = "/fixture/placement-workspace";
const SESSION_ID = "sess-placement-1";

const query = new URLSearchParams(location.search);
const turnCount = Math.max(1, Number(query.get("turns") ?? "1") || 1);

const SLASH_COMMANDS = [
  { name: "review", description: "审查当前改动并指出潜在风险" },
  { name: "rename", description: "重命名当前会话标题" },
  { name: "reset", description: "重置当前会话上下文" },
  { name: "compact", description: "Compact the current conversation with optional instructions." },
  ...BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES.filter((entry) => entry.name === "learn")
    .flatMap(builtinSlashCommandSuggestions)
    .map(({ name, summary, usage }) => ({
      name,
      description: summary,
      inputHint: usage,
      source: "builtin" as const,
    })),
  {
    name: "memory",
    description: "Legacy memory description",
    source: "builtin" as const,
  },
  { name: "help", description: "Custom help description", source: "custom" as const },
  {
    name: "goal",
    description: "Show or set the current session goal.",
    source: "builtin" as const,
  },
  {
    name: "init",
    description: "Create or update workspace AGENTS.md instructions.",
    source: "builtin" as const,
  },
  { name: "plan", description: "Switch to Plan mode and optionally send a task." },
];

const SKILL_CATALOG = [
  {
    name: "chatcut-lipsync",
    description: "Read this skill first for mouth synchronization",
    source: "user" as const,
    enabled: true,
    scope: "user" as const,
    path: "/.lcode/skills/chatcut-lipsync/SKILL.md",
  },
  {
    name: "chatcut-multicam-sync",
    description: "REQUIRED READ: Align a loose batch of camera footage",
    source: "user" as const,
    enabled: true,
    scope: "user" as const,
    path: "/.lcode/skills/chatcut-multicam-sync/SKILL.md",
  },
  {
    name: "chatcut-music",
    description: "Read this skill first for generated background music/songs",
    source: "user" as const,
    enabled: true,
    scope: "user" as const,
    path: "/.lcode/skills/chatcut-music/SKILL.md",
  },
  {
    name: "chatcut-replace-background",
    description: "Replace backgrounds in fixed-camera video",
    source: "user" as const,
    enabled: true,
    scope: "user" as const,
    path: "/.lcode/skills/chatcut-replace-background/SKILL.md",
  },
  {
    name: "chatcut-rewrite-caption",
    description: "Rewrite animated captions and kinetic typography",
    source: "user" as const,
    enabled: true,
    scope: "user" as const,
    path: "/.lcode/skills/chatcut-rewrite-caption/SKILL.md",
  },
];

const WORKSPACE_FILES = [
  {
    name: "README.md",
    path: `${WORKSPACE_PATH}/README.md`,
    relativePath: "README.md",
    type: "file" as const,
  },
  {
    name: "ChatPromptEditor.tsx",
    path: `${WORKSPACE_PATH}/src/ChatPromptEditor.tsx`,
    relativePath: "src/ChatPromptEditor.tsx",
    type: "file" as const,
  },
  {
    name: "MentionPanel.tsx",
    path: `${WORKSPACE_PATH}/src/MentionPanel.tsx`,
    relativePath: "src/MentionPanel.tsx",
    type: "file" as const,
  },
  {
    name: "ConversationTimeline.tsx",
    path: `${WORKSPACE_PATH}/src/ConversationTimeline.tsx`,
    relativePath: "src/ConversationTimeline.tsx",
    type: "file" as const,
  },
  {
    name: "ConversationRowView.tsx",
    path: `${WORKSPACE_PATH}/src/ConversationRowView.tsx`,
    relativePath: "src/ConversationRowView.tsx",
    type: "file" as const,
  },
];

// 写入真实 store 的 workspace slash commands，使 SlashCommandPlugin 渲染完整候选。
useLCodeSessionStore.setState((state) => ({
  workspaces: {
    ...state.workspaces,
    [WORKSPACE_PATH]: {
      ...state.getWorkspaceState(WORKSPACE_PATH),
      slashCommands: SLASH_COMMANDS,
    },
  },
}));

const services = {
  settingService: {
    get: async () => appSettingsSchema.parse({}),
    update: async () => undefined,
  },
  clientConfigService: {
    getSnapshot: async () => ({ pluginStoreOrder: null }),
  },
  fileService: {
    searchWorkspaceFiles: async ({ query: searchQuery }: { query?: string }) => {
      const needle = (searchQuery ?? "").trim().toLowerCase();
      if (!needle) return WORKSPACE_FILES;
      return WORKSPACE_FILES.filter(
        (entry) =>
          entry.name.toLowerCase().includes(needle) ||
          entry.relativePath.toLowerCase().includes(needle),
      );
    },
  },
  subagentsService: {
    list: async () => [],
  },
  lcodeAgentService: {
    onAgentRuntimeRestarted: () => ({ dispose: () => undefined }),
    onDynamicSessionsIndexFrame: () => () => ({ dispose: () => undefined }),
    helloConversationV4: async () => ({ protocolVersion: 4 }),
    initializeConversationV4: async () => ({ initialized: true }),
    subscribeSessionsIndexV4: async () => ({
      subscriptionId: "sub-sessions-1",
      snapshot: {
        workspaceId: WORKSPACE_PATH,
        logEpoch: "epoch-1",
        seq: 1,
        sessions: [],
      },
    }),
    resyncSessionsIndexV4: async () => ({
      snapshot: {
        workspaceId: WORKSPACE_PATH,
        logEpoch: "epoch-1",
        seq: 1,
        sessions: [],
      },
    }),
    unsubscribeSessionsIndexV4: async () => undefined,
    getSkillReferenceCatalog: async () => ({
      skills: SKILL_CATALOG,
      authority: "session" as const,
    }),
  },
  pluginManagementService: {
    getPluginReferenceCatalog: async () => ({
      plugins: [],
      authority: "session" as const,
    }),
  },
  pluginMarketplaceService: {
    getCatalog: async () => ({ marketplaces: [], plugins: [] }),
  },
  sessionService: {
    listTasks: async () => [],
  },
} as unknown as IServiceAccessor;

function buildFixtureRows(count: number): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let rowId = 1;
  // 首轮前的「模型已切换」标记行，复现截图顶部边界几何。
  rows.push({
    rowId: rowId++,
    turnId: "turn-1",
    createdAt: 1_700_000_000_000,
    createdAtSeq: 1,
    kind: "timelineMarker",
    marker: {
      kind: "modelChange",
      fromProvider: "openai",
      fromModel: "gpt-4o",
      toProvider: "google",
      toModel: "gemini-4-neon",
    },
  } as unknown as ConversationRow);

  for (let index = 1; index <= count; index++) {
    const turnId = `turn-${index}`;
    const baseTime = 1_700_000_000_000 + index * 1000;
    rows.push({
      rowId: rowId++,
      turnId,
      createdAt: baseTime,
      createdAtSeq: rowId,
      kind: "turnHeader",
      origin: "userInput",
      executionKind: "agent",
      state: "completedSuccess",
    } as unknown as ConversationRow);
    rows.push({
      rowId: rowId++,
      turnId,
      entityId: `user-${index}`,
      createdAt: baseTime + 10,
      createdAtSeq: rowId,
      kind: "userInput",
      origin: "realUser",
      text: index === 1 ? "新建会话的第一条消息" : `第 ${index} 轮用户消息`,
      actions: { canEdit: true, canFork: false },
    } as unknown as ConversationRow);
    rows.push({
      rowId: rowId++,
      turnId,
      entityId: `assistant-${index}`,
      createdAt: baseTime + 20,
      createdAtSeq: rowId,
      kind: "assistantText",
      state: "complete",
      text:
        count > 1
          ? `第 ${index} 轮回复内容。\n\n这段回复用于撑开会话高度，验证滚动到顶部、中部和底部时行内编辑触发面板的方向切换与遮罩隔离。`
          : "已收到第一条消息。",
      actions: { canRetry: false, canFork: false },
    } as unknown as ConversationRow);
  }
  return rows;
}

function Fixture() {
  const { locale, setLocale } = useLCodeIntl();
  const [rows, setRows] = useState<ConversationRow[]>(() => buildFixtureRows(turnCount));
  const [composerText, setComposerText] = useState("");
  const [submitted, setSubmitted] = useState("");
  const rowContext = useMemo(
    () => ({
      workspacePath: WORKSPACE_PATH,
      sessionId: SESSION_ID,
      theme: "kraft" as const,
      codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
    }),
    [],
  );

  return (
    <div className="flex h-dvh w-screen flex-col overflow-hidden bg-background text-ui-base text-foreground">
      <header
        data-testid="fixture-workspace-header"
        className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-background px-4"
      >
        <span className="font-medium">LCode Workspace Header</span>
        <button
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setLocale(locale === "zh-CN" ? "en-US" : "zh-CN")}
        >
          Switch language
        </button>
        <span data-testid="fixture-composer-draft">{composerText}</span>
        <span hidden data-testid="fixture-submitted">
          {submitted}
        </span>
      </header>
      <main className="@container/conversation relative flex min-h-0 flex-1 flex-col">
        <ConversationTimeline
          rows={rows}
          totalCount={rows.length}
          sessionKey={SESSION_ID}
          rowContext={rowContext}
          onEdit={(target, nextText) => {
            setRows((current) =>
              current.map((row) =>
                row.rowId === target.rowId && row.kind === "userInput"
                  ? { ...row, text: nextText }
                  : row,
              ),
            );
            return true;
          }}
          bottomDock={
            <div className="w-full" data-testid="fixture-bottom-composer">
              <ChatPromptEditor
                workspacePath={WORKSPACE_PATH}
                taskId={SESSION_ID}
                placeholder="输入消息..."
                submitLabel="发送"
                showMentionButton
                showSlashButton
                inputTestId="fixture-main-input"
                shellTestId="fixture-main-shell"
                onChange={setComposerText}
                onSubmit={(value) => {
                  setSubmitted(value);
                  return true;
                }}
              />
            </div>
          }
        />
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <PlatformProvider platform={platform}>
    <ServiceProvider services={services}>
      <TabStoreProvider>
        <LCodeIntlProvider initialLocale="zh-CN">
          <TooltipProvider>
            <Fixture />
          </TooltipProvider>
        </LCodeIntlProvider>
      </TabStoreProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
