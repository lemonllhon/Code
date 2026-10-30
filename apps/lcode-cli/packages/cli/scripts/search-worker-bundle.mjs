import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { build, transform } from "esbuild";

/** 只适配搜索模块的 CJS 定位；ESM 开发入口和其他模块不受影响。 */
export function createSearchWorkerCjsPlugin() {
  return {
    name: "lcode-search-cjs-module-location",
    setup(api) {
      if (api.initialOptions.format !== "cjs") return;
      api.onLoad(
        { filter: /[/\\]adapters[/\\](?:src|dist)[/\\]fs[/\\]ripgrep-worker\.(?:ts|js)$/ },
        async ({ path }) => {
          // 根因：esbuild 会检查未消除的开发分支，CJS 中 import.meta.url 产生空对象警告。
          // 该模块原本在 CJS 就选 __filename；限定模块转换，不能全局改写其他 ESM 资源基址。
          const result = await transform(await readFile(path, "utf8"), {
            loader: extname(path) === ".ts" ? "ts" : "js",
            define: { "import.meta.url": "__filename" },
            sourcefile: path,
            sourcemap: "inline",
            target: "node24",
          });
          return {
            contents: result.code,
            loader: "js",
            resolveDir: dirname(path),
            warnings: result.warnings,
          };
        },
      );
    },
  };
}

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
