import type { Plugin } from "esbuild";

/** 三份 tsup 配置共用的构建期检查；不增加运行时依赖。 */
export function createNodeBuiltinBundleGuard(): Plugin;
