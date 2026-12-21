import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  TID_SETTINGS_MEMORY_SWITCH,
  TID_SETTINGS_SESSION_RECALL_HELP,
  TID_SETTINGS_SESSION_RECALL_SWITCH,
} from "@lcode/shared";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import enUS from "@/shared/i18n/locales/en-US.js";
import zhCN from "@/shared/i18n/locales/zh-CN.js";
import { MemorySettingsSection } from "./MemorySettingsSection.js";
import { MemoryGovernancePanel } from "./MemoryGovernancePanel.js";
import { MemoryRecallTrendChart } from "./MemoryRecallTrendChart.js";
import { MemoryWorkspaceContextBar } from "./MemoryWorkspaceContextBar.js";

test("memory settings exposes an independent automatic history recall switch and help trigger", () => {
  const markup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <MemorySettingsSection
        memoryEnabled={false}
        memoryService={{ listProjectMemories: async () => [] }}
        memoryStorageLocation="profile"
        onMemoryEnabledChange={async () => undefined}
        onMemoryStorageLocationChange={async (location) => ({
          location,
          copiedCount: 0,
          conflictCount: 0,
        })}
        onSessionRecallEnabledChange={async () => undefined}
        projectMemoryViewerAvailable={false}
        sessionRecallEnabled
      />
    </LCodeIntlProvider>,
  );

  assert.match(markup, /自动历史召回/);
  assert.match(markup, new RegExp(`data-testid="${TID_SETTINGS_MEMORY_SWITCH}"`));
  assert.match(markup, new RegExp(`data-testid="${TID_SETTINGS_SESSION_RECALL_SWITCH}"`));
  assert.match(markup, new RegExp(`data-testid="${TID_SETTINGS_SESSION_RECALL_HELP}"`));
  assert.match(markup, /aria-label="了解自动历史召回"/);
});

test("automatic history recall help explains scope, read-only behavior, and timing", () => {
  const zhHelp = zhCN["settings.memory.sessionRecallHelp"] ?? "";
  const enHelp = enUS["settings.memory.sessionRecallHelp"] ?? "";

  assert.match(zhHelp, /同一工作区/);
  assert.match(zhHelp, /只读/);
  assert.match(zhHelp, /已运行会话/);
  assert.match(enHelp, /same workspace/);
  assert.match(enHelp, /read-only/);
  assert.match(enHelp, /running sessions/);

  assert.match(zhCN["settings.composerPredictionsDescription"] ?? "", /按 Tab 主动请求/);
  assert.match(enUS["settings.composerPredictionsDescription"] ?? "", /press Tab/i);
});

test("local memory storage remains configurable while workspace memory is disabled", () => {
  const markup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <MemorySettingsSection
        memoryEnabled={false}
        memoryService={{ listProjectMemories: async () => [] }}
        memoryStorageLocation="profile"
        onMemoryEnabledChange={async () => undefined}
        onMemoryStorageLocationChange={async (location) => ({
          location,
          copiedCount: 0,
          conflictCount: 0,
        })}
        onSessionRecallEnabledChange={async () => undefined}
        projectMemoryViewerAvailable
        sessionRecallEnabled={false}
      />
    </LCodeIntlProvider>,
  );
  assert.match(markup, /data-testid="settings-memory-storage-location"/);
  assert.match(markup, /aria-label="首选记忆存储位置"/);
  assert.match(markup, /本机资料目录/);
  assert.match(markup, /不会自动写入项目/);
  assert.match(markup, /每个会话只使用一处记忆/);
  assert.match(markup, /只补齐缺少的文件/);
  assert.match(markup, /保留原文件/);
  assert.match(markup, /多文件夹项目以主文件夹为准/);
  assert.doesNotMatch(markup, /data-testid="settings-memory-storage-location"[^>]*disabled/);
});

test("U05 MemoryGovernancePanel renders 7d/30d recall stats, undo button, and scoped rejected ledger", () => {
  const markup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <MemoryGovernancePanel
        governance={{
          lockedFiles: ["workflow.md"],
          rejected: [
            {
              id: "r1",
              text: "Never upload screenshots to cloud",
              normalized: "never upload screenshots to cloud",
              workspaceKey: "scope:root",
              createdAt: 1780000000000,
            },
          ],
          lastConsolidation: {
            id: "c1",
            createdAt: 1780000000000,
            operationCount: 2,
          },
          recall: {
            recallTurns7d: 3,
            recallTurns30d: 9,
            injectedCount7d: 5,
            injectedCount30d: 14,
            verifiedPassed7d: 2,
            verifiedFailed7d: 0,
            feedbackRelevant30d: 4,
            feedbackNegative30d: 1,
            dailyRecalls7d: [
              { day: "2026-12-12", turns: 0, injected: 0 },
              { day: "2026-12-13", turns: 1, injected: 1 },
              { day: "2026-12-14", turns: 0, injected: 0 },
              { day: "2026-12-15", turns: 1, injected: 2 },
              { day: "2026-12-16", turns: 0, injected: 0 },
              { day: "2026-12-17", turns: 0, injected: 0 },
              { day: "2026-12-18", turns: 1, injected: 2 },
            ],
            perFile: {},
          },
        }}
        onUndoConsolidation={async () => ({ undoneCount: 2, skippedCount: 0, skippedFiles: [] })}
        onAddRejected={async () => undefined}
        onRemoveRejected={async () => undefined}
      />
    </LCodeIntlProvider>,
  );
  assert.match(markup, /活体记忆审计与治理/);
  assert.match(markup, /撤销上次整理/);
  assert.match(markup, /7 天召回/);
  assert.match(markup, /30 天召回/);
  assert.match(markup, /Never upload screenshots to cloud/);
});

