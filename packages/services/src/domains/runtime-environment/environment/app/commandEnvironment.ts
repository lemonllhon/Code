import { delimiter, dirname, join } from "node:path";
import type { FrozenManifest } from "@lcode/shared";
import { PNPM_IMPORT_METHOD_ENV } from "../domain/dependencies.js";

export async function managedCommandEnvironment(
  toolPaths: Readonly<Record<string, string>>,
  environmentId: string,
  resources?: FrozenManifest["resources"],
  scriptLauncherDirectory?: () => Promise<string>,
): Promise<Record<string, string>> {
  const pnpm = toolPaths.pnpm;
  const script = pnpm && /\.(?:cjs|mjs|js)$/iu.test(pnpm);
  // JS payload 的目录没有可按名称执行的 pnpm；原生 pnpm 也须优先于 Node 目录的 Corepack。
  const dirs = new Set<string>();
  const env: Record<string, string> = {};
  if (script) {
    if (!toolPaths.node || !scriptLauncherDirectory)
      throw new Error("tool-unavailable: script pnpm requires a frozen Node and command launcher");
    dirs.add(await scriptLauncherDirectory());
    env.LCODE_FROZEN_NODE = toolPaths.node;
    env.LCODE_FROZEN_PNPM = pnpm;
  } else if (pnpm) dirs.add(dirname(pnpm));
  for (const path of Object.values(toolPaths)) dirs.add(dirname(path));
  const pathKey = process.platform === "win32" ? "Path" : "PATH";
  if (dirs.size) env[pathKey] = [...dirs, process.env.PATH].filter(Boolean).join(delimiter);
  // 准备和执行必须共享每棵树的 npm prefix，否则日常命令会写入宿主全局目录。
  return resources
    ? {
        ...env,
        ...PNPM_IMPORT_METHOD_ENV,
        TEMP: resources.temp,
        TMP: resources.temp,
        TMPDIR: resources.temp,
        npm_config_cache: resources.cache,
        npm_config_store_dir: resources.packageStore,
        npm_config_prefix: join(resources.cache, "global"),
        LCODE_DATA_BASE_DIR: resources.data,
        LCODE_RUNTIME_ENVIRONMENT_ID: environmentId,
      }
    : env;
}
