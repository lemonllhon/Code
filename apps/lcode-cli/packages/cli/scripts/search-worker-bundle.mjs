import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { build, transform } from "esbuild";

export function createCjsModuleLocationPlugin() {
  return {
    name: "lcode-cjs-module-location",
    setup(api) {
      if (api.initialOptions.format !== "cjs") return;
      // esbuild 也会检查未执行的 ESM 分支。只转换已知模块，避免改写其他资源的基址。
      function adapt(filter, options) {
        api.onLoad({ filter }, async ({ path }) => {
          const result = await transform(await readFile(path, "utf8"), {
            loader: extname(path) === ".ts" ? "ts" : "js",
            ...options,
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
        });
      }
      adapt(/[/\\]adapters[/\\](?:src|dist)[/\\]fs[/\\]ripgrep-worker\.(?:ts|js)$/, {
        define: { "import.meta.url": "__filename" },
      });
      adapt(/[/\\]adapters[/\\](?:src|dist)[/\\]lsp[/\\]discovery\.(?:ts|js)$/, {
        define: { "import.meta.dirname": "undefined" },
        minifySyntax: true,
      });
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
