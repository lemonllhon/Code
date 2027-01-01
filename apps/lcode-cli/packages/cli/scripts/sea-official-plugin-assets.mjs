import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

export const seaOfficialPluginAssetPrefix = "lcode-official-plugins/";
const seaOfficialPluginManifestAssetKey = `${seaOfficialPluginAssetPrefix}manifest.json`;
const browserUseRequiredRuntimePaths = [
  "NOTICE.md",
  "LICENSE",
  "scripts/browser-client.mjs",
  "docs/api.json",
  "docs/documents.json",
  "docs/overview.md",
  // recording lookup 是录屏 API 的模型入口，SEA 不得接受缺失正文的插件资产。
  "docs/recording.md",
  "docs/workflow.md",
  "skills/control-browser/SKILL.md",
  "skills/web-gui-tester/SKILL.md",
];

const officialSeaPlugins = [
  {
    marketplace: "lcode-plugins-official",
    name: "plugin-creator",
    packageName: "@lcode/plugin-creator-plugin",
    requiresRuntime: false,
    requiredSeedPaths: [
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
    ],
    rootPath: join("plugins", "plugin-creator-plugin"),
    version: "0.1.0",
  },
  {
    marketplace: "lcode-plugins-official",
    name: "skill-creator",
    packageName: "@lcode/skill-creator-plugin",
    requiresRuntime: false,
    requiredSeedPaths: [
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
    ],
    rootPath: join("plugins", "skill-creator-plugin"),
    version: "0.2.1",
  },
  {
    marketplace: "lcode-plugins-official",
    name: "lcode-guide",
    packageName: "@lcode/lcode-guide-plugin",
    requiresRuntime: false,
    requiredSeedPaths: [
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
    ],
    rootPath: join("plugins", "lcode-guide-plugin"),
    version: "0.1.0",
  },
  {
    // node_repl 宿主：Browser Use 与 Computer Use 共用的运行时产物，自己不是面向用户的插件
    // （无 skill、无市场 listing）。它必须始终随发布物嵌入，否则任一能力启用时都没有宿主可跑。
    marketplace: "lcode-plugins-official",
    name: "node-repl-host",
    requiredSeedPaths: ["NOTICE.md", "LICENSE"],
    packageName: "@lcode/node-repl-host",
    requiresRuntime: true,
    requiredRuntimePaths: [
      "dist/mcp/server.js",
      "dist/mcp/executor.js",
      "dist/mcp/executor-worker.js",
    ],
    rootPath: join("packages", "node-repl-host"),
    version: "0.1.0",
  },
  {
    marketplace: "lcode-plugins-official",
    name: "browser-use",
    requiredSeedPaths: ["NOTICE.md", "LICENSE"],
    packageName: "@lcode/browser-use-plugin",
    requiresRuntime: true,
    // Browser Use 的 runtime、client、API 文档和 skills 是同一发布单元；
    // SEA 构建必须在嵌入前拒绝任一缺失项，不能把损坏产物留到用户启动时才发现。
    requiredRuntimePaths: browserUseRequiredRuntimePaths,
    rootPath: join("plugins", "browser-use-plugin"),
    // SEA 清单仍指向旧版时，runtime 会与官方 definition 精确匹配失败，
    // 导致发布产物不 seed browser-use，进而无法装配宿主 node_repl MCP。
    version: "0.1.0",
  },
  {
    marketplace: "lcode-plugins-official",
    name: "lemon-video-studio",
    packageName: "@lcode/lemon-video-studio-plugin",
    requiresRuntime: false,
    requiredSeedPaths: [
      "commands/video-studio.md",
      "skills/video-studio/SKILL.md",
      "scripts/video-studio.mjs",
    ],
    rootPath: join("plugins", "lemon-video-studio-plugin"),
    version: "0.1.1",
  },
  {
    marketplace: "lcode-plugins-official",
    name: "lemon-workflow",
    packageName: "@lcode/lemon-workflow-plugin",
    requiresRuntime: false,
    requiredSeedPaths: [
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
    ],
    rootPath: join("plugins", "lemon-workflow-plugin"),
    version: "0.2.0",
  },
  {
    marketplace: "lcode-plugins-official",
    name: "computer-use",
    packageName: "@lcode/lcode-cua-plugin",
    requiresRuntime: false,
    // Computer Use 的 executable host 归 node-repl-host；这里必须只嵌入公开 SDK、文档和
    // skill。过去 SEA 漏掉整包，开发机 cache 会掩盖问题，干净安装则无法 seed。
    requiredSeedPaths: [
      "docs/computer-use.md",
      "scripts/computer-use-client.mjs",
      "scripts/action-verification.mjs",
      "scripts/context-guard.mjs",
      "scripts/browser-tabs.mjs",
      "scripts/background-elements.mjs",
      "scripts/scroll-evidence.mjs",
      "scripts/result-envelope.mjs",
      "skills/computer-use/SKILL.md",
    ],
    rootPath: join("plugins", "lcode-cua-plugin"),
    version: "0.1.4",
  },
];

