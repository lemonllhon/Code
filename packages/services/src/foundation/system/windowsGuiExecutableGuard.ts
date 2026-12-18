import { open, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, resolve } from "node:path";

const PE_HEADER_PROBE_BYTES = 4096;
const BATCH_INSPECT_MAX_BYTES = 16 * 1024;
const IMAGE_SUBSYSTEM_WINDOWS_GUI = 2;

/**
 * 解析 Windows PE 头部，判断二进制是否属于 GUI 子系统（IMAGE_SUBSYSTEM_WINDOWS_GUI=2）。
 * 参考 magpie 62fc295cd：防止后台 CLI 版本探测误拉起 Electron/GUI 窗口。
 */
export function isWindowsGuiPeHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const peOffset = view.getUint32(0x3c, true);
  if (peOffset < 0x40 || peOffset + 24 + 70 > bytes.byteLength) return false;
  if (
    bytes[peOffset] !== 0x50 ||
    bytes[peOffset + 1] !== 0x45 ||
    bytes[peOffset + 2] !== 0x00 ||
    bytes[peOffset + 3] !== 0x00
  ) {
    return false;
  }
  const optOffset = peOffset + 24;
  const magic = view.getUint16(optOffset, true);
  if (magic !== 0x10b && magic !== 0x20b) return false;
  const subsystemOffset = optOffset + 68;
  if (subsystemOffset + 2 > bytes.byteLength) return false;
  return view.getUint16(subsystemOffset, true) === IMAGE_SUBSYSTEM_WINDOWS_GUI;
}

async function readHeadBytes(filePath: string, maxBytes: number): Promise<Buffer | null> {
  let handle;
  try {
    handle = await open(filePath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function isWindowsGuiPeFile(filePath: string): Promise<boolean> {
  const head = await readHeadBytes(filePath, PE_HEADER_PROBE_BYTES);
  return head ? isWindowsGuiPeHeader(head) : false;
}

function parseBatchSet(line: string): { name: string; value: string } | null {
  if (line.length < 4 || line.slice(0, 3).toLowerCase() !== "set" || !/[ \t]/u.test(line[3]!)) {
    return null;
  }
  let rest = line.slice(4).trim();
  if (rest.startsWith("/")) return null;
  if (rest.startsWith('"')) {
    const end = rest.lastIndexOf('"');
    if (end > 0) rest = rest.slice(1, end);
  }
  const eq = rest.indexOf("=");
  if (eq <= 0) return null;
  const name = rest.slice(0, eq).trim();
  if (!name || /[\s"]/u.test(name)) return null;
  const value = rest
    .slice(eq + 1)
    .trim()
    .replace(/^"+|"+$/gu, "");
  return { name, value };
}

function expandBatchVars(raw: string, dir: string, vars: ReadonlyMap<string, string>): string {
  const dirWithSep = dir.endsWith("\\") || dir.endsWith("/") ? dir : `${dir}\\`;
  let out = raw.replace(/%~dp0/giu, dirWithSep);
  out = out.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/gu, (full, name: string) => {
    const hit = vars.get(name.toLowerCase());
    return hit !== undefined ? hit : full;
  });
  return out;
}

function tokenizeBatchLine(line: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && (line[i] === " " || line[i] === "\t")) i += 1;
    if (i >= line.length) break;
    if (line[i] === '"') {
      const start = i + 1;
      i += 1;
      while (i < line.length && line[i] !== '"') i += 1;
      tokens.push(line.slice(start, i));
      if (i < line.length) i += 1;
    } else {
      const start = i;
      while (i < line.length && line[i] !== " " && line[i] !== "\t") i += 1;
      tokens.push(line.slice(start, i));
    }
  }
  return tokens;
}

async function resolveBatchCandidateExe(dir: string, candidate: string): Promise<string | null> {
  const cleaned = candidate.replace(/^"+|"+$/gu, "").trim();
  if (!cleaned || cleaned.includes("%")) return null;
  const target = isAbsolute(cleaned) ? cleaned : resolve(dir, cleaned);
  try {
    return (await stat(target)).isFile() ? target : null;
  } catch {
    return null;
  }
}

/**
 * 静态分析 Windows `.cmd`/`.bat` 包装脚本是否拉起 GUI 子系统 `.exe`：
 * - 设置 `ELECTRON_RUN_AS_NODE=1`（如 VS Code / Cursor / Antigravity CLI shim）放行；
 * - 拉起控制台程序（如 `node.exe`）放行；
 * - 拉起 GUI 子系统 `.exe` 且未设置 `ELECTRON_RUN_AS_NODE=1` 时返回 `true`。
 */
export async function isWindowsGuiBatchWrapper(batchPath: string): Promise<boolean> {
  const head = await readHeadBytes(batchPath, BATCH_INSPECT_MAX_BYTES);
  if (!head || head.byteLength === 0) return false;
  const dir = dirname(batchPath);
  const lines = head.toString("utf8").replace(/\r\n/gu, "\n").split("\n");
  const vars = new Map<string, string>();
  const candidates: string[] = [];

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("@")) line = line.slice(1).trim();
    const low = line.toLowerCase();
    if (
      low === "rem" ||
      low.startsWith("rem ") ||
      low.startsWith("rem\t") ||
      low.startsWith("::")
    ) {
      continue;
    }
    const assignment = parseBatchSet(line);
    if (assignment) {
      if (assignment.name.toLowerCase() === "electron_run_as_node" && assignment.value === "1") {
        return false;
      }
      const expanded = expandBatchVars(assignment.value, dir, vars);
      vars.set(assignment.name.toLowerCase(), expanded);
      if (expanded.toLowerCase().endsWith(".exe")) candidates.push(expanded);
      continue;
    }
    for (const token of tokenizeBatchLine(line)) {
      const expanded = expandBatchVars(token, dir, vars);
      if (expanded.toLowerCase().endsWith(".exe")) candidates.push(expanded);
    }
  }

  for (const candidate of candidates) {
    const resolved = await resolveBatchCandidateExe(dir, candidate);
    if (resolved && (await isWindowsGuiPeFile(resolved))) return true;
  }
  return false;
}

/** 检查路径指向的 Windows 可执行文件或 `.cmd`/`.bat` 包装器是否会在后台探测时拉起 GUI 窗口。 */
export async function isWindowsGuiExecutable(filePath: string): Promise<boolean> {
  if (!filePath) return false;
  const ext = extname(filePath).toLowerCase();
  if (ext === ".cmd" || ext === ".bat") return isWindowsGuiBatchWrapper(filePath);
  return isWindowsGuiPeFile(filePath);
}
