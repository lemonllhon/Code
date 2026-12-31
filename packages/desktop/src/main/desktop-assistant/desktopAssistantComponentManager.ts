import { chmod, copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import semver from "semver";
import {
  computeFileSha256,
  pathExists,
  readSlotMeta,
  replaceDirectory,
  writeSlotMeta,
} from "./desktopAssistantComponentSlots.js";
import type {
  DesktopAssistantComponentLifecycle,
  DesktopAssistantComponentManageRequest,
} from "@lcode/shared";
import {
  probeDesktopAssistantComponent,
  type ComponentProbeOptions,
  type ComponentProbeResult,
} from "./desktopAssistantComponentProbe.js";

export { computeFileSha256 } from "./desktopAssistantComponentSlots.js";

export interface DesktopAssistantComponentManagerOptions {
  installRoot: string;
  platform?: NodeJS.Platform;
  now?: () => number;
  probeOptions?: ComponentProbeOptions;
  probeBinary?: (binaryPath: string) => Promise<ComponentProbeResult>;
  verifyHandshake?: (binaryPath: string) => Promise<boolean>;
}

export interface ComponentManageOutcome {
  ok: boolean;
  status: "applied" | "deferred_busy" | "rolled_back" | "failed";
  reasonCode?: string;
  errorMessage?: string;
  lifecycle: DesktopAssistantComponentLifecycle;
}

function binaryName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "lcode-dive.exe" : "lcode-dive";
}

/**
 * 桌面助手组件（`lcode-dive`）受校验离线安装、修复、忙碌延迟替换与握手失败自动回退管理器。
 *
 * - 严格按 SHA-256 摘要 + `--self-check` 零执行器边界校验，不捆绑或自动下载任何语音模型；
 * - 录音或 CUA 活动期间延迟替换（`deferred_busy`），待空闲后自动切换；
 * - 升级后真实握手失败自动恢复上一个可信兼容版本（`previous` -> `active`）。
 */
