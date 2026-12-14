import { readFileSync } from "node:fs";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import {
  agentBuildProvenance,
  agentBuildMarker,
} from "../../../../../scripts/agent-build-provenance.mjs";
import {
  readThirdPartyNotices,
  stageThirdPartyNotices,
} from "../../../../../scripts/third-party-notices.mjs";
import { basename, dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { buildSearchWorkerSource, createCjsModuleLocationPlugin } from "./search-worker-bundle.mjs";
import {
  BOUNDED_WORKER_BOOTSTRAP,
  BOUNDED_WORKER_COMMAND,
} from "@lcode/shared/bounded-worker-bootstrap";
import { buildLanguageServers } from "../../../../../scripts/language-server-assets.mjs";
import { stageBuiltinProviderConfig } from "../../../../../scripts/builtin-provider-config.mjs";

const cliRoot = resolve(import.meta.dirname, "..");
const projectRoot = resolve(cliRoot, "../..");
const executableFileMode = 0o755;
const packageJsonFile = "package.json";
const rootPackageVersionError = "Root package.json must define a non-empty string version.";
const desktopAgentBuildFlag = "--desktop-agent";
export const resolveBuildExternal = () => ["@lcode/tui", "playwright-core", "koffi"];

export const readZodBuildVersion = async () => {
  const sharedPackage = JSON.parse(
    await readFile(resolve(projectRoot, "../../packages/shared/package.json"), "utf8"),
  );
  const version = sharedPackage.dependencies?.zod;
  if (typeof version !== "string" || !/^4\.\d+\.\d+$/.test(version)) {
    throw new Error("packages/shared must pin one exact Zod v4 version.");
  }
  return version;
};

async function readZodPackage(file, cache) {
  for (
    let directory = dirname(file);
    directory !== dirname(directory);
    directory = dirname(directory)
  ) {
    if (basename(directory) !== "zod") continue;
    if (!cache.has(directory)) {
      cache.set(
        directory,
        readFile(resolve(directory, "package.json"), "utf8").then((text) => {
          const manifest = JSON.parse(text);
          if (manifest.name !== "zod" || typeof manifest.version !== "string") {
            throw new Error(`Invalid Zod package metadata: ${directory}`);
          }
          return { root: directory, version: manifest.version };
        }),
      );
    }
    return cache.get(directory);
  }
  return undefined;
}

function assertZodVersion(pkg, expectedV4Version) {
  if (pkg.version.startsWith("4.") && pkg.version !== expectedV4Version) {
    throw new Error(`Expected Zod v4 ${expectedV4Version}, found ${pkg.version}: ${pkg.root}`);
  }
}

export async function assertZodBundleIdentity(metafile, { workingDirectory, expectedV4Version }) {
  if (!metafile) throw new Error("Zod bundle validation requires an esbuild metafile.");
  const packages = new Map();
  const cache = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    if (!/(?:^|[/\\])zod[/\\]/.test(input)) continue;
    const pkg = await readZodPackage(resolve(workingDirectory, input), cache);
    if (!pkg) continue;
    assertZodVersion(pkg, expectedV4Version);
    const previous = packages.get(pkg.version);
    if (previous && previous !== pkg.root) {
      throw new Error(`Duplicate Zod ${pkg.version} in bundle: ${previous}, ${pkg.root}`);
    }
    packages.set(pkg.version, pkg.root);
  }
}

export function createZodDedupePlugin({ expectedV4Version }) {
  return {
    name: "lcode-zod-dedupe",
    setup(builder) {
      const packages = new Map();
      const cache = new Map();
      // hoisted 安装可能给多个消费者留下字节相同、路径不同的 Zod。
      // 必须先按原消费者解析版本和 exports，再归并安装根，不能把 v3 alias 成 v4。
      builder.onResolve({ filter: /^zod(?:\/|$)/ }, async (args) => {
        if (args.pluginData?.lcodeZodResolving) return;
        const resolved = await builder.resolve(args.path, {
          importer: args.importer,
          resolveDir: args.resolveDir,
          kind: args.kind,
          pluginData: { lcodeZodResolving: true },
        });
        if (resolved.errors.length || resolved.external) return resolved;
        const pkg = await readZodPackage(resolved.path, cache);
        if (!pkg) throw new Error(`Cannot identify resolved Zod package: ${resolved.path}`);
        assertZodVersion(pkg, expectedV4Version);
        if (!packages.has(pkg.version)) packages.set(pkg.version, pkg.root);
        return {
          ...resolved,
          // 保留 exports 已选出的子入口和 .js/.cjs，不能再用 require.resolve 改写条件。
          path: resolve(packages.get(pkg.version), relative(pkg.root, resolved.path)),
          pluginData: args.pluginData,
        };
      });
      builder.onEnd(async (result) => {
        if (result.errors.length) return;
        await assertZodBundleIdentity(result.metafile, {
          workingDirectory: builder.initialOptions.absWorkingDir ?? process.cwd(),
          expectedV4Version,
        });
      });
    },
  };
}

