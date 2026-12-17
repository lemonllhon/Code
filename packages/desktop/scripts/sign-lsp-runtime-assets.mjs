import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { signMacExecutable } from "./macos-code-signing.mjs";

const NATIVE_LSP_ENTRIES = [
  { id: "phpantom", relativePath: "phpantom/phpantom_lsp" },
  { id: "gopls", relativePath: "gopls/gopls" },
  { id: "rust-analyzer", relativePath: "rust-analyzer/rust-analyzer" },
  { id: "clangd", relativePath: "clangd/bin/clangd" },
];

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * 根因：mac.signIgnore 排除了 Contents/Resources/glm，导致随包 4 个原生 Mach-O LSP 二进制未在 afterPack 签名，
 * 在 Apple Silicon 上触发 SIGKILL（Code Signature Invalid）并在 Developer ID 公证时被拒。
 * 修复依据：按与 execd/lemon-seal 相同的策略逐一签名校验 4 个原生 Mach-O 可执行文件，并同步更新 manifest.json 中的 sha256。
 */
export async function signPackagedLanguageServerAssets({
  resourcesDir,
  identity = "-",
  hardenedRuntime = false,
  secureTimestamp = false,
  run,
}) {
  const lspRoot = resolve(resourcesDir, "glm", "packages", "language-servers");
  if (!existsSync(lspRoot)) return [];
  const signed = [];
  const digests = new Map();
  for (const entry of NATIVE_LSP_ENTRIES) {
    const binaryPath = resolve(lspRoot, entry.relativePath);
    if (!existsSync(binaryPath)) continue;
    await signMacExecutable(binaryPath, {
      identity,
      hardenedRuntime,
      secureTimestamp,
      ...(run ? { run } : {}),
    });
    digests.set(entry.id, await sha256File(binaryPath));
    signed.push(binaryPath);
  }
  const manifestPath = resolve(lspRoot, "manifest.json");
  if (signed.length > 0 && existsSync(manifestPath)) {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (Array.isArray(manifest?.servers)) {
      let updated = false;
      for (const server of manifest.servers) {
        const nextHash = digests.get(server?.id);
        if (nextHash && server.sha256 !== nextHash) {
          server.sha256 = nextHash;
          updated = true;
        }
      }
      if (updated) {
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      }
    }
  }
  return signed;
}
