import { posix } from "node:path";

export const REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME = "packages";
export const REMOTE_LANGUAGE_SERVER_COMPONENT_ID = "language-servers";
export const REMOTE_LANGUAGE_SERVER_SUBDIR_NAME = "language-servers";

export const REMOTE_LANGUAGE_SERVER_PROGRAMS = [
  "phpantom/phpantom_lsp",
  "rust-analyzer/rust-analyzer",
  "gopls/gopls",
  "clangd/bin/clangd",
];

export const REMOTE_LANGUAGE_SERVER_PORTABLE_REQUIRED_RELATIVE_PATHS = [
  "typescript-language-server/lib/cli.mjs",
  "typescript/lib/tsserver.js",
  "basedpyright/langserver.index.js",
  "manifest.json",
  "vue/lib/server.cjs",
  "vue/types/props-fallback.d.ts",
  "vue/types/template-helpers.d.ts",
  "vue/types/vue-3.4-shims.d.ts",
  "yaml/lib/server.cjs",
  "yaml/LICENSES.txt",
  "xml/lib/server.cjs",
  "xml/LICENSES.txt",
  ...["json", "css", "toml", "tailwind", "markdown", "bash"].flatMap((id) => [
    id + "/lib/server.cjs",
    id + "/LICENSES.txt",
  ]),
] as const;

export const REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS = [
  ...REMOTE_LANGUAGE_SERVER_PORTABLE_REQUIRED_RELATIVE_PATHS,
  ...REMOTE_LANGUAGE_SERVER_PROGRAMS,
] as const;

export const REMOTE_AGENT_OFFICIAL_PLUGIN_PACKAGE_NAMES = [
  "plugin-creator-plugin",
  "skill-creator-plugin",
  "browser-use-plugin",
  "node-repl-host",
  "lemon-workflow-plugin",
  "lcode-guide-plugin",
] as const;

export const REMOTE_AGENT_OFFICIAL_PLUGIN_INCLUDED_TOP_LEVEL_PATHS = [
  ".mcp.json",
  ".lcode-plugin",
  "README.md",
  "NOTICE.md",
  "LICENSE",
  // 开发态远程插件复制使用独立白名单，遗漏 agents 会只在远端丢失子代理。
  "agents",
  "commands",
  "dist",
  "docs",
  "hooks",
  "output-styles",
  "package.json",
  // Browser bootstrap 会从插件根目录动态导入 scripts/browser-client.mjs。
  // 开发态 SSH 部署若漏掉 scripts，会出现 MCP server 已启动但浏览器绑定无法初始化的半成品状态。
  "scripts",
  "skills",
  "templates",
] as const;

