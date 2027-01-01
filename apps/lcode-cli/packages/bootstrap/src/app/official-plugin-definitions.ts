import { OFFICIAL_CREATOR_PLUGIN_DEFINITIONS } from "./official-creator-plugin-definitions.js";
import type { OfficialPluginDefinition } from "./official-plugin-contracts.js";
export type {
  OfficialPluginDefinition,
  OfficialPluginListingSeed,
} from "./official-plugin-contracts.js";
import { LCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@lcode/contracts";
import {
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID,
  LCODE_NODE_REPL_HOST_PLUGIN_ID,
} from "@lcode/shared";

// 内置插件的商店信息 seed（写入官方 `lcode-plugins-official` marketplace.json），
// 展示图标由 UI 本地打包资源提供，不依赖外部 CDN。

const OFFICIAL_BROWSER_USE_PLUGIN_NAME = "browser-use";
export const OFFICIAL_BROWSER_USE_PLUGIN_ID = LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID;
/**
 * node_repl 宿主。它不是面向用户的插件：没有 skill、没有 listing、不进市场，唯一职责是
 * 携带 `dist/mcp/server.js` 这个 Browser Use 与 Computer Use 共用的运行时产物。
 */
export const OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME = "node-repl-host";
export const OFFICIAL_NODE_REPL_HOST_PLUGIN_ID = LCODE_NODE_REPL_HOST_PLUGIN_ID;
const OFFICIAL_CUA_PLUGIN_NAME = "computer-use";
export const OFFICIAL_CUA_PLUGIN_ID = LCODE_CUA_OFFICIAL_PLUGIN_ID;

const LEMON_AUTHOR = { name: "Lemon" } as const;

const OFFICIAL_NODE_REPL_HOST_REQUIRED_SEED_PATHS = [
  "NOTICE.md",
  "LICENSE",
  "dist/mcp/server.js",
  "dist/mcp/executor.js",
  "dist/mcp/executor-worker.js",
] as const;

const OFFICIAL_BROWSER_USE_REQUIRED_SEED_PATHS = [
  "NOTICE.md",
  "LICENSE",
  "docs/api.json",
  "docs/documents.json",
  "docs/overview.md",
  // documents.json 已注册 recording lookup；若不强制校验正文，会 seed 出无法读取录屏指南的残缺插件。
  "docs/recording.md",
  "docs/workflow.md",
  "scripts/browser-client.mjs",
  "skills/control-browser/SKILL.md",
  "skills/web-gui-tester/SKILL.md",
] as const;

const OFFICIAL_CUA_REQUIRED_SEED_PATHS = [
  "docs/computer-use.md",
  "scripts/computer-use-client.mjs",
  "scripts/action-verification.mjs",
  "scripts/context-guard.mjs",
  "scripts/browser-tabs.mjs",
  "scripts/background-elements.mjs",
  "scripts/scroll-evidence.mjs",
  "scripts/result-envelope.mjs",
  "skills/computer-use/SKILL.md",
] as const;

// Lemon Guide 是配置/排障内容包；命令、技能、参考与示例必须完整。
const OFFICIAL_LCODE_GUIDE_REQUIRED_SEED_PATHS = [
  "README.md",
  "NOTICE.md",
  "LICENSE",
  "commands/guide.md",
  "skills/lcode-configuration-guide/SKILL.md",
  "skills/diagnosing-lcode-mcp/SKILL.md",
  "skills/diagnosing-lcode-commands/SKILL.md",
  "skills/diagnosing-lcode-skills/SKILL.md",
  "skills/diagnosing-lcode-hooks/SKILL.md",
  "skills/diagnosing-lcode-plugins/SKILL.md",
  "skills/lcode-configuration-guide/references/configuration.md",
  "skills/lcode-configuration-guide/references/mcp.md",
  "skills/lcode-configuration-guide/references/commands.md",
  "skills/lcode-configuration-guide/references/skills.md",
  "skills/lcode-configuration-guide/references/hooks.md",
  "skills/lcode-configuration-guide/references/plugins.md",
  "skills/lcode-configuration-guide/references/troubleshooting.md",
  "skills/lcode-configuration-guide/examples/mcp-stdio.json",
  "skills/lcode-configuration-guide/examples/mcp-http.json",
  "skills/lcode-configuration-guide/examples/hooks-process.json",
  "skills/lcode-configuration-guide/examples/plugin-state.json",
] as const;

const OFFICIAL_LEMON_WORKFLOW_REQUIRED_SEED_PATHS = [
  "commands/lemon.md",
  "commands/verify.md",
  "commands/recall.md",
  "commands/catchup.md",
  "commands/benchmark.md",
  "commands/prototype.md",
  "commands/reframe.md",
  "scripts/project-verification.mjs",
  "scripts/experiment.mjs",
  "templates/arena.dwf.ts",
  "commands/insights.md",
  "skills/verifiable-delivery/SKILL.md",
  "scripts/lcode-insights.mjs",
  "scripts/insight-evaluation.mjs",
  "scripts/insight-evidence.mjs",
  "skills/ponytail/SKILL.md",
  "skills/caveman/SKILL.md",
  "skills/dynamic-workflows/SKILL.md",
  "skills/dynamic-workflows/examples.md",
  "skills/dynamic-workflows/patterns.md",
  "templates/review-diff.dwf.ts",
  "templates/plan-implement-verify.dwf.ts",
  "templates/deep-investigate.dwf.ts",
] as const;

export const OFFICIAL_PLUGIN_DEFINITIONS: readonly OfficialPluginDefinition[] = [
  {
    // 无 listing：宿主不进市场、不对用户露出。它必须始终可用，因为 node_repl 的注册门禁
    // 是「Browser Use 或 Computer Use 任一启用」，宿主自己不参与那个判断。
    defaultEnabled: true,
    name: OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME,
    requiredSeedPaths: OFFICIAL_NODE_REPL_HOST_REQUIRED_SEED_PATHS,
    rootCandidates: [
      "apps/lcode-cli/packages/node-repl-host",
      "packages/node-repl-host",
      "../node-repl-host",
      "../../node-repl-host",
      "../../../node-repl-host",
    ],
    version: "0.1.0",
  },
  {
    // Lemon 的 Browser Use 发布包只贡献自己的 SDK/docs/skills；宿主 node_repl 独立注入。
    defaultEnabled: true,
    hostMcpServerNames: ["node_repl"],
    listing: {
      author: LEMON_AUTHOR,
      category: "productivity",
      displayName: "Browser Use",
      displayName_i18n: { "zh-CN": "浏览器操作" },
      description_i18n: {
        "zh-CN": "操作 LCode 内置浏览器，检查网页并验证交互。",
      },
    },
    name: OFFICIAL_BROWSER_USE_PLUGIN_NAME,
    requiredSeedPaths: OFFICIAL_BROWSER_USE_REQUIRED_SEED_PATHS,
    rootCandidates: [
      "apps/lcode-cli/plugins/browser-use-plugin",
      "plugins/browser-use-plugin",
      "../plugins/browser-use-plugin",
      "../../plugins/browser-use-plugin",
      "../../../plugins/browser-use-plugin",
      "packages/browser-use-plugin",
      "../browser-use-plugin",
      "../../browser-use-plugin",
      "../../../browser-use-plugin",
    ],
    version: "0.1.0",
  },
  ...OFFICIAL_CREATOR_PLUGIN_DEFINITIONS,
  {
    // 纯内容型插件：只贡献命令和技能。运行、恢复、owner/lease 与 journal 继续由现有
    // dynamic workflow runtime 持有，插件本身不建立第二份状态或后台进程。
    defaultEnabled: true,
    listing: {
      author: LEMON_AUTHOR,
      category: "developer-tools",
      displayName: "Lemon Workflow",
      displayName_i18n: { "zh-CN": "Lemon 工作流" },
      description_i18n: {
        "zh-CN": "规划和审查改动，生成项目验收步骤，比较方案与性能，回顾项目决策。",
      },
      examplePrompts: [
        "/lemon review the current changes with a dynamic workflow",
        "/verify draft",
        "/catchup",
      ],
      examplePrompts_i18n: {
        "zh-CN": ["/lemon 用动态工作流审查当前改动", "/verify draft", "/catchup"],
      },
    },
    name: "lemon-workflow",
    requiredSeedPaths: OFFICIAL_LEMON_WORKFLOW_REQUIRED_SEED_PATHS,
    rootCandidates: [
      "apps/lcode-cli/plugins/lemon-workflow-plugin",
      "plugins/lemon-workflow-plugin",
      "../plugins/lemon-workflow-plugin",
      "../../plugins/lemon-workflow-plugin",
      "../../../plugins/lemon-workflow-plugin",
      "packages/lemon-workflow-plugin",
      "../lemon-workflow-plugin",
      "../../lemon-workflow-plugin",
      "../../../lemon-workflow-plugin",
    ],
    version: "0.2.0",
  },
  {
    // 纯内容型插件（只有 commands + skills，无 MCP / 无系统依赖），默认启用，
    // 配置与诊断归 Lemon Guide；动态工作流继续由独立 Lemon Workflow 提供。
    defaultEnabled: true,
    listing: {
      author: LEMON_AUTHOR,
      category: "utilities",
      displayName: "LCode Guide",
      displayName_i18n: { "zh-CN": "LCode 使用指南" },
      description_i18n: {
        "zh-CN": "提供 LCode 配置指南与插件、技能、MCP、命令和钩子诊断。",
      },
      examplePrompts: [
        "How do I configure MCP servers in LCode?",
        "Diagnose my current LCode setup",
      ],
      examplePrompts_i18n: {
        "zh-CN": ["LCode 里怎么配置 MCP 服务器？", "帮我诊断当前的 LCode 配置"],
      },
    },
    name: "lcode-guide",
    requiredSeedPaths: OFFICIAL_LCODE_GUIDE_REQUIRED_SEED_PATHS,
    rootCandidates: [
      "apps/lcode-cli/plugins/lcode-guide-plugin",
      "plugins/lcode-guide-plugin",
      "../plugins/lcode-guide-plugin",
      "../../plugins/lcode-guide-plugin",
      "../../../plugins/lcode-guide-plugin",
      "packages/lcode-guide-plugin",
      "../lcode-guide-plugin",
      "../../lcode-guide-plugin",
      "../../../lcode-guide-plugin",
    ],
    version: "0.1.0",
  },
  {
    // Lemon 电脑控制缺省开启；配置里的显式 false / suppression 继续优先。
    // Helper 保持按需启动，不能把默认启用变成打开应用即驱动桌面或扩大权限。
    defaultEnabled: true,
    name: OFFICIAL_CUA_PLUGIN_NAME,
    hostMcpServerNames: ["node_repl"],
    listing: {
      author: LEMON_AUTHOR,
      category: "productivity",
      displayName: "Computer Use",
      displayName_i18n: { "zh-CN": "电脑控制" },
      description_i18n: {
        "zh-CN": "自动化桌面应用：智能体驱动鼠标、键盘与界面元素，代你完成实际任务。",
      },
    },
    rootCandidates: [
      "apps/lcode-cli/plugins/lcode-cua-plugin",
      "plugins/lcode-cua-plugin",
      "../plugins/lcode-cua-plugin",
      "../../plugins/lcode-cua-plugin",
      "../../../plugins/lcode-cua-plugin",
      "packages/lcode-cua-plugin",
      "../lcode-cua-plugin",
      "../../lcode-cua-plugin",
      "../../../lcode-cua-plugin",
    ],
    requiredSeedPaths: OFFICIAL_CUA_REQUIRED_SEED_PATHS,
    runtimeTopLevelPaths: [],
    version: "0.1.4",
  },
];

// 在 official plugin 定义里标了 defaultEnabled: true 的, 拼成 `<name>@lcode-plugins-official` 形式,
// 透传给 adapter 让它在用户没显式配置时默认开启。
export const DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set(
  OFFICIAL_PLUGIN_DEFINITIONS.filter((definition) => definition.defaultEnabled).map(
    (definition) => `${definition.name}@${LCODE_OFFICIAL_PLUGIN_MARKETPLACE}`,
  ),
);

export function resolveOfficialPluginHostMcpServerNames(pluginId: string): string[] {
  const definition = OFFICIAL_PLUGIN_DEFINITIONS.find(
    (candidate) => `${candidate.name}@${LCODE_OFFICIAL_PLUGIN_MARKETPLACE}` === pluginId,
  );
  return definition?.hostMcpServerNames ? [...definition.hostMcpServerNames] : [];
}

/**
 * 官方插件由 host CLI 注入的 MCP（如 browser-use 的 `node_repl`）server name 不带 `plugin:` 前缀，
 * 资源管理器归属插件时需要反查所属官方插件名。
 */
export function resolveOfficialPluginNameByHostMcpServerName(
  serverName: string,
): string | undefined {
  return OFFICIAL_PLUGIN_DEFINITIONS.find((definition) =>
    definition.hostMcpServerNames?.includes(serverName),
  )?.name;
}
