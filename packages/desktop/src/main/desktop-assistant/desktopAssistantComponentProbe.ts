import { execFile } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
  DESKTOP_ASSISTANT_BRIDGE_VERSION,
} from "@lcode/shared/desktop-assistant";
import type {
  DesktopAssistantComponentStatus,
  DesktopAssistantDiagnosticEntry,
} from "@lcode/shared";

const SELF_CHECK_TIMEOUT_MS = 3_000;

const selfCheckReportSchema = z.object({
  product: z.literal("lcode-dive"),
  version: z.string().trim().min(1).max(64),
  protocol: z.literal(DESKTOP_ASSISTANT_BRIDGE_PROTOCOL),
  protocolVersion: z.number().int(),
  hasExecutor: z.boolean(),
  hasProviders: z.boolean(),
  hasNativeInput: z.boolean(),
  hasUpdater: z.boolean(),
  offlineReady: z.boolean(),
});

export interface ComponentProbeOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  managedInstallDir?: string;
  resourcesPath?: string;
  workspaceRoot?: string;
  now?: () => number;
  runSelfCheck?: (binaryPath: string) => Promise<{ stdout: string }>;
  checkExecutable?: (filePath: string) => Promise<boolean>;
}

export interface ComponentProbeResult {
  status: DesktopAssistantComponentStatus;
  binaryPath: string | null;
  binarySizeBytes?: number;
  diagnostic: DesktopAssistantDiagnosticEntry;
}

function binaryFileName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "lcode-dive.exe" : "lcode-dive";
}

async function defaultCheckExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK);
    return true;
  } catch (_missing) {
    // 候选路径不存在时继续探测下一候选位置。
    void _missing;
    return false;
  }
}

function defaultRunSelfCheck(binaryPath: string): Promise<{ stdout: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      binaryPath,
      ["--self-check"],
      {
        timeout: SELF_CHECK_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          rejectPromise(error);
          return;
        }
        resolvePromise({ stdout: String(stdout ?? "") });
      },
    );
  });
}

