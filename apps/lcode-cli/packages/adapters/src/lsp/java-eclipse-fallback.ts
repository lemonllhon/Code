import { lstat, mkdir, opendir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { JavaMavenSettings } from "./java-config.js";

const SCAN_IGNORED_DIRS = new Set(
  ".git,node_modules,.lcode,.idea,.settings,.gradle,.mvn,dist,out,bin".split(","),
);
const escapeXml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
const stripXmlComments = (xml: string) => xml.replace(/<!--[\s\S]*?-->/gu, "");
const extractXmlTag = (xml: string, tag: string) =>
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
    const info = await stat(candidate);
    return info.isDirectory() ? candidate : undefined;
  } catch {
    return undefined;
  }
}

async function directoryHasJar(dirPath: string): Promise<boolean> {
  try {
    const versions = await opendir(dirPath);
    for await (const verEntry of versions) {
      if (!verEntry.isDirectory()) continue;
      const files = await opendir(join(dirPath, verEntry.name));
      for await (const f of files) {
        if (f.isFile() && f.name.toLowerCase().endsWith(".jar")) {
          await files.close().catch(() => {});
          await versions.close().catch(() => {});
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await lstat(filePath)).isFile();
  } catch {
    return false;
  }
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
    directoryHasJar(join(pluginsBase, "maven-resources-plugin")),
    directoryHasJar(join(pluginsBase, "maven-compiler-plugin")),
  ]);
  if (!hasResources || !hasCompiler) return false;

  try {
    const xml = stripXmlComments(await readFile(rootPom, "utf8"));
    const parentMatch = /<parent>([\s\S]*?)<\/parent>/iu.exec(xml);
    if (parentMatch) {
      const parentXml = parentMatch[1]!;
      const relPath = extractXmlTag(parentXml, "relativePath");
      if (relPath) {
        const localParent = resolve(
          serverRoot,
          relPath.endsWith(".xml") ? relPath : join(relPath, "pom.xml"),
        );
        if (await isRegularFile(localParent)) return true;
      }
      const g = extractXmlTag(parentXml, "groupId");
      const a = extractXmlTag(parentXml, "artifactId");
      const v = extractXmlTag(parentXml, "version");
      if (!g || !a || !v || v.includes("${")) return false;
      const parentPomInRepo = join(localRepoDir, ...g.split("."), a, v, `${a}-${v}.pom`);
      if (!(await isRegularFile(parentPomInRepo))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isNestedDir(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return Boolean(rel) && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

interface WorkspaceJavaScan {
  hasBuildManifest: boolean;
  sourceDirs: string[];
  pomPaths: string[];
  localJars: string[];
}

async function scanJavaWorkspaceLayout(serverRoot: string): Promise<WorkspaceJavaScan> {
  const canonicalRoot = await realpath(serverRoot).catch(() => resolve(serverRoot));
  const sourceCandidates: string[] = [];
  const pomPaths: string[] = [];
  const localJars: string[] = [];
  let rootHasJavaFiles = false;
  let hasBuildManifest = false;

  const queue: Array<{ dir: string; depth: number }> = [{ dir: canonicalRoot, depth: 0 }];
  let visitedDirs = 0;

  while (queue.length > 0 && visitedDirs < 512) {
    const { dir, depth } = queue.shift()!;
    visitedDirs++;
    let handle;
    try {
      handle = await opendir(dir);
    } catch {
      continue;
    }
    const subDirs: string[] = [];
    try {
      for await (const entry of handle) {
        const nameLower = entry.name.toLowerCase();
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isFile()) {
          if (
            nameLower === "pom.xml" ||
            nameLower === "build.gradle" ||
            nameLower === "build.gradle.kts" ||
            nameLower === "settings.gradle" ||
            nameLower === "settings.gradle.kts"
          ) {
            hasBuildManifest = true;
            if (nameLower === "pom.xml" && pomPaths.length < 128) pomPaths.push(full);
          } else if (dir === canonicalRoot && nameLower.endsWith(".java")) {
            rootHasJavaFiles = true;
          } else if (
            nameLower.endsWith(".jar") &&
            localJars.length < 128 &&
            /(?:^|[/\\])libs?$/iu.test(dir)
          ) {
            localJars.push(full);
          }
          continue;
        }
        if (!entry.isDirectory()) continue;
        if (SCAN_IGNORED_DIRS.has(nameLower)) continue;
        if (nameLower === "target") {
          const gen = join(full, "generated-sources", "annotations");
          if (await stat(gen).then((s) => s.isDirectory(), () => false)) sourceCandidates.push(gen);
          continue;
        }
        if (nameLower === "build") {
          const gen = join(full, "generated", "sources", "annotationProcessor", "java", "main");
          if (await stat(gen).then((s) => s.isDirectory(), () => false)) sourceCandidates.push(gen);
          continue;
        }
        subDirs.push(full);
      }
    } catch {
      continue;
    }

    const relNorm = relative(canonicalRoot, dir).replaceAll("\\", "/");
    if (
      /(?:^|\/)src\/(?:main|test|it)\/java$/u.test(relNorm) &&
      sourceCandidates.length < 256
    ) {
      sourceCandidates.push(dir);
      continue;
    }

    if (depth < 6) {
      subDirs.sort((a, b) => a.localeCompare(b));
      for (const child of subDirs) queue.push({ dir: child, depth: depth + 1 });
    }
  }

  if (sourceCandidates.length === 0) {
    const plainSrc = join(canonicalRoot, "src");
    if (await stat(plainSrc).then((s) => s.isDirectory(), () => false)) {
      sourceCandidates.push(plainSrc);
    } else if (rootHasJavaFiles) {
      sourceCandidates.push(canonicalRoot);
    }
  }

  sourceCandidates.sort((a, b) => a.length - b.length || a.localeCompare(b));
  const pruned: string[] = [];
  for (const dir of sourceCandidates) {
    if (!pruned.some((existing) => existing === dir || isNestedDir(existing, dir))) {
      pruned.push(dir);
    }
  }

  return { hasBuildManifest, sourceDirs: pruned, pomPaths, localJars };
}

async function findLatestArtifactJar(
  localRepoDir: string,
  groupId: string,
  artifactId: string,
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
      const candidate = join(artifactDir, ver, `${artifactId}-${ver}.jar`);
      if (await isRegularFile(candidate)) return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function collectCachedRepoJars(
  pomPaths: readonly string[],
  localRepoDir: string | undefined,
): Promise<{ jars: string[]; hasMissingExternalDeps: boolean }> {
  if (pomPaths.length === 0) return { jars: [], hasMissingExternalDeps: false };
  const props = new Map<string, string>();
  const workspaceArtifacts = new Set<string>();
  const rawXmls: string[] = [];

  for (const pom of pomPaths) {
    try {
      const xml = stripXmlComments(await readFile(pom, "utf8"));
      rawXmls.push(xml);
      const withoutParent = xml.replace(/<parent>[\s\S]*?<\/parent>/giu, "");
      const withoutDeps = withoutParent
        .replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/giu, "")
        .replace(/<dependencies>[\s\S]*?<\/dependencies>/giu, "")
        .replace(/<build>[\s\S]*?<\/build>/giu, "");
      const ownArtifact = extractXmlTag(withoutDeps, "artifactId");
      if (ownArtifact) workspaceArtifacts.add(ownArtifact);
      const propsBlock = /<properties>([\s\S]*?)<\/properties>/iu.exec(xml)?.[1];
      if (propsBlock) {
        const tagRe = /<([A-Za-z0-9_.-]+)>\s*([^<\s][^<]*?)\s*<\/\1>/gu;
        let m;
        while ((m = tagRe.exec(propsBlock)) !== null) {
          if (!props.has(m[1]!)) props.set(m[1]!, m[2]!.trim());
        }
      }
    } catch {
      continue;
    }
  }

  const resolveVal = (v: string | undefined) =>
    v?.replace(/\$\{([A-Za-z0-9_.-]+)\}/gu, (_, k: string) => props.get(k) ?? "");
  const jars = new Set<string>();
  let hasMissingExternalDeps = false;

  for (const xml of rawXmls) {
    const directXml = xml.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/giu, "");
    const depRe = /<dependency>([\s\S]*?)<\/dependency>/giu;
    let m;
    while ((m = depRe.exec(directXml)) !== null) {
      const block = m[1]!;
      const g = resolveVal(extractXmlTag(block, "groupId"));
      const a = resolveVal(extractXmlTag(block, "artifactId"));
      const v = resolveVal(extractXmlTag(block, "version"));
      if (!a || workspaceArtifacts.has(a)) continue;
      if (!localRepoDir || !g || g.includes("$") || a.includes("$")) {
        hasMissingExternalDeps = true;
        continue;
      }
      let jarPath: string | undefined;
      if (v && !v.includes("$")) {
        const exact = join(localRepoDir, ...g.split("."), a, v, `${a}-${v}.jar`);
        if (await isRegularFile(exact)) jarPath = exact;
      } else if (!v) {
        jarPath = await findLatestArtifactJar(localRepoDir, g, a);
      }
      if (jarPath) {
        if (jars.size < 256) jars.add(jarPath);
      } else {
        hasMissingExternalDeps = true;
      }
    }
  }
  return { jars: [...jars], hasMissingExternalDeps };
}

export async function prepareSyntheticEclipseWorkspace(params: {
  serverRoot: string;
  projectDir: string;
  localRepoDir?: string;
}): Promise<{ projectDir: string; hasMissingExternalDeps: boolean } | undefined> {
  const layout = await scanJavaWorkspaceLayout(params.serverRoot);
  if (!layout.hasBuildManifest && layout.sourceDirs.length <= 1) return undefined;
  if (layout.sourceDirs.length === 0) return undefined;

  const { jars: repoJars, hasMissingExternalDeps } = await collectCachedRepoJars(
    layout.pomPaths,
    params.localRepoDir,
  );
  const allJars = [...new Set([...layout.localJars, ...repoJars])];

  await mkdir(params.projectDir, { recursive: true });
  const linksXml = layout.sourceDirs
    .map((dir, index) => {
      const uri = escapeXml(pathToFileURL(dir).href);
      return `    <link><name>src_${index}</name><type>2</type><locationURI>${uri}</locationURI></link>`;
    })
    .join("\n");

  const projectXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<projectDescription>",
    "  <name>lcode-java-workspace</name>",
    "  <comment></comment>",
    "  <projects></projects>",
    "  <buildSpec>",
    "    <buildCommand><name>org.eclipse.jdt.core.javabuilder</name><arguments></arguments></buildCommand>",
    "  </buildSpec>",
    "  <natures><nature>org.eclipse.jdt.core.javanature</nature></natures>",
    "  <linkedResources>",
    linksXml,
    "  </linkedResources>",
    "</projectDescription>",
    "",
  ].join("\n");

  const srcEntries = layout.sourceDirs.map(
    (_, index) => `  <classpathentry kind="src" path="src_${index}"/>`,
  );
  const libEntries = allJars.map(
    (jar) => `  <classpathentry kind="lib" path="${escapeXml(jar.replaceAll("\\", "/"))}"/>`,
  );
  const classpathXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<classpath>",
    '  <classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER"/>',
    ...srcEntries,
    ...libEntries,
    '  <classpathentry kind="output" path="bin"/>',
    "</classpath>",
    "",
  ].join("\n");

  await Promise.all([
    writeFile(join(params.projectDir, ".project"), projectXml, "utf8"),
    writeFile(join(params.projectDir, ".classpath"), classpathXml, "utf8"),
  ]);
  return { projectDir: params.projectDir, hasMissingExternalDeps };
}
