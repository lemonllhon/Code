import { HELPER_APP_NAME } from "@lcode/lcode-cua/broker/helperConstants";
import {
  canonicalizeCuaHelperInstallerOptions,
  createCuaHelperInstaller,
  type CuaHelperInstaller,
  type CuaHelperInstallerOptions,
} from "@lcode/services/desktop-main";
import { LCODE_PRODUCT_FLAVOR } from "@lcode/shared";
import { app } from "electron";
import { join } from "node:path";

type InstallerFactory = (options: CuaHelperInstallerOptions) => CuaHelperInstaller;

export { normalizeCuaHelperArch, normalizeCuaHelperArchs } from "@lcode/services/desktop-main";

interface DesktopCuaHelperInstallerOptions extends Pick<
  CuaHelperInstallerOptions,
  "env" | "logger"
> {
  bundledHelperAppPath?: string;
  platform?: NodeJS.Platform | string;
  isPackaged?: boolean;
  resourcesPath?: string;
}

function resolvePackagedCuaHelperAppPath(
  options: Pick<DesktopCuaHelperInstallerOptions, "platform" | "isPackaged" | "resourcesPath"> = {},
): string | undefined {
  const platform = options.platform ?? process.platform;
  const isPackaged = options.isPackaged ?? app.isPackaged;
  const resourcesPath =
    options.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const normalizedResourcesPath = resourcesPath?.trim();
  return platform === "darwin" && isPackaged && normalizedResourcesPath
    ? join(normalizedResourcesPath, "cua-helper", HELPER_APP_NAME)
    : undefined;
}

export function createDesktopCuaHelperInstaller(
  options: DesktopCuaHelperInstallerOptions,
  createInstaller: InstallerFactory = createCuaHelperInstaller,
): CuaHelperInstaller {
  const isPackaged = options.isPackaged ?? app.isPackaged;
  const bundledAppPath = options.bundledHelperAppPath ?? resolvePackagedCuaHelperAppPath(options);
  const env = { ...options.env };
  // 修复：仅在打包发行态剥离本地未签名 dev 逃生开关，允许非打包 dev 显式注入 bundledHelperAppPath；
  // 同时为 Preview 发行包补齐 preview 变体，使 Main 引导/拖拽与 Host 运行指向同一 Helper 安装路径。
  if (isPackaged) {
    delete env.LCODE_CUA_HELPER_ALLOW_UNSIGNED_LOCAL;
    if (LCODE_PRODUCT_FLAVOR === "preview" && !env.LCODE_CUA_HELPER_INSTALL_VARIANT?.trim()) {
      env.LCODE_CUA_HELPER_INSTALL_VARIANT = "preview";
    }
  }
  return createInstaller(
    canonicalizeCuaHelperInstallerOptions({
      env,
      logger: options.logger,
      bundledAppPath,
    }),
  );
}