export const REMOTE_AGENT_BUILTIN_PLUGIN_REQUIRED_RELATIVE_PATHS = [
  "plugin-creator-plugin/README.md",
  "plugin-creator-plugin/NOTICE.md",
  "plugin-creator-plugin/LICENSE",
  "plugin-creator-plugin/commands/create-plugin.md",
  "plugin-creator-plugin/skills/plugin-creator/SKILL.md",
  "plugin-creator-plugin/skills/plugin-creator/scripts/create-basic-plugin.mjs",
  "plugin-creator-plugin/skills/plugin-creator/scripts/marketplace-files.mjs",
  "plugin-creator-plugin/skills/plugin-creator/scripts/scaffold-files.mjs",
  "plugin-creator-plugin/skills/plugin-creator/scripts/upsert-dev-marketplace.mjs",
  "plugin-creator-plugin/skills/plugin-creator/scripts/validate-plugin.mjs",
  "plugin-creator-plugin/skills/plugin-creator/references/plugin-json-spec.md",
  "plugin-creator-plugin/skills/plugin-creator/references/installing-and-updating.md",
  "plugin-creator-plugin/skills/plugin-creator/references/testing.md",
  "skill-creator-plugin/README.md",
  "skill-creator-plugin/NOTICE.md",
  "skill-creator-plugin/LICENSE",
  "skill-creator-plugin/commands/create-skill.md",
  "skill-creator-plugin/skills/skill-creator/SKILL.md",
  "skill-creator-plugin/skills/skill-creator/scripts/skill-files.mjs",
  "skill-creator-plugin/skills/skill-creator/scripts/init-skill.mjs",
  "skill-creator-plugin/skills/skill-creator/scripts/skill-frontmatter.mjs",
  "skill-creator-plugin/skills/skill-creator/scripts/validate-skill.mjs",
  "skill-creator-plugin/skills/skill-creator/scripts/validate-evals.mjs",
  "skill-creator-plugin/skills/skill-creator/scripts/compare-evals.mjs",
  "skill-creator-plugin/skills/skill-creator/references/authoring.md",
  "skill-creator-plugin/skills/skill-creator/references/testing.md",
  "lcode-guide-plugin/README.md",
  "lcode-guide-plugin/NOTICE.md",
  "lcode-guide-plugin/LICENSE",
  "lcode-guide-plugin/commands/guide.md",
  "lcode-guide-plugin/skills/lcode-configuration-guide/SKILL.md",
  "lcode-guide-plugin/skills/diagnosing-lcode-mcp/SKILL.md",
  "lcode-guide-plugin/skills/diagnosing-lcode-commands/SKILL.md",
  "lcode-guide-plugin/skills/diagnosing-lcode-skills/SKILL.md",
  "lcode-guide-plugin/skills/diagnosing-lcode-hooks/SKILL.md",
  "lcode-guide-plugin/skills/diagnosing-lcode-plugins/SKILL.md",
  "lcode-guide-plugin/skills/lcode-configuration-guide/references/configuration.md",
  "lcode-guide-plugin/skills/lcode-configuration-guide/references/mcp.md",
  "lcode-guide-plugin/skills/lcode-configuration-guide/references/commands.md",
  "lcode-guide-plugin/skills/lcode-configuration-guide/references/skills.md",
  "lcode-guide-plugin/skills/lcode-configuration-guide/references/hooks.md",
  "lcode-guide-plugin/skills/lcode-configuration-guide/references/plugins.md",
  "lcode-guide-plugin/skills/lcode-configuration-guide/references/troubleshooting.md",
  "lcode-guide-plugin/skills/lcode-configuration-guide/examples/mcp-stdio.json",
  "lcode-guide-plugin/skills/lcode-configuration-guide/examples/mcp-http.json",
  "lcode-guide-plugin/skills/lcode-configuration-guide/examples/hooks-process.json",
  "lcode-guide-plugin/skills/lcode-configuration-guide/examples/plugin-state.json",
  ...REMOTE_AGENT_OFFICIAL_PLUGIN_PACKAGE_NAMES.map(
    (packageName) => `${packageName}/.lcode-plugin/plugin.json`,
  ),
  // 只校验 Browser Use manifest 会把“有插件壳”的残缺目录
  // 误判为可复用。生产 remote、开发态 remote 与 release source 校验共用这份必需资产合同。
  //
  // 这里只能列 browser-use **自己产出**的资产。node_repl 宿主抽成 @lcode/node-repl-host 后
  // browser-use 不再产出 dist/mcp/server.js；
  // 本清单里指向不存在的文件，会让远端资产校验对着幽灵路径报缺失。
  // 远端也必须更新独立宿主及执行器；只复制旧缓存的 server.js 会让按需首次调用缺少 Worker。
  "node-repl-host/dist/mcp/server.js",
  "node-repl-host/NOTICE.md",
  "node-repl-host/LICENSE",
  "node-repl-host/dist/mcp/executor.js",
  "node-repl-host/dist/mcp/executor-worker.js",
  "browser-use-plugin/docs/api.json",
  "browser-use-plugin/NOTICE.md",
  "browser-use-plugin/LICENSE",
  "browser-use-plugin/docs/documents.json",
  "browser-use-plugin/docs/overview.md",
  // 远端缓存若缺少 recording 正文，documents.json 仍会错误宣告该 lookup 可用。
  "browser-use-plugin/docs/recording.md",
  "browser-use-plugin/docs/workflow.md",
  "browser-use-plugin/scripts/browser-client.mjs",
  "browser-use-plugin/skills/control-browser/SKILL.md",
  "browser-use-plugin/skills/web-gui-tester/SKILL.md",
  // `/lemon` 依赖的四块内容必须作为一个发布单元；只校验 manifest 会让远端缓存接受空壳插件。
  "lemon-workflow-plugin/commands/lemon.md",
  "lemon-workflow-plugin/commands/insights.md",
  "lemon-workflow-plugin/skills/verifiable-delivery/SKILL.md",
  "lemon-workflow-plugin/scripts/lcode-insights.mjs",
  "lemon-workflow-plugin/scripts/insight-evaluation.mjs",
  "lemon-workflow-plugin/scripts/insight-evidence.mjs",
  "lemon-workflow-plugin/commands/verify.md",
  "lemon-workflow-plugin/commands/recall.md",
  "lemon-workflow-plugin/commands/catchup.md",
  "lemon-workflow-plugin/commands/benchmark.md",
  "lemon-workflow-plugin/commands/prototype.md",
  "lemon-workflow-plugin/commands/reframe.md",
  "lemon-workflow-plugin/scripts/project-verification.mjs",
  "lemon-workflow-plugin/scripts/experiment.mjs",
  "lemon-workflow-plugin/templates/review-diff.dwf.ts",
  "lemon-workflow-plugin/templates/plan-implement-verify.dwf.ts",
  "lemon-workflow-plugin/templates/deep-investigate.dwf.ts",
  "lemon-workflow-plugin/templates/arena.dwf.ts",
  "lemon-workflow-plugin/skills/ponytail/SKILL.md",
  "lemon-workflow-plugin/skills/caveman/SKILL.md",
  "lemon-workflow-plugin/skills/dynamic-workflows/SKILL.md",
  "lemon-workflow-plugin/skills/dynamic-workflows/examples.md",
  "lemon-workflow-plugin/skills/dynamic-workflows/patterns.md",
] as const;

