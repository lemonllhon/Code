// Agent bundle 的暂存动作：把 apps/lcode-cli/packages/cli/dist/lcode.cjs 放进
// bundled-agents/<平台>/glm，并写 meta。
//
// dev 与打包**必须**用同一份暂存实现。
// 只有打包链（prepare-agent-node-bundle.mjs）会暂存是不够的，dev 链
// （scripts/build-desktop-agent-cli.mjs）不会；而 dev 未打包时的 agent 二进制由
// desktopRuntimeEnv.ts 的 resolveBundledLCodeAgentBinaryPath() 解析，候选**只有**
// bundled-agents/，没有 cli/dist/。于是 dev 一直跑着上一次打包时留下的那份 ——
// 实测陈旧 3 天，任何 agent CLI 侧改动在 dev 里静默不生效，排查时会把「改动没生效」
// 误判成「代码没起作用」。两边共用这一份，dev 与打包不可能再各自漂移。
import { copyFile, cp, mkdir, rm, stat, writeFile, readFile } from "node:fs/promises";
import { verifyAgentBuildProvenance } from "../../../scripts/agent-build-provenance.mjs";
import { copyLanguageServers } from "../../../scripts/language-server-assets.mjs";
import { dirname, resolve, relative, isAbsolute } from "node:path";
import { stageKoffiIntoBundledAgents } from "./koffi-package-assets.mjs";

const AGENT_BUNDLE_SOURCE_RELATIVE = "apps/lcode-cli/packages/cli/dist/lcode.cjs";
const PLUGIN_CREATOR_REQUIRED_PATHS = [
  ".lcode-plugin/plugin.json",
  "README.md",
  "NOTICE.md",
  "LICENSE",
  "commands/create-plugin.md",
  "skills/plugin-creator/SKILL.md",
  "skills/plugin-creator/scripts/create-basic-plugin.mjs",
  "skills/plugin-creator/scripts/marketplace-files.mjs",
  "skills/plugin-creator/scripts/scaffold-files.mjs",
  "skills/plugin-creator/scripts/upsert-dev-marketplace.mjs",
  "skills/plugin-creator/scripts/validate-plugin.mjs",
  "skills/plugin-creator/references/plugin-json-spec.md",
  "skills/plugin-creator/references/installing-and-updating.md",
  "skills/plugin-creator/references/testing.md",
];
const SKILL_CREATOR_REQUIRED_PATHS = [
  ".lcode-plugin/plugin.json",
  "README.md",
  "NOTICE.md",
  "LICENSE",
  "commands/create-skill.md",
  "skills/skill-creator/SKILL.md",
  "skills/skill-creator/scripts/skill-files.mjs",
  "skills/skill-creator/scripts/init-skill.mjs",
  "skills/skill-creator/scripts/skill-frontmatter.mjs",
  "skills/skill-creator/scripts/validate-skill.mjs",
  "skills/skill-creator/scripts/validate-evals.mjs",
  "skills/skill-creator/scripts/compare-evals.mjs",
  "skills/skill-creator/references/authoring.md",
  "skills/skill-creator/references/testing.md",
];
const LEMON_PLUGIN_SOURCE_RELATIVE = "apps/lcode-cli/plugins/lemon-workflow-plugin";
const LEMON_PLUGIN_REQUIRED_PATHS = [
  ".lcode-plugin/plugin.json",
  "commands/lemon.md",
  "commands/verify.md",
  "commands/recall.md",
  "commands/catchup.md",
  "commands/benchmark.md",
  "commands/prototype.md",
  "commands/reframe.md",
  "scripts/project-verification.mjs",
  "scripts/experiment.mjs",
  "templates/review-diff.dwf.ts",
  "templates/plan-implement-verify.dwf.ts",
  "templates/deep-investigate.dwf.ts",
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
];
const CUA_PLUGIN_SOURCE_RELATIVE = "apps/lcode-cli/plugins/lcode-cua-plugin";
const GUIDE_PLUGIN_REQUIRED_PATHS = [
  ".lcode-plugin/plugin.json",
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
];
const CUA_PLUGIN_REQUIRED_PATHS = [
  ".lcode-plugin/plugin.json",
  "docs/computer-use.md",
  "scripts/computer-use-client.mjs",
  "scripts/action-verification.mjs",
  "scripts/context-guard.mjs",
  "scripts/browser-tabs.mjs",
  "scripts/background-elements.mjs",
  "scripts/scroll-evidence.mjs",
  "scripts/result-envelope.mjs",
  "skills/computer-use/SKILL.md",
];

async function assertFile(path, message) {
  try {
    if ((await stat(path)).isFile()) return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error(message, { cause: error });
  }
  throw new Error(message);
}

async function stageContentPlugin({
  glmDir,
  repoRoot,
  sourceRelative,
  stagedRelative,
  requiredPaths,
}) {
  const sourcePluginRoot = resolve(repoRoot, sourceRelative);
  const stagedPluginRoot = resolve(glmDir, stagedRelative);
  for (const relativePath of requiredPaths) {
    const sourcePath = resolve(sourcePluginRoot, ...relativePath.split("/"));
    await assertFile(
      sourcePath,
      `[stage:agent-bundle] missing official plugin asset: ${sourcePath}`,
    );
  }
  await cp(sourcePluginRoot, stagedPluginRoot, { recursive: true });
}

function resolveAgentBundlePaths({ repoRoot, platformKey }) {
  const glmDir = resolve(repoRoot, "packages", "desktop", "bundled-agents", platformKey, "glm");
  return {
    cliBundlePath: resolve(repoRoot, AGENT_BUNDLE_SOURCE_RELATIVE),
    glmDir,
    stagedBundlePath: resolve(glmDir, "lcode.cjs"),
    stagedMetaPath: resolve(glmDir, ".node-bundle-meta.json"),
  };
}