test("three-region tabs expose default-on recall observation switch in policy tab", () => {
  const markup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <MemorySettingsSection
        memoryEnabled={false}
        memoryObservationEnabled
        memoryService={{ listProjectMemories: async () => [] }}
        memoryStorageLocation="profile"
        onMemoryEnabledChange={async () => undefined}
        onMemoryObservationEnabledChange={async () => undefined}
        onMemoryStorageLocationChange={async (location) => ({
          location,
          copiedCount: 0,
          conflictCount: 0,
        })}
        onSessionRecallEnabledChange={async () => undefined}
        projectMemoryViewerAvailable
        sessionRecallEnabled={false}
      />
    </LCodeIntlProvider>,
  );

  const settingsIdx = markup.indexOf('data-testid="settings-memory-tab-settings"');
  const libraryIdx = markup.indexOf('data-testid="settings-memory-tab-library"');
  const governanceIdx = markup.indexOf('data-testid="settings-memory-tab-governance"');
  assert.ok(settingsIdx > 0 && libraryIdx > settingsIdx && governanceIdx > libraryIdx);
  assert.match(markup, /data-testid="settings-memory-observation-switch"/);
  assert.match(markup, /记录 7 天 \/ 30 天真实召回统计/);
});

test("MemoryWorkspaceContextBar renders tail-preserving RTL/BDI path without breaking contiguous path text", () => {
  const memoryRoot = "E:\\Biancheng\\Ai\\zcode-full\\.lcode\\memory";
  const markup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <MemoryWorkspaceContextBar
        selectedWorkspace={{
          id: "zcode-full",
          label: "zcode-full",
          storageLocation: "workspace",
          memoryRoot,
          updatedAt: 1780000000000,
          files: [],
        }}
        workspaces={[]}
        refreshing={false}
        onScopeKeyChange={() => undefined}
        onRefresh={async () => undefined}
      />
    </LCodeIntlProvider>,
  );
  assert.match(markup, /dir="rtl"/);
  assert.ok(markup.includes(`<bdi dir="ltr">${memoryRoot}</bdi>`));
});

test("MemoryGovernancePanel shows paused observation notice and top recalled files when populated", () => {
  const markup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <MemoryGovernancePanel
        memoryObservationEnabled={false}
        onEnableObservation={async () => undefined}
        onSelectFile={() => undefined}
        governance={{
          lockedFiles: ["workflow.md"],
          rejected: [],
          recall: {
            recallTurns7d: 2,
            recallTurns30d: 4,
            injectedCount7d: 3,
            injectedCount30d: 7,
            verifiedPassed7d: 1,
            verifiedFailed7d: 0,
            feedbackRelevant30d: 2,
            feedbackNegative30d: 0,
            dailyRecalls7d: [
              { day: "2026-12-13", turns: 0, injected: 0 },
              { day: "2026-12-14", turns: 0, injected: 0 },
              { day: "2026-12-15", turns: 1, injected: 1 },
              { day: "2026-12-16", turns: 0, injected: 0 },
              { day: "2026-12-17", turns: 0, injected: 0 },
              { day: "2026-12-18", turns: 1, injected: 2 },
              { day: "2026-12-19", turns: 0, injected: 0 },
            ],
            perFile: {
              "workflow.md": { fileName: "workflow.md", recalls7d: 2, recalls30d: 4 },
            },
          },
        }}
      />
    </LCodeIntlProvider>,
  );

  assert.match(markup, /data-testid="settings-memory-enable-observation"/);
  assert.match(markup, /召回统计已暂停/);
  assert.match(markup, /data-testid="memory-top-file-workflow\.md"/);
  assert.match(markup, /高频召回记忆排行/);
});

test("MemoryRecallTrendChart renders quiet empty plot overlay when all days are zero", () => {
  const markup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <MemoryRecallTrendChart
        hasRecalls30d={false}
        buckets={[
          { day: "2026-12-13", turns: 0, injected: 0 },
          { day: "2026-12-14", turns: 0, injected: 0 },
          { day: "2026-12-15", turns: 0, injected: 0 },
          { day: "2026-12-16", turns: 0, injected: 0 },
          { day: "2026-12-17", turns: 0, injected: 0 },
          { day: "2026-12-18", turns: 0, injected: 0 },
          { day: "2026-12-19", turns: 0, injected: 0 },
        ]}
      />
    </LCodeIntlProvider>,
  );

  assert.match(markup, /data-testid="memory-recall-trend-chart"/);
  assert.match(markup, /近 30 天暂无真实召回记录/);
  assert.match(markup, /12-19/);
});