export const REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS = [
  // 兼容合并清单：开发态与历史单包 GLM manifest 继续校验 packages/ 下的完整成员。
  ...REMOTE_LANGUAGE_SERVER_PORTABLE_REQUIRED_RELATIVE_PATHS.map(
    (relativePath) => `${REMOTE_LANGUAGE_SERVER_SUBDIR_NAME}/${relativePath}`,
  ),
  ...REMOTE_AGENT_BUILTIN_PLUGIN_REQUIRED_RELATIVE_PATHS,
] as const;

export function buildRemoteAgentOfficialPluginDir(remoteProviderDir: string): string {
  return posix.join(remoteProviderDir, REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME);
}

export function buildRemoteLanguageServerDir(remoteProviderDir: string): string {
  return posix.join(
    buildRemoteAgentOfficialPluginDir(remoteProviderDir),
    REMOTE_LANGUAGE_SERVER_SUBDIR_NAME,
  );
}

export function buildRemoteLanguageServerSourceRelativePath(platformArch: string): string {
  return posix.join(REMOTE_LANGUAGE_SERVER_COMPONENT_ID, platformArch);
}

export function buildRemoteAgentOfficialPluginSourceRelativePath(params: {
  runtimeResourceDir: string;
  platformArch: string;
}): string {
  return posix.join(
    params.runtimeResourceDir,
    params.platformArch,
    REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME,
  );
}

export function buildRemoteAgentBuiltinPluginRequiredPaths(remoteProviderDir: string): string[] {
  const remoteOfficialPluginDir = buildRemoteAgentOfficialPluginDir(remoteProviderDir);
  return REMOTE_AGENT_BUILTIN_PLUGIN_REQUIRED_RELATIVE_PATHS.map((relativePath) =>
    posix.join(remoteOfficialPluginDir, relativePath),
  );
}

export function buildRemoteLanguageServerRequiredPaths(remoteProviderDir: string): string[] {
  const remoteLanguageServerDir = buildRemoteLanguageServerDir(remoteProviderDir);
  return REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS.map((relativePath) =>
    posix.join(remoteLanguageServerDir, relativePath),
  );
}

export function buildRemoteAgentOfficialPluginRequiredPaths(remoteProviderDir: string): string[] {
  const remoteOfficialPluginDir = buildRemoteAgentOfficialPluginDir(remoteProviderDir);
  return REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS.map((relativePath) =>
    posix.join(remoteOfficialPluginDir, relativePath),
  );
}