export async function probeDesktopAssistantComponent(
  options: ComponentProbeOptions = {},
): Promise<ComponentProbeResult> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const now = options.now ?? (() => Date.now());
  const checkExecutable = options.checkExecutable ?? defaultCheckExecutable;
  const runSelfCheck = options.runSelfCheck ?? defaultRunSelfCheck;
  const startedAt = now();
  const exe = binaryFileName(platform);

  const candidates: Array<{
    source: DesktopAssistantComponentStatus["binarySource"];
    path: string;
  }> = [];
  const envOverride = env["LCODE_DIVE_BINARY_PATH"]?.trim();
  if (envOverride) {
    candidates.push({ source: "override", path: resolve(envOverride) });
  }
  if (options.managedInstallDir) {
    candidates.push({
      source: "bundled",
      path: join(options.managedInstallDir, "active", exe),
    });
  }
  if (options.resourcesPath) {
    candidates.push({
      source: "bundled",
      path: join(options.resourcesPath, "tools", "lcode-dive", exe),
    });
  }
  if (options.workspaceRoot) {
    candidates.push({
      source: "workspace-build",
      path: join(options.workspaceRoot, "crates", "lcode-dive", "target", "release", exe),
    });
    candidates.push({
      source: "bundled",
      path: join(
        options.workspaceRoot,
        "packages",
        "desktop",
        "bundled-tools",
        `${platform}-${process.arch}`,
        "lcode-dive",
        exe,
      ),
    });
    candidates.push({
      source: "workspace-build",
      path: join(options.workspaceRoot, "crates", "lcode-dive", "target", "debug", exe),
    });
  }

  let found: { source: DesktopAssistantComponentStatus["binarySource"]; path: string } | null =
    null;
  for (const candidate of candidates) {
    if (await checkExecutable(candidate.path)) {
      found = candidate;
      break;
    }
  }

  const checkedAt = now();
  if (!found) {
    return {
      binaryPath: null,
      status: {
        state: "missing",
        version: null,
        protocolVersion: null,
        expectedProtocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
        binarySource: "none",
        offlineReady: false,
        hasExecutor: false,
        checkedAt,
        errorCode: "component_missing",
        errorMessage: "Desktop assistant component binary not found",
      },
      diagnostic: {
        timestamp: checkedAt,
        category: "component",
        code: "component_missing",
        durationMs: Math.max(0, checkedAt - startedAt),
      },
    };
  }

  try {
    const { stdout } = await runSelfCheck(found.path);
    const parsedJson: unknown = JSON.parse(stdout.trim());
    const parsed = selfCheckReportSchema.safeParse(parsedJson);
    const finishedAt = now();
    if (!parsed.success) {
      return {
        binaryPath: null,
        status: {
          state: "incompatible",
          version: null,
          protocolVersion: null,
          expectedProtocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
          binarySource: found.source,
          offlineReady: false,
          hasExecutor: false,
          checkedAt: finishedAt,
          errorCode: "self_check_invalid",
          errorMessage: "Desktop assistant self-check payload failed schema validation",
        },
        diagnostic: {
          timestamp: finishedAt,
          category: "component",
          code: "self_check_invalid",
          durationMs: Math.max(0, finishedAt - startedAt),
        },
      };
    }

    const report = parsed.data;
    const violatesBoundary =
      report.protocolVersion !== DESKTOP_ASSISTANT_BRIDGE_VERSION ||
      report.hasExecutor ||
      report.hasProviders ||
      report.hasNativeInput ||
      report.hasUpdater ||
      !report.offlineReady;

    if (violatesBoundary) {
      const code =
        report.protocolVersion !== DESKTOP_ASSISTANT_BRIDGE_VERSION
          ? "protocol_version_mismatch"
          : "executor_boundary_violated";
      return {
        binaryPath: null,
        status: {
          state: "incompatible",
          version: report.version,
          protocolVersion: report.protocolVersion,
          expectedProtocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
          binarySource: found.source,
          offlineReady: report.offlineReady,
          hasExecutor: report.hasExecutor,
          checkedAt: finishedAt,
          errorCode: code,
          errorMessage:
            code === "protocol_version_mismatch"
              ? `Unsupported protocol version ${report.protocolVersion}`
              : "Component failed zero-executor offline boundary check",
        },
        diagnostic: {
          timestamp: finishedAt,
          category: "component",
          code,
          durationMs: Math.max(0, finishedAt - startedAt),
          version: report.version,
        },
      };
    }

    let binarySizeBytes: number | undefined;
    try {
      binarySizeBytes = (await stat(found.path)).size;
    } catch (_statIgnored) {
      // 模拟探测或无真实磁盘文件时允许省略体积读数。
      void _statIgnored;
    }
    return {
      binaryPath: found.path,
      ...(binarySizeBytes !== undefined ? { binarySizeBytes } : {}),
      status: {
        state: "ready",
        version: report.version,
        protocolVersion: report.protocolVersion,
        expectedProtocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
        binarySource: found.source,
        offlineReady: report.offlineReady,
        hasExecutor: false,
        checkedAt: finishedAt,
      },
      diagnostic: {
        timestamp: finishedAt,
        category: "component",
        code: "component_ready",
        durationMs: Math.max(0, finishedAt - startedAt),
        version: report.version,
      },
    };
  } catch (_probeError) {
    // 子进程超时、损坏或非零退出一律降级为 error，保留原会话不受影响。
    void _probeError;
    const finishedAt = now();
    return {
      binaryPath: null,
      status: {
        state: "error",
        version: null,
        protocolVersion: null,
        expectedProtocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
        binarySource: found.source,
        offlineReady: false,
        hasExecutor: false,
        checkedAt: finishedAt,
        errorCode: "self_check_failed",
        errorMessage: "Desktop assistant self-check failed to execute",
      },
      diagnostic: {
        timestamp: finishedAt,
        category: "component",
        code: "self_check_failed",
        durationMs: Math.max(0, finishedAt - startedAt),
      },
    };
  }
}
