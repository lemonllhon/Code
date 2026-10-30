import { build } from "tsup";

const [outDir, packageRoot] = process.argv.slice(2);
if (!outDir || !packageRoot)
  throw new Error("usage: build-server-bundle.mjs <outDir> <packageRoot>");

// 回归测试只验证 ESM 产物的加载路径；发布资产 staging 由正式 build 负责，这里不重复。
const { default: config } = await import("../tsup.config.ts");
await build({
  ...config,
  cwd: packageRoot,
  outDir,
  clean: true,
  dts: false,
  watch: false,
  silent: true,
  onSuccess: undefined,
});
