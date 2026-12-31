// 阶段 4 原生 Rust Helper v2（lcode-cua-native）能力探测与渐进兼容桥接。
// 存在且通过离线 --self-check 校验时上报增强能力集；缺失或不兼容时零报错回退既有 Helper 1.0.10。
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const EXPECTED_PROTOCOL = "lcode-cua-native/v2";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function probeNativeCuaHelperV2(options = {}) {
  const binaryPath = typeof options.binaryPath === "string" ? options.binaryPath.trim() : "";
  if (!binaryPath || !existsSync(binaryPath)) {
    return {
      available: false,
      protocol: null,
      version: null,
      features: [],
      fallbackToLegacyHelper: true,
      reason: "binary_missing",
    };
  }
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
      ? Math.max(500, Math.min(10_000, Math.round(options.timeoutMs)))
      : 3_000;
  try {
    const { stdout } = await execFileAsync(binaryPath, ["--self-check"], {
      timeout: timeoutMs,
      windowsHide: true,
    });
    const parsed = JSON.parse(String(stdout).trim());
    if (
      !isRecord(parsed) ||
      parsed.protocol !== EXPECTED_PROTOCOL ||
      parsed.offlineReady !== true ||
      parsed.ramOnlyReplay !== true ||
      !Array.isArray(parsed.features)
    ) {
      return {
        available: false,
        protocol: typeof parsed?.protocol === "string" ? parsed.protocol : null,
        version: typeof parsed?.version === "string" ? parsed.version : null,
        features: [],
        fallbackToLegacyHelper: true,
        reason: "incompatible_manifest",
      };
    }
    const features = parsed.features.filter((f) => typeof f === "string" && f.trim().length > 0);
    return {
      available: true,
      protocol: EXPECTED_PROTOCOL,
      version: typeof parsed.version === "string" ? parsed.version : "0.1.0",
      features,
      fallbackToLegacyHelper: false,
    };
  } catch {
    return {
      available: false,
      protocol: null,
      version: null,
      features: [],
      fallbackToLegacyHelper: true,
      reason: "self_check_failed",
    };
  }
}