export function createDesktopAssistantComponentManager(
  options: DesktopAssistantComponentManagerOptions,
) {
  const platform = options.platform ?? process.platform;
  const now = options.now ?? (() => Date.now());
  const exe = binaryName(platform);
  const activeDir = join(options.installRoot, "active");
  const previousDir = join(options.installRoot, "previous");
  const stagingDir = join(options.installRoot, "staging");
  const activeBin = join(activeDir, exe);

  let lastAction: DesktopAssistantComponentLifecycle["lastAction"];
  let lastActionAt: number | undefined;
  let deferredWhileBusy = false;
  let rejectedBundleDigest: string | undefined;

  const probeBinary =
    options.probeBinary ??
    ((binaryPath: string) =>
      probeDesktopAssistantComponent({
        // 安装校验只能检查目标文件，暂存文件缺失时不能用其他可用副本冒充自检成功。
        checkExecutable: options.probeOptions?.checkExecutable,
        runSelfCheck: options.probeOptions?.runSelfCheck,
        platform,
        env: { ...options.probeOptions?.env, LCODE_DIVE_BINARY_PATH: binaryPath },
        now,
      }));

  const verifyHandshake = options.verifyHandshake ?? (async () => true);

  async function getLifecycle(): Promise<DesktopAssistantComponentLifecycle> {
    const [activeMeta, previousMeta, stagingMeta] = await Promise.all([
      readSlotMeta(activeDir),
      readSlotMeta(previousDir),
      readSlotMeta(stagingDir),
    ]);
    const hasPreviousBin = previousMeta ? await pathExists(join(previousDir, exe)) : false;
    const hasStagingBin = stagingMeta ? await pathExists(join(stagingDir, exe)) : false;
    if (!hasStagingBin) deferredWhileBusy = false;
    return {
      installedVersion: activeMeta?.version ?? null,
      previousVersion: hasPreviousBin ? (previousMeta?.version ?? null) : null,
      rollbackAvailable: hasPreviousBin,
      pendingUpgradeVersion: hasStagingBin ? (stagingMeta?.version ?? null) : null,
      deferredWhileBusy: deferredWhileBusy && hasStagingBin,
      ...(activeMeta ? { binarySizeBytes: activeMeta.binarySizeBytes } : {}),
      ...(lastAction ? { lastAction } : {}),
      ...(lastActionAt !== undefined ? { lastActionAt } : {}),
    };
  }

  async function promoteStagingToActive(): Promise<ComponentManageOutcome> {
    const stagedBin = join(stagingDir, exe);
    const stagedMeta = await readSlotMeta(stagingDir);
    if (!stagedMeta || !(await pathExists(stagedBin))) {
      deferredWhileBusy = false;
      return {
        ok: false,
        status: "failed",
        reasonCode: "staging_missing",
        errorMessage: "No verified staged component package available",
        lifecycle: await getLifecycle(),
      };
    }

    const backupDir = join(options.installRoot, `backup-${now()}`);
    const hadActive = await pathExists(activeBin);
    try {
      if (hadActive) await replaceDirectory(activeDir, backupDir);
      await replaceDirectory(stagingDir, activeDir);
      const handshakeOk = await verifyHandshake(activeBin).catch(() => false);
      if (!handshakeOk) {
        // 升级后握手失败：自动回退至上一个可信兼容版本，保障原能力不受损。
        rejectedBundleDigest = stagedMeta.sha256;
        await rm(activeDir, { recursive: true, force: true });
        if (hadActive) {
          await replaceDirectory(backupDir, activeDir);
        }
        deferredWhileBusy = false;
        lastAction = "rollback";
        lastActionAt = now();
        return {
          ok: false,
          status: "rolled_back",
          reasonCode: "handshake_failed_rolled_back",
          errorMessage: "Post-upgrade handshake failed; restored previous compatible component",
          lifecycle: await getLifecycle(),
        };
      }
      if (hadActive) {
        await replaceDirectory(backupDir, previousDir);
      }
      deferredWhileBusy = false;
      lastActionAt = now();
      return {
        ok: true,
        status: "applied",
        lifecycle: await getLifecycle(),
      };
    } catch (error) {
      if (hadActive && (await pathExists(join(backupDir, exe)))) {
        await rm(activeDir, { recursive: true, force: true });
        await replaceDirectory(backupDir, activeDir);
      }
      await rm(stagingDir, { recursive: true, force: true });
      deferredWhileBusy = false;
      return {
        ok: false,
        status: "failed",
        reasonCode: "install_swap_failed",
        errorMessage: error instanceof Error ? error.message : String(error),
        lifecycle: await getLifecycle(),
      };
    }
  }

  async function manage(
    request: DesktopAssistantComponentManageRequest,
    runtime: { isBusy: () => boolean; fallbackRepairSourcePath?: string | null },
  ): Promise<ComponentManageOutcome> {
    if (request.action === "rollback") {
      if (runtime.isBusy()) {
        lastAction = "deferred";
        lastActionAt = now();
        return {
          ok: false,
          status: "deferred_busy",
          reasonCode: "busy_deferred",
          errorMessage: "Rollback deferred while dictation or Computer Use is active",
          lifecycle: await getLifecycle(),
        };
      }
      const prevBin = join(previousDir, exe);
      if (!(await pathExists(prevBin))) {
        return {
          ok: false,
          status: "failed",
          reasonCode: "no_previous_version",
          errorMessage: "No previous compatible component version available for rollback",
          lifecycle: await getLifecycle(),
        };
      }
      const prevProbe = await probeBinary(prevBin);
      if (prevProbe.status.state !== "ready" || !prevProbe.status.version) {
        return {
          ok: false,
          status: "failed",
          reasonCode: "previous_corrupted",
          errorMessage: "Previous component version failed offline self-check",
          lifecycle: await getLifecycle(),
        };
      }
      await rm(stagingDir, { recursive: true, force: true });
      await mkdir(stagingDir, { recursive: true });
      await copyFile(prevBin, join(stagingDir, exe));
      const prevMeta = {
        version: prevProbe.status.version,
        sha256: await computeFileSha256(prevBin),
        // 保留用户主动回滚的选择，同一安装包下次启动不能重新覆盖它。
        rolledBackFromSha256: await computeFileSha256(activeBin).catch(() => undefined),
        protocolVersion: prevProbe.status.protocolVersion ?? 1,
        binarySizeBytes: (await stat(prevBin)).size,
        installedAt: now(),
      };
      await writeSlotMeta(stagingDir, prevMeta);
      lastAction = "rollback";
      return promoteStagingToActive();
    }

    // install 必须显式给出待校验安装包路径；仅 repair 允许回退到当前已探测二进制路径。
    const sourcePath =
      request.action === "repair"
        ? request.packagePath?.trim() || runtime.fallbackRepairSourcePath?.trim()
        : request.packagePath?.trim();
    if (!sourcePath || !(await pathExists(sourcePath))) {
      return {
        ok: false,
        status: "failed",
        reasonCode: "package_not_found",
        errorMessage: "Component package binary not found",
        lifecycle: await getLifecycle(),
      };
    }

    // 验证失败的第二次请求不能清空先前待升级的 staging，校验与自检也必须针对同一份副本。
    await mkdir(options.installRoot, { recursive: true });
    const incoming = await mkdtemp(join(options.installRoot, "incoming-"));
    try {
      const stagedBin = join(incoming, exe);
      await copyFile(sourcePath, stagedBin);
      const actualSha256 = await computeFileSha256(stagedBin);
      if (
        request.expectedSha256 &&
        actualSha256.toLowerCase() !== request.expectedSha256.trim().toLowerCase()
      ) {
        return {
          ok: false,
          status: "failed",
          reasonCode: "sha256_mismatch",
          errorMessage: "Component package SHA-256 checksum mismatch",
          lifecycle: await getLifecycle(),
        };
      }

      if (platform !== "win32") {
        try {
          await chmod(stagedBin, 0o755);
        } catch (_chmodIgnored) {
          // 平台不支持 POSIX 权限位时忽略。
          void _chmodIgnored;
        }
      }

      const probed = await probeBinary(stagedBin);
      if (probed.status.state !== "ready" || !probed.status.version) {
        return {
          ok: false,
          status: "failed",
          reasonCode: probed.status.errorCode ?? "self_check_failed",
          errorMessage: probed.status.errorMessage ?? "Staged component failed offline self-check",
          lifecycle: await getLifecycle(),
        };
      }

      // 请求版本只用于校验，避免用调用方传入的版本号伪装一次实际没有发生的升级。
      if (request.version && request.version.trim() !== probed.status.version) {
        return {
          ok: false,
          status: "failed",
          reasonCode: "version_mismatch",
          errorMessage: "Requested component version does not match the staged binary",
          lifecycle: await getLifecycle(),
        };
      }
      const binStat = await stat(stagedBin);
      await writeSlotMeta(incoming, {
        version: probed.status.version,
        sha256: actualSha256,
        protocolVersion: probed.status.protocolVersion ?? 1,
        binarySizeBytes: binStat.size,
        installedAt: now(),
      });

      await replaceDirectory(incoming, stagingDir);
    } finally {
      await rm(incoming, { recursive: true, force: true });
    }
    if (runtime.isBusy()) {
      deferredWhileBusy = true;
      lastAction = "deferred";
      lastActionAt = now();
      return {
        ok: true,
        status: "deferred_busy",
        reasonCode: "busy_deferred",
        lifecycle: await getLifecycle(),
      };
    }

    lastAction = request.action;
    return promoteStagingToActive();
  }

  async function applyDeferredIfIdle(
    isBusy: () => boolean,
  ): Promise<ComponentManageOutcome | null> {
    if (!deferredWhileBusy || isBusy()) return null;
    lastAction = "install";
    return promoteStagingToActive();
  }

  async function syncBundledCache(
    { status, binaryPath }: ComponentProbeResult,
    isBusy: () => boolean,
  ): Promise<DesktopAssistantComponentLifecycle> {
    const current = await getLifecycle();
    if (
      status.state !== "ready" ||
      status.binarySource !== "bundled" ||
      !status.version ||
      !binaryPath ||
      current.pendingUpgradeVersion ||
      !(await pathExists(activeBin))
    )
      return current;

    try {
      const [digest, activeDigest, meta] = await Promise.all([
        computeFileSha256(binaryPath),
        computeFileSha256(activeBin),
        readSlotMeta(activeDir),
      ]);
      if (
        digest === activeDigest ||
        digest === rejectedBundleDigest ||
        (meta?.rolledBackFromSha256 === digest && meta.sha256 === activeDigest)
      )
        return current;

      // 探测与进入队列间可能刚好安装了热修复。按此时的实际文件重新校验，避免降级。
      const active = (await probeBinary(activeBin)).status;
      if (active.state === "ready" && active.version && semver.gt(active.version, status.version)) {
        return current;
      }
      const result = await manage(
        {
          action: "repair",
          packagePath: binaryPath,
          version: status.version,
          expectedSha256: digest,
        },
        { isBusy },
      );
      return result.lifecycle;
    } catch (_cacheUnavailable) {
      // 缓存只读、文件正占用等情况不应阻断已完成自检的随包组件启动。
      void _cacheUnavailable;
      return getLifecycle();
    }
  }

  // 录音释放、CUA 结束与关窗都可能同时触发延迟升级。串行读写，防止重复交换同一目录。
  let pending = Promise.resolve();
  function enqueue<T>(run: () => Promise<T>) {
    const result = pending.then(run);
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return {
    activeBinaryPath: () => activeBin,
    syncBundledCache: (probe: ComponentProbeResult, isBusy: () => boolean) =>
      enqueue(() => syncBundledCache(probe, isBusy)),
    getLifecycle: () => enqueue(getLifecycle),
    manage: (...args: Parameters<typeof manage>) => enqueue(() => manage(...args)),
    applyDeferredIfIdle: (isBusy: () => boolean) => enqueue(() => applyDeferredIfIdle(isBusy)),
  };
}
