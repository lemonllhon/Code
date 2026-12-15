import { lstat, opendir, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { JavaMavenSettings } from "./java-config.js";

export const stripXmlComments = (xml: string) => xml.replace(/<!--[\s\S]*?-->/gu, "");
export const extractXmlTag = (xml: string, tag: string) =>
  new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`, "iu").exec(xml)?.[1]?.trim() || undefined;

async function extractLocalRepoFromSettings(settingsPath?: string): Promise<string | undefined> {
  if (!settingsPath) return undefined;
  try {
    const xml = stripXmlComments(await readFile(settingsPath, "utf8"));
    const raw = extractXmlTag(xml, "localRepository");
    if (!raw || raw.includes("${")) return undefined;
    return isAbsolute(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveEffectiveMavenRepo(
  maven: JavaMavenSettings,
  realHome?: string,
): Promise<string | undefined> {
  const candidate =
    (await extractLocalRepoFromSettings(maven.userSettings)) ??
    (await extractLocalRepoFromSettings(maven.globalSettings)) ??
    (realHome ? join(realHome, ".m2", "repository") : undefined);
  if (!candidate) return undefined;
  try {
    return (await stat(candidate)).isDirectory() ? candidate : undefined;
  } catch {
    return undefined;
  }
}

async function directoryHasExtension(dirPath: string, ext: string): Promise<boolean> {
  try {
    const versions = await opendir(dirPath);
    for await (const verEntry of versions) {
      if (!verEntry.isDirectory()) continue;
      const files = await opendir(join(dirPath, verEntry.name));
      for await (const f of files) {
        if (f.isFile() && f.name.toLowerCase().endsWith(ext)) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

export async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await lstat(filePath)).isFile();
  } catch {
    return false;
  }
}

function collectXmlProperties(xml: string, target: Map<string, string>): void {
  const propsBlock = /<properties>([\s\S]*?)<\/properties>/iu.exec(xml)?.[1];
  if (!propsBlock) return;
  const tagRe = /<([A-Za-z0-9_.-]+)>\s*([^<\s][^<]*?)\s*<\/\1>/gu;
  let m;
  while ((m = tagRe.exec(propsBlock)) !== null) {
    if (!target.has(m[1]!)) target.set(m[1]!, m[2]!.trim());
  }
}

async function loadExternalParentChainProps(
  localRepoDir: string,
  groupId: string,
  artifactId: string,
  version: string,
  props: Map<string, string>,
): Promise<boolean> {
  let g: string | undefined = groupId;
  let a: string | undefined = artifactId;
  let v: string | undefined = version;
  for (let depth = 0; depth < 4 && g && a && v; depth++) {
    if (g.includes("$") || a.includes("$") || v.includes("$")) return depth > 0;
    const pomFile = join(localRepoDir, ...g.split("."), a, v, `${a}-${v}.pom`);
    if (!(await isRegularFile(pomFile))) return false;
    try {
      const xml = stripXmlComments(await readFile(pomFile, "utf8"));
      collectXmlProperties(xml, props);
      const parentBlock = /<parent>([\s\S]*?)<\/parent>/iu.exec(xml)?.[1];
      if (!parentBlock) return true;
      g = extractXmlTag(parentBlock, "groupId");
      a = extractXmlTag(parentBlock, "artifactId");
      v = extractXmlTag(parentBlock, "version");
    } catch {
      return depth > 0;
    }
  }
  return true;
}

/**
 * 校验本机 Maven 本地仓库是否具备 m2e 离线计算构建计划所需的生命周期插件与外部父 POM：
 * 若本地仓库为空或缺失核心插件，m2e 离线导入会抛 CoreException 中止并写入 m2e-lastUpdated.properties；
 * 此时自动切换至合成 Eclipse 多模块 <linkedResources> 工程以保证跨模块源码 100% 建索引且零污染工作区。
 */
export async function canImportMavenOffline(
  serverRoot: string,
  localRepoDir: string | undefined,
): Promise<boolean> {
  const rootPom = join(serverRoot, "pom.xml");
  if (!(await isRegularFile(rootPom)) || !localRepoDir) return false;
  const pluginsBase = join(localRepoDir, "org", "apache", "maven", "plugins");
  const [hasResources, hasCompiler] = await Promise.all([
    directoryHasExtension(join(pluginsBase, "maven-resources-plugin"), ".jar"),
    directoryHasExtension(join(pluginsBase, "maven-compiler-plugin"), ".jar"),
  ]);
  if (!hasResources || !hasCompiler) return false;

  try {
    const xml = stripXmlComments(await readFile(rootPom, "utf8"));
    const parentBlock = /<parent>([\s\S]*?)<\/parent>/iu.exec(xml)?.[1];
    if (parentBlock) {
      const relPath = extractXmlTag(parentBlock, "relativePath");
      if (relPath) {
        const localParent = resolve(
          serverRoot,
          relPath.endsWith(".xml") ? relPath : join(relPath, "pom.xml"),
        );
        if (await isRegularFile(localParent)) return true;
      }
      const g = extractXmlTag(parentBlock, "groupId");
      const a = extractXmlTag(parentBlock, "artifactId");
      const v = extractXmlTag(parentBlock, "version");
      if (!g || !a || !v || v.includes("${")) return false;
      if (!(await loadExternalParentChainProps(localRepoDir, g, a, v, new Map()))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function findLatestArtifactFile(
  localRepoDir: string,
  groupId: string,
  artifactId: string,
  ext: ".jar" | ".pom",
): Promise<string | undefined> {
  const artifactDir = join(localRepoDir, ...groupId.split("."), artifactId);
  try {
    const entries = await opendir(artifactDir);
    const versions: string[] = [];
    for await (const entry of entries) {
      if (entry.isDirectory()) versions.push(entry.name);
    }
    versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const ver of versions) {
      const candidate = join(artifactDir, ver, `${artifactId}-${ver}${ext}`);
      if (await isRegularFile(candidate)) return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

interface ParsedPomRecord {
  pom: string;
  xml: string;
  groupId?: string;
  version?: string;
  parentBlock?: string;
}

export async function collectCachedRepoJars(
  pomPaths: readonly string[],
  localRepoDir: string | undefined,
): Promise<{ jars: string[]; hasMissingExternalDeps: boolean }> {
  if (pomPaths.length === 0) return { jars: [], hasMissingExternalDeps: false };
  const props = new Map<string, string>();
  const workspaceArtifacts = new Set<string>();
  const records: ParsedPomRecord[] = [];

  for (const pom of pomPaths) {
    try {
      const xml = stripXmlComments(await readFile(pom, "utf8"));
      const parentBlock = /<parent>([\s\S]*?)<\/parent>/iu.exec(xml)?.[1];
      const headerXml = xml
        .replace(/<parent>[\s\S]*?<\/parent>/giu, "")
        .replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/giu, "")
        .replace(/<dependencies>[\s\S]*?<\/dependencies>/giu, "")
        .replace(/<build>[\s\S]*?<\/build>/giu, "")
        .replace(/<profiles>[\s\S]*?<\/profiles>/giu, "");
      const ownArtifact = extractXmlTag(headerXml, "artifactId");
      if (ownArtifact) workspaceArtifacts.add(ownArtifact);
      const groupId =
        extractXmlTag(headerXml, "groupId") ??
        (parentBlock ? extractXmlTag(parentBlock, "groupId") : undefined);
      const version =
        extractXmlTag(headerXml, "version") ??
        (parentBlock ? extractXmlTag(parentBlock, "version") : undefined);
      collectXmlProperties(xml, props);
      records.push({ pom, xml, groupId, version, parentBlock });
    } catch {
      continue;
    }
  }

  const jars = new Set<string>();
  let hasMissingExternalDeps = false;

  for (const rec of records) {
    const resolveForPom = (raw: string | undefined) =>
      raw?.replace(/\$\{([A-Za-z0-9_.-]+)\}/gu, (full, key: string) => {
        if ((key === "project.groupId" || key === "pom.groupId") && rec.groupId) return rec.groupId;
        if ((key === "project.version" || key === "pom.version") && rec.version) return rec.version;
        return props.get(key) ?? full;
      });

    if (rec.parentBlock) {
      const pg = resolveForPom(extractXmlTag(rec.parentBlock, "groupId"));
      const pa = resolveForPom(extractXmlTag(rec.parentBlock, "artifactId"));
      const pv = resolveForPom(extractXmlTag(rec.parentBlock, "version"));
      if (pa && !workspaceArtifacts.has(pa)) {
        const relPath = extractXmlTag(rec.parentBlock, "relativePath");
        const localParent = relPath
          ? resolve(dirname(rec.pom), relPath.endsWith(".xml") ? relPath : join(relPath, "pom.xml"))
          : undefined;
        const hasLocal = localParent ? await isRegularFile(localParent) : false;
        const hasRepo =
          !hasLocal && localRepoDir && pg && pv
            ? await loadExternalParentChainProps(localRepoDir, pg, pa, pv, props)
            : false;
        if (!hasLocal && !hasRepo) hasMissingExternalDeps = true;
      }
    }

    const activeDepsXml = rec.xml
      .replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/giu, "")
      .replace(/<build>[\s\S]*?<\/build>/giu, "")
      .replace(/<reporting>[\s\S]*?<\/reporting>/giu, "")
      .replace(/<profiles>[\s\S]*?<\/profiles>/giu, "");
    const depRe = /<dependency>([\s\S]*?)<\/dependency>/giu;
    let m;
    while ((m = depRe.exec(activeDepsXml)) !== null) {
      const block = m[1]!;
      if (extractXmlTag(block, "optional")?.toLowerCase() === "true") continue;
      const g = resolveForPom(extractXmlTag(block, "groupId"));
      const a = resolveForPom(extractXmlTag(block, "artifactId"));
      const v = resolveForPom(extractXmlTag(block, "version"));
      const depType = resolveForPom(extractXmlTag(block, "type"))?.toLowerCase();
      if (!a || workspaceArtifacts.has(a)) continue;
      if (!localRepoDir || !g || g.includes("${") || a.includes("${")) {
        hasMissingExternalDeps = true;
        continue;
      }
      const ext: ".jar" | ".pom" = depType === "pom" ? ".pom" : ".jar";
      let resolvedFile: string | undefined;
      if (v && !v.includes("${")) {
        const exact = join(localRepoDir, ...g.split("."), a, v, `${a}-${v}${ext}`);
        if (await isRegularFile(exact)) resolvedFile = exact;
      } else {
        resolvedFile = await findLatestArtifactFile(localRepoDir, g, a, ext);
      }
      if (resolvedFile) {
        if (ext === ".jar" && jars.size < 256) jars.add(resolvedFile);
      } else {
        hasMissingExternalDeps = true;
      }
    }
  }
  return { jars: [...jars], hasMissingExternalDeps };
}
