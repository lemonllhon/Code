import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { LspWorkspaceStatus } from "@lcode/shared";
import type { useLspSettings } from "@/shared/hooks/useLspSettings.js";
import type { LocalLspProjectGroup } from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import zhCN from "@/shared/i18n/locales/zh-CN.js";
import { LspProjectsOverview, resolveLspRuntimeKey } from "./LspProjectsOverview.js";
import {
  LspAuthorizedRootsNotice,
  resolveLspAuthorizedRootsState,
} from "./LanguageServersSection.js";

type Settings = ReturnType<typeof useLspSettings>;

function member(id: string, workspacePath: string) {
  return { id, label: id, workspacePath, remote: false };
}

function workspaceStatus(
  workspacePath: string,
  overrides: Partial<LspWorkspaceStatus> = {},
): LspWorkspaceStatus {
  return { workspacePath, ...overrides };
}

function projectGroups(): LocalLspProjectGroup[] {
  return [
    {
      id: "g1",
      name: "Group One",
      isCurrent: true,
      members: [member("a", "/a"), member("b", "/b")],
    },
    {
      id: "g2",
      name: "Group Two",
      isCurrent: false,
      members: [member("c", "/c")],
    },
  ];
}

function mockSettings(
  input: {
    statuses?: ReadonlyMap<string, LspWorkspaceStatus>;
    livePhase?: Settings["livePhase"];
    pending?: boolean;
    enabled?: boolean;
  } = {},
): Settings {
  return {
    snapshot: {
      root: "/a",
      enabled: input.enabled ?? true,
      trusted: true,
      source: "automatic",
      servers: [],
    },
    statuses: input.statuses ?? new Map(),
    livePhase: input.livePhase ?? "ready",
    pending: input.pending ?? false,
    setGroupTrusted() {},
  } as unknown as Settings;
}

function renderOverview(settings: Settings) {
  return renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <LspProjectsOverview
        projectGroups={projectGroups()}
        primaryWorkspacePath="/a"
        settings={settings}
      />
    </LCodeIntlProvider>,
  );
}

test("P2-1: 读取失败时主目录显示运行状态未知，而不是待命或已启动", () => {
  const markup = renderOverview(
    mockSettings({
      livePhase: "error",
      statuses: new Map([
        [
          "/b",
          workspaceStatus("/b", { root: "/b", enabled: false, trusted: false, running: false }),
        ],
      ]),
    }),
  );
  assert.match(markup, /运行状态未知/);
  assert.doesNotMatch(markup, /待命/);
  assert.doesNotMatch(markup, /已启动/);
});

test("P2-3: 已授权成员与未知成员并存时按钮提供可执行的全部关闭，并说明作用范围", () => {
  const markup = renderOverview(
    mockSettings({
      statuses: new Map([
        ["/a", workspaceStatus("/a", { root: "/a", enabled: true, trusted: true, running: false })],
        ["/b", workspaceStatus("/b")],
      ]),
    }),
  );
  const g1Button = markup.slice(
    markup.indexOf('data-testid="lsp-project-batch-g1"'),
    markup.indexOf('data-testid="lsp-project-batch-g2"'),
  );
  assert.match(g1Button, /全部关闭/);
  assert.doesNotMatch(g1Button, /全部开启/);
  assert.match(markup, /1\/2/);
  assert.match(g1Button, /不参与/);
});

test("P2-3: 没有可执行成员时按钮禁用并说明原因", () => {
  const markup = renderOverview(mockSettings());
  assert.match(markup, /data-testid="lsp-project-batch-g1"/);
  assert.match(markup, /data-testid="lsp-project-batch-g2"/);
  assert.match(
    markup,
    /<button[^>]*disabled=""[^>]*data-testid="lsp-project-batch-g2"|<button[^>]*data-testid="lsp-project-batch-g2"[^>]*disabled=""/,
  );
  assert.match(markup, /没有可切换/);
});

