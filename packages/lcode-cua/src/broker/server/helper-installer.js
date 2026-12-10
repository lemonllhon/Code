import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  DEV_CUA_HELPER_BUNDLE_ID,
  DEV_HELPER_APP_NAME,
  HELPER_APP_NAME,
  HELPER_BUNDLE_ID,
} from "../../contracts/broker-helper-constants.js";
import {
  defaultCuaHelperVerifierDependencies,
  isPathInside,
  resolveHelperPermissionSubjectIdentity,
} from "./helper-bundle-identity.js";
import { pathExists, removeInstallScratch, withHelperInstallLock } from "./helper-install-lock.js";
import {
  helperError,
  isCuaLocalDevelopmentRuntime,
  log,
  nonEmptyString,
  stringifyError,
  truthy,
} from "./server-shared.js";

export { defaultCuaHelperVerifierDependencies, resolveHelperPermissionSubjectIdentity };

function normalizeArchitecture(value) {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase();
  if (normalized === "amd64" || normalized === "x86_64" || normalized === "x64") return "x64";
  if (normalized === "aarch64" || normalized === "arm64") return "arm64";
  return normalized;
}

function resolveHelperInstallPlan(options, env) {
  const localDevelopment = isCuaLocalDevelopmentRuntime(
    env,
    options.compiledLocalDevelopmentRuntime,
  );
  const allowUnsignedLocal = localDevelopment && truthy(env.LCODE_CUA_HELPER_ALLOW_UNSIGNED_LOCAL);
  const variant = allowUnsignedLocal
    ? "dev"
    : env.LCODE_CUA_HELPER_INSTALL_VARIANT?.trim() === "preview"
      ? "preview"
      : "stable";
  const root = resolve(
    options.installRoot ??
      options.plan?.installRoot ??
      // 未设置 LCODE_HOME 时使用 ~/.lcode/computer-use，与 Desktop 的路径一致。
      join(env.LCODE_HOME?.trim() || join(homedir(), ".lcode"), "computer-use"),
  );
  const appName = variant === "dev" ? DEV_HELPER_APP_NAME : HELPER_APP_NAME;
  const variantRoot = variant === "stable" ? root : join(root, variant);
  const installPath = resolve(
    options.installPath ?? options.plan?.installPath ?? join(variantRoot, appName),
  );
  if (!installPath.toLowerCase().endsWith(".app") || !isPathInside(root, installPath)) {
    throw helperError(
      "Computer Use Helper install path is outside its install root.",
      "unsafe_path",
    );
  }
  return {
    root,
    installPath,
    variant,
    allowUnsignedLocal,
    sourcePath: options.bundledAppPath ?? options.plan?.bundledAppPath,
    expectedBundleIds:
      variant === "dev"
        ? new Set([DEV_CUA_HELPER_BUNDLE_ID, HELPER_BUNDLE_ID])
        : new Set([HELPER_BUNDLE_ID]),
  };
}

