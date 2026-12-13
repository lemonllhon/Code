import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import type { LspOptionalId, LspSettingsFailure } from "@lcode/shared";

// Azul Zulu 21.54.201 CA (SHA-256), Microsoft 10.0.405 (SHA-512).
const sdkHashes = {
  "win-x64": [
    "14e7a0395df4f09b508d50aa65a858650d59eb8d2221df57b4742d0830f3a3a0",
    "0f6f74b00a3a610520f722ae54ef00fdd5039df797eae23f42ed705a0d7d156759ca4aedbf888f5039d60d75e9a547e330e03e3f73a567a06c519fb09237c282",
  ],
  "win-arm64": [
    "904e945c83627646b44e00a7a7152e5fe50d33dd00775f60e6167e9916f8da40",
    "a96be4113967276934d3824b673339ed64eb1ec5420b101540453b7d47a235597885541de1cd0aba92d6b7ddb287d98681dbc9fa017cf431a66ec7dd20e6b8be",
  ],
  "osx-x64": [
    "1a70bba2c5c1d47752cfffb4149d426009944dee6beceac1bfd6d5c13f89a82f",
    "7bfabbb3225bf94932bbc22e2bd736b4198c4411845de25e0f20c890acc018d3748932e243110a378d328e4fef46869e484d74078b180fbf596f5ded22db77e5",
  ],
  "osx-arm64": [
    "f6422095eb0d21b6d974cb5af85c121728dfe4bbda0108b1420978e793575adc",
    "4930fde3d05c805ea811953d18fdad639dc5b06d865a24a5cbfa19552ec136b5cd30795d73c9cac5df4ec7e3f8c9236df154d2edb3ee3adbee0156f674cf4543",
  ],
  "linux-x64": [
    "510696f7da795e08b48432268173b060a49a6a3b05430690e776b5f3ddecac5e",
    "04194d97c08e371b9a91fa0617ad23dc6b228d3f7c776201c01af1433d569f95f3f30c88c6617c3bbc70f54eb8b4c4333a8b02bdb3ec80fb684dce54e2a37da5",
  ],
  "linux-arm64": [
    "7a4683412f5eeee90261ac7eda8d7a96076d794656cb5078d8f0fb38bf2db554",
    "edd11c67120c01ca567547f5eaf018fbff6dad7f3bf09b2528b81f4e52c99aec931be3a486552578b988937ef3fabf7a097e9d9fdc91473c79503ae3cee8d7bb",
  ],
  "linux-musl-x64": [
    "c87d3cb9ea2a809ccf68d2ec9a34318d2549a25447536585f728986a3c42f86f",
    "d7de72e9bad1fa25a0316f5f4edef8019e2035f932b3e5e672339315b68fb74a2f06c90cce6543797bbbb0fa2732242e27f3e2acd13b546eb25aa238e2610d7e",
  ],
  "linux-musl-arm64": [
    "1dc6380e4b150853d5188af750b3e11d9c855faac9f48a2bdfc49b25e6238c97",
    "41eb9bb50284d8400e527a5459bd3cb82ea753a133cc8e1e9d9263bd31e4412f81e77a80d5202ff9880ae10f6cfbdd0bd1bccf288bcf5db795876f1b7cbe1221",
  ],
} as const;

// Google Dart Stable SDK 3.14.3 (SHA-256); Linux musl 无官方二进制。
const dartHashes = {
  "windows-x64": "a8928d3f81fe5cb6eb5ef6769a9576b944f5ae0d5a25245d31c1e53dde58c12a",
  "windows-arm64": "57a47beca98433d1714624ccf0734738d1ed2bba38f26c4d1694bcae790eed23",
  "macos-x64": "13bc4393aa43429b98ba55aad0733bd4d71f2229d3e5db4b9c00988d312e62f5",
  "macos-arm64": "882db27e5f76ab2f7a40dee36884543bd6a5a26bf85d355387ff25ab74ee7844",
  "linux-x64": "648ebde962aab334099dcb5f9bbbce7c58e7b89a343ae8b28290c9723bfabe02",
  "linux-arm64": "d461797668f5445d28ef31f2d500ad851498ddef75a180cb3deca5e7a2df6e9a",
} as const;