export const collectSeaOfficialPluginAssets = async ({
  requireRuntime = false,
  root,
  stagingDirectory,
} = {}) => {
  const files = [];
  const assets = {};
  const plugins = [];

  await rm(stagingDirectory, {
    force: true,
    recursive: true,
  });

  for (const plugin of officialSeaPlugins) {
    const pluginRoot = resolve(root, plugin.rootPath);
    assertPluginRoot(pluginRoot, plugin);
    assertPluginRequiredSeedAssets(pluginRoot, plugin);
    // 只提供 skills 的内容型插件没有 MCP server，用 requiresRuntime:false 跳过校验；
    // 其余运行时插件仍要在此校验，避免发布缺失可执行入口的产物。
    if (requireRuntime && plugin.requiresRuntime !== false) assertPluginRuntime(pluginRoot, plugin);

    const pluginFiles = [];
    for await (const sourcePath of walkFiles(pluginRoot)) {
      const relativePath = relative(pluginRoot, sourcePath);
      if (!shouldIncludePluginFile(relativePath)) continue;

      const bytes = await readFile(sourcePath);
      const sourceStats = await stat(sourcePath);
      const assetPath = toPosixPath(
        join(plugin.marketplace, plugin.name, plugin.version, relativePath),
      );
      assets[`${seaOfficialPluginAssetPrefix}${assetPath}`] = sourcePath;
      const file = {
        mode: modeForSeedFile(relativePath, sourceStats.mode),
        path: toPosixPath(relativePath),
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
      pluginFiles.push(file);
      files.push({
        ...file,
        plugin: plugin.name,
      });
    }

    pluginFiles.sort((left, right) => left.path.localeCompare(right.path));
    plugins.push({
      files: pluginFiles,
      marketplace: plugin.marketplace,
      name: plugin.name,
      version: plugin.version,
    });
  }

  plugins.sort((left, right) => left.name.localeCompare(right.name));
  const manifestHash = createHash("sha256")
    .update(
      JSON.stringify(
        plugins.map((plugin) => [
          plugin.marketplace,
          plugin.name,
          plugin.version,
          plugin.files.map(({ path, sha256, mode }) => [path, sha256, modeForSeedFile(path, mode)]),
        ]),
      ),
    )
    .digest("hex");
  const manifest = {
    hash: manifestHash,
    plugins,
    version: 1,
  };
  const manifestPath = resolve(stagingDirectory, "official-plugins-manifest.json");
  await mkdir(stagingDirectory, {
    recursive: true,
  });
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  assets[seaOfficialPluginManifestAssetKey] = manifestPath;

  return {
    assets,
    manifest,
  };
};

function assertPluginRoot(pluginRoot, plugin) {
  if (!existsSync(join(pluginRoot, ".lcode-plugin", "plugin.json"))) {
    throw new Error(`Missing ${plugin.name} plugin manifest at ${pluginRoot}`);
  }
}

function assertPluginRequiredSeedAssets(pluginRoot, plugin) {
  for (const relativePath of plugin.requiredSeedPaths ?? []) {
    const assetPath = join(pluginRoot, ...relativePath.split("/"));
    if (!existsSync(assetPath)) {
      throw new Error(`Missing ${plugin.name} required seed asset at ${assetPath}`);
    }
  }
}

function assertPluginRuntime(pluginRoot, plugin) {
  for (const relativePath of plugin.requiredRuntimePaths ?? ["dist/mcp/server.js"]) {
    const runtimePath = join(pluginRoot, ...relativePath.split("/"));
    if (!existsSync(runtimePath)) {
      const assetKind = relativePath === "dist/mcp/server.js" ? "MCP runtime" : "runtime asset";
      throw new Error(
        `Missing ${plugin.name} ${assetKind} at ${runtimePath}. ` +
          `Run \`pnpm --filter ${plugin.packageName} build\` before \`pnpm sea\`.`,
      );
    }
  }
}

async function* walkFiles(directory) {
  const entries = await readdir(directory, {
    withFileTypes: true,
  });

  for (const entry of entries) {
    if (shouldSkipDirectory(entry.name)) continue;
    const fullPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(fullPath);
      continue;
    }
    if (entry.isFile()) {
      yield fullPath;
    }
  }
}

const shouldSkipDirectory = (name) =>
  name === "node_modules" ||
  name === ".turbo" ||
  name === "coverage" ||
  name === ".venv" ||
  name === "__pycache__";

const includedTopLevelPaths = new Set([
  ".mcp.json",
  ".lcode-plugin",
  "README.md",
  "NOTICE.md",
  "LICENSE",
  // SEA 资源采集曾只允许 skills/commands，导致 document-skills 的 judge 子代理未进入可执行文件。
  "agents",
  "commands",
  "dist",
  "docs",
  "hooks",
  "output-styles",
  "package.json",
  "scripts",
  "skills",
  "templates",
]);

const shouldIncludePluginFile = (relativePath) => {
  const segments = relativePath.split(sep);
  if (segments.includes(".DS_Store") || segments.some((segment) => segment.endsWith(".pyc"))) {
    return false;
  }
  const [topLevel] = relativePath.split(sep);
  return topLevel !== undefined && includedTopLevelPaths.has(topLevel);
};

const toPosixPath = (value) => value.split(sep).join("/");

const modeForSeedFile = (filePath, sourceMode) => {
  if (sourceMode !== undefined && (sourceMode & 0o111) !== 0) return 0o755;

  const normalizedPath = toPosixPath(filePath);
  if (/(?:^|\/)dist\/mcp\/server\.js$/i.test(normalizedPath)) return 0o755;
  if (/^hooks\//u.test(normalizedPath) && !/\.(json|md|txt)$/iu.test(normalizedPath)) {
    return 0o755;
  }

  return 0o644;
};