export const readRootPackageVersion = async ({ root = projectRoot } = {}) => {
  const packageJson = JSON.parse(await readFile(resolve(root, packageJsonFile), "utf8"));

  if (typeof packageJson.version !== "string" || packageJson.version.trim() === "") {
    throw new Error(rootPackageVersionError);
  }

  return packageJson.version;
};

export const resolveBuildOptions = (args = [], env = process.env) => {
  const desktopAgent = args.includes(desktopAgentBuildFlag);
  const e2eCoverage = env.LCODE_E2E_COVERAGE === "1";

  return {
    // desktop-agent 正常发布仍需压缩且不携带 map；E2E coverage
    // 专用构建必须保留原始符号和 source map，c8 才能回映到各 package 的 TS 源码。
    minify: desktopAgent && !e2eCoverage,
    sourcemap: e2eCoverage || !desktopAgent,
  };
};

function readPackageExportTarget(target, manifestPath, subpath) {
  if (typeof target === "string") return target;
  if (target && typeof target === "object") {
    const candidate = target.import ?? target.default;
    if (typeof candidate === "string") return candidate;
  }
  throw new Error(`Unsupported export target for "${subpath}" in ${manifestPath}`);
}

/**
 * 以工作区包的 package.json#exports 为单一事实源派生 esbuild 精确 alias：
 * 所有公开子路径按长度降序排在根入口之前，避免 esbuild 前缀改写将新增子路径错拼为 `index.ts/<subpath>`。
 */
function readPackageExportAliases(packageDirectory, { includeRoot = true } = {}) {
  const manifestPath = resolve(packageDirectory, packageJsonFile);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (
    typeof manifest.name !== "string" ||
    !manifest.exports ||
    typeof manifest.exports !== "object"
  ) {
    throw new Error(`Invalid package exports metadata: ${manifestPath}`);
  }
  const subpaths = [];
  let rootTarget;
  for (const [key, rawTarget] of Object.entries(manifest.exports)) {
    if (key === ".") {
      rootTarget = readPackageExportTarget(rawTarget, manifestPath, key);
      continue;
    }
    if (!key.startsWith("./") || key.includes("*")) continue;
    subpaths.push([
      `${manifest.name}/${key.slice(2)}`,
      resolve(packageDirectory, readPackageExportTarget(rawTarget, manifestPath, key)),
    ]);
  }
  subpaths.sort(([a], [b]) => b.length - a.length || a.localeCompare(b));
  const aliases = Object.fromEntries(subpaths);
  if (includeRoot && rootTarget) {
    aliases[manifest.name] = resolve(packageDirectory, rootTarget);
  }
  return aliases;
}

export const resolveBuildAliases = ({
  cliDirectory = cliRoot,
  rootDirectory = projectRoot,
} = {}) => ({
  // 根因：手工维护 @lcode/shared/* alias 列表在每次新增 exports 子路径时必然漂移，导致 tsc 通过但 Desktop Agent/SEA 打包报错。
  // 修复依据：直接从 provider-node、shared 与 core 的 package.json#exports 动态生成精确子路径映射（子路径均先于根入口）。
  ...readPackageExportAliases(resolve(rootDirectory, "../../packages/provider-node"), {
    includeRoot: false,
  }),
  ...readPackageExportAliases(resolve(rootDirectory, "../../packages/shared"), {
    includeRoot: true,
  }),
  ...readPackageExportAliases(resolve(cliDirectory, "../core"), {
    includeRoot: true,
  }),
});

