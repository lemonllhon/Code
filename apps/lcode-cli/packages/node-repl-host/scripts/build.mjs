import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const defaultPackageRoot = resolve(import.meta.dirname, "..");

// 见 browser-use-plugin/scripts/build.mjs 的同名修复：esbuild 的 esm 产物里
// __require shim 在 ESM 作用域没有 require 可用，@lcode/core 拖进来的 CJS 依赖（yaml →
// require("process")）会在**模块求值阶段**抛错，plugin host 的 await import() 直接失败，
// 表现为注册 0 个工具、模型侧完全看不到 mcp__node_repl__js。注入真实 createRequire。
const nodeRequireBanner = `import { createRequire as __lcodeCreateRequire } from "node:module";
const require = __lcodeCreateRequire(import.meta.url);`;

export const buildNodeReplHostBundle = async ({
  packageRoot = defaultPackageRoot,
  outfile = resolve(packageRoot, "dist", "mcp", "server.js"),
} = {}) => {
  const outputRoot = resolve(dirname(outfile));
  await mkdir(dirname(outfile), { recursive: true });
  for (const name of ["server", "executor", "executor-worker"])
    await build({
      banner: { js: nodeRequireBanner },
      bundle: true,
      entryPoints: [resolve(packageRoot, "src", `${name}.ts`)],
      // 保留模块边界：将动态执行器内联回 server 会破坏按需求值，并产生 Zod 初始化顺序错误。
      // shared 的 Windows Job Object 使用延迟 Koffi；构建器仍会追踪动态导入并误打包所有平台 addon。
      // 原生库由 Agent staging 单点提供，宿主保留模块边界，不把 .node 内联到 SDK/执行器。
      external: ["koffi", "./executor.js"],
      format: "esm",
      legalComments: "none",
      outfile: name === "server" ? outfile : resolve(outputRoot, `${name}.js`),
      platform: "node",
      target: "node24",
    });
  return { outfile };
};

// 这里原先写成 `file://${process.argv[1]}`。
// Windows 上 argv[1] 是 `C:\...\build.mjs`，而 import.meta.url 是 `file:///C:/.../build.mjs`，
// 两者永远不相等 —— 脚本被当成纯模块导入，什么都不做就退出：构建"成功"却没有产物，
// 直到 dev 守卫报「build succeeded without required MCP runtime」才暴露。
// browser-use 的同名脚本与仓库其他入口都用 pathToFileURL，抽包时我漏了这一处。
const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const { outfile } = await buildNodeReplHostBundle();
  console.log(`[node-repl-host] ${outfile}`);
}
