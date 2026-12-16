import assert from "node:assert/strict";
import test from "node:test";
import type { ModelSelectionView } from "@lcode/services";
import type { AppSettings } from "@lcode/shared";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { buildPlanChoicesFromView, collectLocalSubagentProjects } from "./planModelHelpers.js";

test("collectLocalSubagentProjects 汇聚打开的工作区、最近项目、项目定义与历史绑定并排除远端和归档项目", () => {
  const workspaceTabs = [
    {
      id: "tab-local",
      kind: "workspace",
      label: "zcode-full",
      workspacePath: "/work/zcode-full",
    },
    {
      id: "tab-remote",
      kind: "workspace",
      label: "remote-box",
      workspacePath: "/srv/app",
      workspaceIdentity: "ssh://box/srv/app",
      remoteSessionId: "rs-1",
    },
  ] as unknown as WorkspaceTabState[];

  const settings = {
    recentProjects: ["/work/zcode-full", "/work/recent-app"],
    projectDefinitions: {
      projects: [
        {
          id: "proj-1",
          name: "LCode Core",
          primaryFolderPath: "/work/zcode-full",
        },
        {
          id: "proj-archived",
          name: "Old Repo",
          primaryFolderPath: "/work/archived-repo",
          archivedAt: "2026-01-01T00:00:00Z",
        },
      ],
    },
  } as unknown as AppSettings;

  const projects = collectLocalSubagentProjects({
    workspaceTabs,
    settings,
    boundPaths: ["/work/closed-bound-repo", "remote:ssh:box:/srv/app"],
  });

  assert.deepEqual(
    projects.map((item) => ({
      key: item.key,
      label: item.label,
      opened: item.opened,
      fromHistory: item.fromHistory,
    })),
    [
      { key: "/work/zcode-full", label: "LCode Core", opened: true, fromHistory: false },
      { key: "/work/recent-app", label: "recent-app", opened: false, fromHistory: false },
      {
        key: "/work/closed-bound-repo",
        label: "closed-bound-repo",
        opened: false,
        fromHistory: true,
      },
    ],
  );
});

test("buildPlanChoicesFromView 过滤不兼容供应商并保留模型友好展示名", () => {
  const view = {
    revision: 1,
    providers: [
      {
        providerId: "hidden-zhipu",
        providerName: "Zhipu Account",
        config: {
          access: { type: "zhipu-account" },
          api: { type: "openai-chat-completions" },
        },
        models: [
          {
            modelId: "glm-hidden",
            config: { optionSpecs: { reasoningLevel: { values: ["high"] } } },
          },
        ],
      },
      {
        providerId: "openai",
        providerName: "OpenAI",
        config: {
          api: { type: "openai-responses" },
        },
        models: [
          {
            modelId: "gpt-5.4",
            catalog: { name: "GPT-5.4 Pro" },
            config: {
              optionSpecs: {
                reasoningLevel: { values: ["low", "high"] },
                speed: { values: ["default", "priority"] },
              },
            },
          },
        ],
      },
    ],
  } as unknown as ModelSelectionView;

  const choices = buildPlanChoicesFromView(view);
  assert.equal(choices.length, 1);
  assert.equal(choices[0]?.providerName, "OpenAI");
  assert.equal(choices[0]?.displayName, "GPT-5.4 Pro");
  assert.equal(choices[0]?.selection.providerId, "openai");
  assert.equal(choices[0]?.selection.modelId, "gpt-5.4");
  assert.deepEqual(choices[0]?.reasoningLevel, ["low", "high"]);
  assert.deepEqual(choices[0]?.speed, ["default", "priority"]);
});
