import { resolve } from "node:path";
import { build } from "esbuild";

/** 静态打包 WASM 及模块依赖，不把项目 cwd/node_modules 当作运行时资源。 */
export async function buildSearchWorkerSource(cliDirectory) {
  const result = await build({
    entryPoints: [resolve(cliDirectory, "../adapters/src/fs/ripgrep-worker-entry.ts")],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    target: "node24",
    minify: true,
    sourcemap: false,
    logLevel: "silent",
    // ripgrep 的未使用 rgPath 导出仍会计算 import.meta.url；eval/CJS 需要合法基准，
    // 实际 WASM 依赖已静态打包，不读取该虚拟路径。
    define: { "import.meta.url": "__lcodeSearchWorkerUrl" },
    banner: {
      js: 'const __lcodeSearchWorkerUrl = require("node:url").pathToFileURL(__filename).href;',
    },
  });
  if (!result.outputFiles?.[0]?.text)
    throw new Error("Missing self-contained search Worker output");
  return result.outputFiles[0].text;
}