/**
 * 干净重建 glm 目录再拷贝。清空是刻意的：electron-builder 整目录拷贝
 * bundled-agents/<平台>/glm → resources/glm，本地工作树里上一次构建残留的原生二进制
 * （lcode-agent / lcode-acp 等）和旧 meta 会被一并打进安装包（CI 干净检出不会有，本地会）。
 */
export async function stageAgentBundle({
  repoRoot,
  platformKey,
  koffiPackageRoot = resolve(repoRoot, "apps/lcode-cli/packages/adapters"),
  log = console.log,
}) {
  const { cliBundlePath, glmDir, stagedBundlePath, stagedMetaPath } = resolveAgentBundlePaths({
    repoRoot,
    platformKey,
  });
  await assertFile(
    cliBundlePath,
    `[stage:agent-bundle] agent bundle 源产物不存在：${cliBundlePath}`,
  );
  const provenance = await verifyAgentBuildProvenance(repoRoot, await readFile(cliBundlePath));
  const stagingRoot = resolve(repoRoot, "packages/desktop/bundled-agents");
  const stagingRelative = relative(stagingRoot, glmDir);
  if (
    !/^(win32|darwin|linux)-(x64|arm64)$/u.test(platformKey) ||
    stagingRelative.startsWith("..") ||
    isAbsolute(stagingRelative)
  )
    throw new Error("Invalid Agent staging target");
  await rm(glmDir, { recursive: true, force: true });
  await mkdir(glmDir, { recursive: true });
  await copyFile(cliBundlePath, stagedBundlePath);
  await copyLanguageServers(dirname(cliBundlePath), glmDir, platformKey);
  const copied = await verifyAgentBuildProvenance(repoRoot, await readFile(stagedBundlePath));
  if (copied.bundleSha256 !== provenance.bundleSha256)
    throw new Error("Agent bundle changed during staging; rebuild before packaging");
  // Bug 修复：dev 与 production 都会先清空 glm。只在生产打包脚本补拷 `/lemon` 会让
  // `pnpm dev:desktop` 指向一份没有命令和技能的 Agent；统一在共享 staging 点补齐。
  await stageContentPlugin({
    glmDir,
    repoRoot,
    sourceRelative: LEMON_PLUGIN_SOURCE_RELATIVE,
    stagedRelative: "packages/lemon-workflow-plugin",
    requiredPaths: LEMON_PLUGIN_REQUIRED_PATHS,
  });
  // dev staging 会清空 Agent 目录，视频工坊需要从当前源码重新装入。
  await stageContentPlugin({
    glmDir,
    repoRoot,
    sourceRelative: "apps/lcode-cli/plugins/lemon-video-studio-plugin",
    stagedRelative: "packages/lemon-video-studio-plugin",
    requiredPaths: [
      ".lcode-plugin/plugin.json",
      "commands/video-studio.md",
      "skills/video-studio/SKILL.md",
      "scripts/video-studio.mjs",
    ],
  });
  // Bug 修复：Computer Use 过去只存在于开发机用户 cache，clean checkout 的 dev bundle
  // 先清空 glm 后没有任何 seed source。与 Lemon 共用 staging owner，确保 dev/release 同源。
  await stageContentPlugin({
    glmDir,
    repoRoot,
    sourceRelative: CUA_PLUGIN_SOURCE_RELATIVE,
    stagedRelative: "packages/lcode-cua-plugin",
    requiredPaths: CUA_PLUGIN_REQUIRED_PATHS,
  });
  // Guide 也必须在共享 staging 点复制，否则 dev 清空 glm 后只剩发布定义，没有正文。
  await stageContentPlugin({
    glmDir,
    repoRoot,
    sourceRelative: "apps/lcode-cli/plugins/lcode-guide-plugin",
    stagedRelative: "packages/lcode-guide-plugin",
    requiredPaths: GUIDE_PLUGIN_REQUIRED_PATHS,
  });
  // 创建器脚本也是发布内容；共享 staging 必须携带完整文件，不能借用户 cache 补齐。
  await stageContentPlugin({
    glmDir,
    repoRoot,
    sourceRelative: "apps/lcode-cli/plugins/plugin-creator-plugin",
    stagedRelative: "packages/plugin-creator-plugin",
    requiredPaths: PLUGIN_CREATOR_REQUIRED_PATHS,
  });
  await stageContentPlugin({
    glmDir,
    repoRoot,
    sourceRelative: "apps/lcode-cli/plugins/skill-creator-plugin",
    stagedRelative: "packages/skill-creator-plugin",
    requiredPaths: SKILL_CREATOR_REQUIRED_PATHS,
  });
  // 修复依据：CLI external koffi，源码树的 hoisted 依赖掩盖了安装包 MODULE_NOT_FOUND。
  // 每次清空 glm 后都由同一 staging owner 补齐，Job / getsid 不借用插件或用户缓存。
  const [os, arch] = platformKey.split("-");
  await stageKoffiIntoBundledAgents({ koffiPackageRoot, glmDir, targetPlatform: { os, arch } });
  const meta = {
    runtime: "electron-node",
    entry: "lcode.cjs",
    platform: platformKey,
    source: AGENT_BUNDLE_SOURCE_RELATIVE,
    ...provenance,
  };
  await writeFile(stagedMetaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  log(`[stage:agent-bundle] staged ${stagedBundlePath}`);
  return { stagedBundlePath, stagedMetaPath };
}