export function createCuaHelperInstaller(options = {}) {
  if (
    options.signaturePolicy !== undefined &&
    !["optional", "required"].includes(options.signaturePolicy)
  ) {
    throw helperError("Invalid Helper signature policy.", "invalid_request");
  }
  const env = options.env ?? process.env;
  const dependencies = {
    ...defaultCuaHelperVerifierDependencies,
    ...options.dependencies,
  };
  const plan = resolveHelperInstallPlan(options, env);

  const verifyBundle = async (appPath, verifyOptions = {}) => {
    const identity = await dependencies.resolveIdentity(appPath, {
      platform: options.platform ?? process.platform,
      ...options.identityOptions,
    });
    if (!plan.expectedBundleIds.has(identity.bundleId)) {
      throw helperError(
        `Computer Use Helper has unexpected bundle identifier ${identity.bundleId}.`,
        "identity_mismatch",
      );
    }
    const archs = (await dependencies.readExecutableArchs(identity.executablePath)).map(
      normalizeArchitecture,
    );
    const expectedArch = normalizeArchitecture(verifyOptions.arch ?? options.arch ?? process.arch);
    if (expectedArch && !archs.includes(expectedArch)) {
      throw helperError(
        `Computer Use Helper does not contain the ${expectedArch} architecture.`,
        "architecture_mismatch",
        { archs },
      );
    }
    let teamIdentifier;
    // 发行流程产出未签名包，产品允许直接使用；显式 required 才启用平台签名校验。
    // bundle 路径、身份、架构及启动资源完整性仍由原 owner 校验。
    if (options.signaturePolicy === "required") {
      await dependencies.verifyCodeSignature(identity.appPath);
      teamIdentifier = await dependencies.verifyTeamIdentifier(
        identity.appPath,
        verifyOptions.expectedTeamIdentifier ??
          options.expectedTeamIdentifier ??
          env.LCODE_CUA_HELPER_TEAM_IDENTIFIER?.trim() ??
          undefined,
      );
      await dependencies.verifyGatekeeper?.(identity.appPath);
    }
    return { identity, teamIdentifier };
  };

  const verifyInstalled = async (appPath, verifyOptions = {}) => {
    await verifyBundle(appPath, verifyOptions);
  };

  const isSameBundledVersion = (installed, bundled) =>
    installed.bundleId === bundled.bundleId &&
    installed.version === bundled.version &&
    installed.buildVersion === bundled.buildVersion;

  const ensureInstalledUnlocked = async () => {
    const sourcePath = plan.sourcePath
      ? resolve(nonEmptyString(plan.sourcePath, "bundled Helper path"))
      : undefined;
    const sourceExists = sourcePath ? await pathExists(sourcePath) : false;
    const sourceVerification = sourceExists ? await verifyBundle(sourcePath) : undefined;

    if (await pathExists(plan.installPath)) {
      try {
        const installedVerification = await verifyBundle(plan.installPath, {
          expectedTeamIdentifier: sourceVerification?.teamIdentifier,
        });
        if (
          !sourceVerification ||
          isSameBundledVersion(installedVerification.identity, sourceVerification.identity)
        ) {
          return plan.installPath;
        }
        log(options, "info", "Bundled Computer Use Helper version changed; replacing it.", {
          installedVersion:
            installedVerification.identity.buildVersion ?? installedVerification.identity.version,
          bundledVersion:
            sourceVerification.identity.buildVersion ?? sourceVerification.identity.version,
        });
      } catch (error) {
        if (!sourceVerification) throw error;
        log(options, "warn", "Installed Computer Use Helper failed verification; replacing it.", {
          error: stringifyError(error),
        });
      }
    }
    if (!sourcePath || !sourceVerification) {
      throw helperError(
        "Computer Use Helper bundle is not available for installation.",
        "helper_bundle_missing",
      );
    }
    if (sourcePath === plan.installPath) return plan.installPath;

    await mkdir(dirname(plan.installPath), { recursive: true, mode: 0o700 });
    const nonce = `${process.pid}-${randomBytes(8).toString("hex")}`;
    // 真实身份校验要求 .app 后缀；原先把 nonce 拼在 .app 后导致首次安装/升级必然失败。
    // 用私有临时根包住原名 app，保留全部身份校验及同文件系统的原子替换语义。
    const stagingRoot = await mkdtemp(join(dirname(plan.installPath), ".cua-install-"));
    const stagingPath = join(stagingRoot, basename(plan.installPath));
    const backupPath = `${plan.installPath}.backup-${nonce}`;
    let movedExisting = false;
    let installedNew = false;
    try {
      await dependencies.copyBundle(sourcePath, stagingPath);
      await verifyBundle(stagingPath, {
        expectedTeamIdentifier: sourceVerification.teamIdentifier,
      });
      if (await pathExists(plan.installPath)) {
        await rename(plan.installPath, backupPath);
        movedExisting = true;
      }
      await rename(stagingPath, plan.installPath);
      installedNew = true;
      await verifyBundle(plan.installPath, {
        expectedTeamIdentifier: sourceVerification.teamIdentifier,
      });
      if (movedExisting) {
        await removeInstallScratch(backupPath, plan.root).catch((error) => {
          log(options, "warn", "Computer Use Helper backup cleanup failed.", {
            error: stringifyError(error),
          });
        });
      }
      return plan.installPath;
    } catch (error) {
      await removeInstallScratch(stagingPath, plan.root).catch(() => undefined);
      if (installedNew) {
        // 最终路径可能已换成坏包；必须先移除它再恢复旧包，否则回滚会静默失效。
        await removeInstallScratch(plan.installPath, plan.root).catch(() => undefined);
      }
      if (movedExisting) {
        await rename(backupPath, plan.installPath).catch((rollbackError) => {
          log(options, "error", "Computer Use Helper rollback failed.", {
            error: stringifyError(rollbackError),
          });
        });
      }
      throw helperError(
        `Computer Use Helper installation failed: ${stringifyError(error)}`,
        "install_failed",
      );
    } finally {
      await removeInstallScratch(stagingRoot, plan.root).catch((error) => {
        log(options, "warn", "Computer Use Helper staging cleanup failed.", {
          error: stringifyError(error),
        });
      });
    }
  };

  const ensureInstalled = () =>
    withHelperInstallLock(plan.root, ensureInstalledUnlocked, (error) => {
      log(options, "warn", "Computer Use Helper install lock cleanup failed.", {
        error: stringifyError(error),
      });
    });

  return { ensureInstalled, verifyInstalled };
}
