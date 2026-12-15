import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { collectRegularReactorPoms, SKIP_DIRS } from "./lspMavenInspect.js";
import { resolveExternalMavenRepo } from "./lspMavenRepository.js";
import { isOutsideWorkspace } from "./lspMavenRuntime.js";

const maxPomBytes = 1024 * 1024;

async function readCheckedPom(path: string) {
  // 清单扫描与复制之间文件可能被替换；只读同一个已核实的句柄，快照也只写这批字节。
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > maxPomBytes) return undefined;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const matches = async () => {
      const info = await handle.stat({ bigint: true });
      return (
        info.isFile() &&
        info.dev === before.dev &&
        info.ino === before.ino &&
        info.nlink === 1n &&
        info.size === before.size &&
        info.ctimeNs === before.ctimeNs &&
        info.mtimeNs === before.mtimeNs &&
        (await realpath(path)) === path
      );
    };
    if (!(await matches())) return undefined;
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) return undefined;
      offset += bytesRead;
    }
    return (await matches()) ? bytes : undefined;
  } finally {
    await handle.close();
  }
}

function checkedReference(value: string, file: string, base: string, targets: Set<string>) {
  // 不让 Maven 再插值、解码或按另一平台的分隔符解释路径；逐段限制 ..，不允许先出界再返回。
  if (value.length > 1024) return false;
  let target = dirname(file);
  for (const part of value.replace(/\/$/u, "").split("/")) {
    if (
      part !== "." &&
      part !== ".." &&
      !/^[\p{L}\p{N}_+.-][\p{L}\p{N}_+. -]*(?<![. ])$/u.test(part)
    )
      return false;
    target = join(target, part);
    if (isOutsideWorkspace(base, target)) return false;
  }
  return target !== file && target !== dirname(file) && targets.has(target);
}

// services 没有 XML 运行时依赖。只接受可逐个消费的 UTF-8 POM 子集，不跳过未知标记，
// 不展开实体、不处理 DTD/CDATA/指令；敏感叶子校验原始内容，不能靠注释或嵌套标签拼接。
const declaration =
  /^<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?(?:\s+standalone=(?:"(?:yes|no)"|'(?:yes|no)'))?\s*\?>/iu;

function acceptsPom(bytes: Buffer, file: string, base: string, targets: Set<string>) {
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (/[\p{Cc}]/u.test(xml.replace(/[\t\r\n]/gu, ""))) return false;
  const tag =
    /<!--(?:[^-]|-(?!-))*-->|<\/([A-Za-z_][\w.-]*)\s*>|<([A-Za-z_][\w.-]*)(?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*(\/?)>/uy;
  const stack: { name: string; start: number }[] = [];
  let seenProject = false;
  let cursor = declaration.exec(xml)?.[0].length ?? 0;
  while (cursor < xml.length) {
    const start = xml.indexOf("<", cursor);
    const text = xml.slice(cursor, start < 0 ? xml.length : start);
    if (!stack.length && text.trim()) return false;
    if (start < 0) break;
    tag.lastIndex = start;
    const match = tag.exec(xml);
    if (!match) return false;
    cursor = tag.lastIndex;
    if (match[0].startsWith("<!--")) continue;
    const [, closing, opening, empty] = match;
    const parent = stack.at(-1)?.name;
    if (opening) {
      if (!parent) {
        if (seenProject || opening !== "project") return false;
        seenProject = true;
      }
      if (
        stack.length >= 128 ||
        opening === "extension" ||
        opening === "systemPath" ||
        (parent === "activation" && opening === "file") ||
        (parent === "modules" && opening !== "module") ||
        (parent === "subprojects" && opening !== "subproject")
      )
        return false;
      if (!empty) {
        stack.push({ name: opening, start: cursor });
        continue;
      }
    }
    const element = empty ? { name: opening, start } : stack.pop();
    if (!element || element.name !== (opening ?? closing)) return false;
    const name = element.name;
    const value = xml.slice(element.start, start).trim();
    // file: 等本地仓库也可让 Maven 在快照外定位父 POM。
    const container = stack.at(-1)?.name;
    if (
      name === "url" &&
      (container === "repository" || container === "pluginRepository") &&
      !/^https?:\/\//iu.test(value)
    )
      return false;
    if (name === "extensions" && value !== "" && value !== "false") return false;
    if (name === "module" || name === "subproject" || (name === "relativePath" && value)) {
      if (!checkedReference(value, file, base, targets)) return false;
    }
  }
  return seenProject && !stack.length;
}

export async function prepareSafeMavenInputs(
  root: string,
  file: string,
  isolatedCwd: string,
  localRepoDir: string,
  signal?: AbortSignal,
): Promise<{ file: string; localRepoDir: string } | undefined> {
  if (
    signal?.aborted ||
    basename(file) !== "pom.xml" ||
    isOutsideWorkspace(root, file) ||
    !isOutsideWorkspace(root, isolatedCwd)
  )
    return undefined;
  try {
    const base = dirname(file);
    const folders = relative(root, base).split(sep);
    if (
      folders.some((part) => part.startsWith(".") || SKIP_DIRS.has(part.toLowerCase())) ||
      (await realpath(root)) !== root ||
      (await realpath(base)) !== base ||
      (await realpath(isolatedCwd)) !== isolatedCwd ||
      (await readdir(isolatedCwd)).length
    )
      return undefined;

    const poms = await collectRegularReactorPoms(base, 4, signal);
    if (signal?.aborted || !poms.includes(file)) return undefined;
    const targets = new Set(poms.flatMap((pom) => [pom, dirname(pom)]));
    // 入口的默认 ../pom.xml 也必须落在独占目录内；runner 在 finally 统一回收所有副本。
    const snapshot = await mkdtemp(join(isolatedCwd, "reactor-"));
    for (const pom of poms) {
      if (signal?.aborted || isOutsideWorkspace(base, pom)) return undefined;
      const bytes = await readCheckedPom(pom);
      if (!bytes || !acceptsPom(bytes, pom, base, targets)) return undefined;
      const target = join(snapshot, relative(root, pom));
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      if ((await realpath(dirname(target))) !== dirname(target)) return undefined;
      await writeFile(target, bytes, { flag: "wx", mode: 0o600, signal });
    }
    const repo = await resolveExternalMavenRepo(root, localRepoDir);
    if (!repo || !isOutsideWorkspace(isolatedCwd, repo) || signal?.aborted) return undefined;
    return { file: join(snapshot, relative(root, file)), localRepoDir: repo };
  } catch {
    // 无法证明路径、编码或副本安全时不允许启动；绝不回退到工作区原件。
    return undefined;
  }
}