export function sdkArchive(
  id: LspOptionalId,
  platform: NodeJS.Platform,
  arch: string,
  musl: boolean,
) {
  if (arch !== "x64" && arch !== "arm64") return;
  if (id === "dart") {
    if (musl) return;
    const dartOs =
      platform === "win32"
        ? "windows"
        : platform === "darwin"
          ? "macos"
          : platform === "linux"
            ? "linux"
            : undefined;
    if (!dartOs) return;
    const target = `${dartOs}-${arch}` as const;
    return {
      url: `https://storage.googleapis.com/dart-archive/channels/stable/release/3.14.3/sdk/dartsdk-${target}-release.zip`,
      hash: dartHashes[target],
    };
  }
  const os =
    platform === "win32"
      ? "win"
      : platform === "darwin"
        ? "osx"
        : platform === "linux"
          ? musl
            ? "linux-musl"
            : "linux"
          : undefined;
  if (!os) return;
  const rid = `${os}-${arch}` as const;
  const suffix = os === "win" ? "zip" : "tar.gz";
  const [javaHash, dotnetHash] = sdkHashes[rid];
  if (id === "jdtls") {
    const system = os === "osx" ? "macosx" : os.replace("-", "_");
    const architecture = arch === "arm64" ? "aarch64" : "x64";
    return {
      url: `https://cdn.azul.com/zulu/bin/zulu21.54.201-ca-jdk21.0.13.1-${system}_${architecture}.${suffix}`,
      hash: javaHash,
    };
  }
  return {
    url: `https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-${rid}.${suffix}`,
    hash: dotnetHash,
  };
}

export class LspInstallError extends Error {
  constructor(readonly reason: LspSettingsFailure) {
    super(reason);
  }
}

const maxDownloadBytes = 512 * 1024 * 1024;
const timeoutMs = 15 * 60_000;
const defaultStallTimeoutMs = 30_000;

export async function verifiedFile(
  target: string,
  source: { url: string; hash: string },
  local?: { directory: string; name: string },
  options?: { stallTimeoutMs?: number },
) {
  const hash = createHash(source.hash.length === 128 ? "sha512" : "sha256");
  let bytes = 0;
  // 根因：仅配置 15 分钟总超时时，CDN 半开连接或丢包黑洞会让 setting.updateLspSettings 静默挂起 900s。
  // 修复依据：保留大归档持续传输的 15 分钟总预算，同时对响应头建立与相邻数据块施加 30s 空闲停滞超时。
  const stallTimeoutMs = Math.max(1, options?.stallTimeoutMs ?? defaultStallTimeoutMs);
  const stallController = new AbortController();
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const resetStallTimer = () => {
    if (stallTimer !== undefined) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stallController.abort(new LspInstallError("network"));
    }, stallTimeoutMs);
    stallTimer.unref?.();
  };
  const clearStallTimer = () => {
    if (stallTimer !== undefined) {
      clearTimeout(stallTimer);
      stallTimer = undefined;
    }
  };
  async function* checked(input: AsyncIterable<Uint8Array>) {
    for await (const chunk of input) {
      if (!local) resetStallTimer();
      bytes += chunk.byteLength;
      if (bytes > maxDownloadBytes) throw new LspInstallError("checksum");
      hash.update(chunk);
      yield chunk;
    }
  }
  async function* read() {
    if (local) {
      const path = join(local.directory, local.name);
      if (!(await lstat(path)).isFile()) throw new LspInstallError("invalidArchive");
      yield* createReadStream(path);
      return;
    }
    resetStallTimer();
    const response = await fetch(source.url, {
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), stallController.signal]),
      redirect: "error",
    });
    resetStallTimer();
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new LspInstallError("network");
    }
    yield* response.body;
  }
  try {
    await pipeline(read(), checked, createWriteStream(target, { flags: "wx", mode: 0o600 }));
  } catch (error) {
    if (error instanceof LspInstallError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOSPC" || code === "EPERM" || code === "EACCES")
      throw new LspInstallError("installFailed");
    throw new LspInstallError(local ? "invalidArchive" : "network");
  } finally {
    clearStallTimer();
  }
  if (hash.digest("hex") !== source.hash) throw new LspInstallError("checksum");
}