test("P2-1: 明确的待命与已启动仍然区分", () => {
  assert.equal(resolveLspRuntimeKey({ running: false, enabled: true, trusted: true }), "standby");
  assert.equal(resolveLspRuntimeKey({ running: true, enabled: true, trusted: true }), "running");
  assert.equal(
    resolveLspRuntimeKey({ running: undefined, enabled: true, trusted: true }),
    "unknown",
  );
  const knownStatuses = (running: boolean) =>
    new Map([
      ["/a", workspaceStatus("/a", { root: "/a", enabled: true, trusted: true, running })],
      ["/b", workspaceStatus("/b", { root: "/b", enabled: false, trusted: false, running: false })],
      ["/c", workspaceStatus("/c", { root: "/c", enabled: false, trusted: false, running: false })],
    ]);
  const standby = renderOverview(
    mockSettings({ livePhase: "ready", statuses: knownStatuses(false) }),
  );
  assert.doesNotMatch(standby, /运行状态未知/);
  assert.doesNotMatch(standby, /已启动/);
  const running = renderOverview(
    mockSettings({ livePhase: "ready", statuses: knownStatuses(true) }),
  );
  assert.match(running, /已启动/);
  assert.doesNotMatch(running, /运行状态未知/);
});

test("P2-3: 另一目录明确未授权时，保留全部开启操作", () => {
  const markup = renderOverview(
    mockSettings({
      statuses: new Map([
        [
          "/b",
          workspaceStatus("/b", { root: "/b", enabled: true, trusted: false, running: false }),
        ],
      ]),
    }),
  );
  assert.match(markup, /data-testid="lsp-project-batch-g1"[^>]*>全部开启/);
});

test("P2-3: 全部已授权但总开关关闭时应提供开启操作", () => {
  const markup = renderOverview(
    mockSettings({
      enabled: false,
      statuses: new Map([
        [
          "/b",
          workspaceStatus("/b", { root: "/b", enabled: false, trusted: true, running: false }),
        ],
      ]),
    }),
  );
  assert.match(markup, /data-testid="lsp-project-batch-g1"[^>]*>全部开启/);
});

test("P2-2: 只有覆盖全部登记根且确知都未授权才显示全机空状态", () => {
  const base = {
    primaryWorkspacePath: "/a",
    snapshotTrusted: false,
    watchedPaths: ["/a", "/b"],
    livePhase: "ready" as const,
  };
  assert.equal(
    resolveLspAuthorizedRootsState({ ...base, statuses: new Map([["/b", { trusted: false }]]) }),
    "none",
  );
  assert.equal(resolveLspAuthorizedRootsState({ ...base, statuses: new Map() }), "unknown");
  assert.equal(
    resolveLspAuthorizedRootsState({
      ...base,
      livePhase: "error",
      statuses: new Map([["/b", { trusted: false }]]),
    }),
    "unknown",
  );
  assert.equal(
    resolveLspAuthorizedRootsState({ ...base, statuses: new Map([["/b", { trusted: true }]]) }),
    "authorized",
  );
  for (const watchedPaths of [
    ["/a", "/b", "/c"],
    ["/a", "/c", "/b"],
  ]) {
    assert.equal(
      resolveLspAuthorizedRootsState({
        ...base,
        watchedPaths,
        statuses: new Map([["/c", { trusted: true }]]),
      }),
      "authorized",
      "已授权目录的顺序不能影响全机结论",
    );
  }
});

test("P2-2: 未知授权状态显示中性提示而不是全机空状态", () => {
  const message = (key: string) => {
    const value = (zhCN as unknown as Record<string, string>)[`settings.lsp.${key}`];
    assert.ok(value, `missing locale entry ${key}`);
    return value;
  };
  const render = (state: "unknown" | "none") =>
    renderToStaticMarkup(
      <LCodeIntlProvider initialLocale="zh-CN">
        <LspAuthorizedRootsNotice state={state} message={message} onManage={() => {}} />
      </LCodeIntlProvider>,
    );
  const unknown = render("unknown");
  assert.match(unknown, /尚无法确认/);
  assert.match(unknown, /data-testid="lsp-auth-unknown-notice"/);
  assert.doesNotMatch(unknown, /当前尚无已授权的本机项目目录/);
  assert.match(render("none"), /当前尚无已授权的本机项目目录/);
});
