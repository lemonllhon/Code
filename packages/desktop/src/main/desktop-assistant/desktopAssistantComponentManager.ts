import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  DesktopAssistantComponentLifecycle,
  DesktopAssistantComponentManageRequest,
} from "@lcode/shared";
import {
  probeDesktopAssistantComponent,
  type ComponentProbeOptions,
  type ComponentProbeResult,
} from "./desktopAssistantComponentProbe.js";

interface ComponentSlotMeta {
  version: string;
  sha256: string;
  protocolVersion: number;
  binarySizeBytes: number;
  installedAt: number;
}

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

export async function computeFileSha256(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex");
}

async function readSlotMeta(slotDir: string): Promise<ComponentSlotMeta | null> {
  try {
    const raw = await readFile(join(slotDir, "meta.json"), "utf8");
    const parsed = JSON.parse(raw) as Partial<ComponentSlotMeta>;
    if (
      typeof parsed.version === "string" &&
      typeof parsed.sha256 === "string" &&
      typeof parsed.protocolVersion === "number" &&
      typeof parsed.binarySizeBytes === "number" &&
      typeof parsed.installedAt === "number"
    ) {
      return parsed as ComponentSlotMeta;
    }
    return null;
  } catch (_missingMeta) {
    // 槽位尚未安装或元数据损坏时按无安装记录处理。
    void _missingMeta;
    return null;
  }
}

async function writeSlotMeta(slotDir: string, meta: ComponentSlotMeta): Promise<void> {
  await mkdir(slotDir, { recursive: true });
  await writeFile(join(slotDir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (_notFound) {
    // 探测路径不存在时返回 false。
    void _notFound;
    return false;
  }
}

async function replaceDirectory(srcDir: string, dstDir: string): Promise<void> {
  await rm(dstDir, { recursive: true, force: true });
  await rename(srcDir, dstDir);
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

  let lastAction: DesktopAssistantComponentLifecycle["lastAction"];
  let lastActionAt: number | undefined;
  let deferredWhileBusy = false;
  let pendingUpgradeVersion: string | null = null;

  const probeBinary =
    options.probeBinary ??
    ((binaryPath: string) =>
      probeDesktopAssistantComponent({
        ...options.probeOptions,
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
    if (!hasStagingBin) {
      deferredWhileBusy = false;
      pendingUpgradeVersion = null;
    } else if (stagingMeta) {
      pendingUpgradeVersion = stagingMeta.version;
    }
    return {
      installedVersion: activeMeta?.version ?? null,
      previousVersion: hasPreviousBin ? (previousMeta?.version ?? null) : null,
      rollbackAvailable: hasPreviousBin,
      pendingUpgradeVersion,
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
      pendingUpgradeVersion = null;
      return {
        ok: false,
        status: "failed",
        reasonCode: "staging_missing",
        errorMessage: "No verified staged component package available",
        lifecycle: await getLifecycle(),
      };
    }

    const backupDir = join(options.installRoot, `backup-${now()}`);
    const hadActive = await pathExists(join(activeDir, exe));
    if (hadActive) {
      await replaceDirectory(activeDir, backupDir);
    }

    try {
      await replaceDirectory(stagingDir, activeDir);
      const activeBin = join(activeDir, exe);
      const handshakeOk = await verifyHandshake(activeBin).catch(() => false);
      if (!handshakeOk) {
        // 升级后握手失败：自动回退至上一个可信兼容版本，保障原能力不受损。
        await rm(activeDir, { recursive: true, force: true });
        if (hadActive) {
          await replaceDirectory(backupDir, activeDir);
        }
        deferredWhileBusy = false;
        pendingUpgradeVersion = null;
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
      pendingUpgradeVersion = null;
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
      pendingUpgradeVersion = null;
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
      if (prevProbe.status.state !== "ready") {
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
      const prevMeta = (await readSlotMeta(previousDir)) ?? {
        version: prevProbe.status.version ?? "0.1.0",
        sha256: await computeFileSha256(prevBin),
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

    const actualSha256 = await computeFileSha256(sourcePath);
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

    await rm(stagingDir, { recursive: true, force: true });
    await mkdir(stagingDir, { recursive: true });
    const stagedBin = join(stagingDir, exe);
    await copyFile(sourcePath, stagedBin);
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
      await rm(stagingDir, { recursive: true, force: true });
      return {
        ok: false,
        status: "failed",
        reasonCode: probed.status.errorCode ?? "self_check_failed",
        errorMessage: probed.status.errorMessage ?? "Staged component failed offline self-check",
        lifecycle: await getLifecycle(),
      };
    }

    const binStat = await stat(stagedBin);
    await writeSlotMeta(stagingDir, {
      version: request.version?.trim() || probed.status.version,
      sha256: actualSha256,
      protocolVersion: probed.status.protocolVersion ?? 1,
      binarySizeBytes: binStat.size,
      installedAt: now(),
    });

    if (runtime.isBusy()) {
      deferredWhileBusy = true;
      pendingUpgradeVersion = request.version?.trim() || probed.status.version;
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

  return {
    activeBinaryPath: () => join(activeDir, exe),
    getLifecycle,
    manage,
    applyDeferredIfIdle,
  };
}
