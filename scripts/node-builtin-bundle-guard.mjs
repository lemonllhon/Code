import { isBuiltin } from "node:module";

/** 检查最终外部依赖，防止前缀专用内置模块被重写成同名 npm 包。 */
export function createNodeBuiltinBundleGuard() {
  return {
    name: "lcode-node-builtin-boundary",
    setup(api) {
      // tsup 内部本就收集 metafile；不打开 tsup 的落盘选项，避免把完整输入图打进安装包。
      api.initialOptions.metafile = true;
      api.onEnd((result) => {
        if (result.errors.length || !result.metafile) return;
        for (const [file, output] of Object.entries(result.metafile.outputs)) {
          for (const dependency of output.imports) {
            const name = dependency.path;
            if (dependency.external && !isBuiltin(name) && isBuiltin(`node:${name}`)) {
              throw new Error(
                `Node builtin prefix lost in ${file}: ${name}; preserve node:${name}`,
              );
            }
          }
        }
      });
    },
  };
}