export const buildCli = async ({
  cliDirectory = cliRoot,
  rootDirectory = projectRoot,
  minify = false,
  sourcemap = true,
  env = process.env,
  version = readRootPackageVersion({
    root: rootDirectory,
  }),
} = {}) => {
  const cliVersion = await version;
  const provenance = await agentBuildProvenance(resolve(rootDirectory, "../.."));
  const searchWorkerSource = await buildSearchWorkerSource(cliDirectory);
  const outfile = resolve(cliDirectory, "dist/lcode.cjs");
  const sourcemapFile = `${outfile}.map`;
  const notices = await readThirdPartyNotices(resolve(rootDirectory, "../.."));

  await stageBuiltinProviderConfig({
    root: resolve(rootDirectory, "../.."),
    directory: resolve(cliDirectory, "dist/provider"),
    env,
  });

  await build({
    banner: {
      // SEA 与普通 CLI 共用入口；声明必须在 Agent 初始化和原生资源解压前可独立读取。
      js: `#!/usr/bin/env node\n"use strict";\nif ([process.argv[1], process.argv[2]].includes(${JSON.stringify(BOUNDED_WORKER_COMMAND)})) { ${BOUNDED_WORKER_BOOTSTRAP} } else if (process.argv.length === 3 && process.argv[2] === "--licenses") { const sea = require("node:sea"); const nodeNotice = sea.isSea() ? "\\n\\n## Bundled Node.js runtime\\n\\n" + sea.getAsset("lcode-node-license", "utf8") : ""; process.stdout.write(${JSON.stringify(notices.toString("utf8"))} + nodeNotice, () => process.exit(0)); } else {`,
    },
    footer: { js: "}" },
    bundle: true,
    define: {
      __CLI_VERSION__: JSON.stringify(cliVersion),
      __LCODE_AGENT_BUILD__: JSON.stringify(provenance),
      __LCODE_SEARCH_WORKER_SOURCE__: JSON.stringify(searchWorkerSource),
    },
    entryPoints: [resolve(cliDirectory, "src/main.ts")],
    // Ink 7 and yoga-layout use top-level await, so the CJS CLI bundle loads the TUI
    // through Node's native dynamic import path instead of forcing esbuild to lower it.
    // playwright-core 依赖运行时 package assets 与 require.resolve，相比内联 bundle 必须保持外置。
    // managed headless adapter 只在显式 --browser-use=headless 时延迟加载，不影响 app-server/普通 CLI。
    // koffi 会按当前平台动态 require 原生 `.node` 文件；内联会让 esbuild 遍历所有
    // 平台产物并直接报 "No loader is configured for .node"。运行时仍从依赖包加载，
    // SEA 资源由 build-sea 的 native asset 收集阶段单独处理。
    external: resolveBuildExternal(),
    format: "cjs",
    // 桌面 app 集成只内置 lcode.cjs，旧 desktop-agent 构建复用 CLI 调试产物，
    // 未压缩且会留下指向未随包复制的 sourcemap。桌面 agent 模式压缩 JS，同时保留
    // 函数/类名，避免依赖 name 的诊断与注册逻辑被 esbuild 标识符压缩影响。
    keepNames: minify,
    legalComments: "none",
    logLevel: "info",
    minify,
    metafile: true,
    plugins: [
      createCjsModuleLocationPlugin(),
      createZodDedupePlugin({ expectedV4Version: await readZodBuildVersion() }),
    ],
    outfile,
    platform: "node",
    sourcemap,
    // H2 backend 要求 Node >=22.19；远程预构建与开发基线统一 Node 24，桌面也由 Electron Node 24 承载。
    target: "node24",
    alias: resolveBuildAliases({ cliDirectory, rootDirectory }),
  });

  // 原因：产品版本号不能证明 Agent 源码已更新；将可复核指纹放在固定头部。
  const bundleText = await readFile(outfile, "utf8");
  await writeFile(
    outfile,
    bundleText.replace('"use strict";', `"use strict";${agentBuildMarker(provenance)}`),
  );
  if (!sourcemap) {
    await rm(sourcemapFile, { force: true });
  }

  await buildLanguageServers(cliDirectory, dirname(outfile));
  await chmod(outfile, executableFileMode);
  await stageThirdPartyNotices(resolve(cliDirectory, "dist"), resolve(rootDirectory, "../.."));
};

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  await buildCli(resolveBuildOptions(process.argv.slice(2)));
}
