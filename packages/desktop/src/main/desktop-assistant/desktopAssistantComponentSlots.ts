import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface ComponentSlotMeta {
  version: string;
  sha256: string;
  protocolVersion: number;
  binarySizeBytes: number;
  installedAt: number;
  rolledBackFromSha256?: string;
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex");
}

export async function readSlotMeta(slotDir: string): Promise<ComponentSlotMeta | null> {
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

export async function writeSlotMeta(slotDir: string, meta: ComponentSlotMeta): Promise<void> {
  await mkdir(slotDir, { recursive: true });
  await writeFile(join(slotDir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (_notFound) {
    // 探测路径不存在时返回 false。
    void _notFound;
    return false;
  }
}

export async function replaceDirectory(srcDir: string, dstDir: string): Promise<void> {
  await rm(dstDir, { recursive: true, force: true });
  await rename(srcDir, dstDir);
}
