import { lstat, opendir, readFile, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { isOutsideWorkspace, readEnvVar } from "./lspMavenRuntime.js";

const stripXmlComments = (xml: string) => xml.replace(/<!--[\s\S]*?-->/gu, "");
const extractXmlTag = (xml: string, tag: string) =>
  new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`, "iu").exec(xml)?.[1]?.trim() || undefined;

export const SKIP_DIRS = new Set([
  "target",
  "vendor",
  "node_modules",
  "build",
  "dist",
  "out",
  "obj",
  "deps",
  "third_party",
  "third-party",
  "coverage",
  "__pycache__",
]);

async function safeExternalPath(
  root: string,
  candidate: string | undefined,
): Promise<string | undefined> {
  if (!candidate || !isAbsolute(candidate) || !isOutsideWorkspace(root, candidate))
    return undefined;
  if (process.platform === "win32" && candidate[1] !== ":") return undefined;
  try {
    const resolved = await realpath(candidate);
    return isOutsideWorkspace(root, resolved) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await lstat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function readLocalRepoTag(settingsFile: string | undefined): Promise<string | undefined> {
  if (!settingsFile) return undefined;
  try {
    const raw = extractXmlTag(
      stripXmlComments(await readFile(settingsFile, "utf8")),
      "localRepository",
    );
    return raw && !raw.includes("${") && isAbsolute(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

export interface MavenSettingsPaths {
  userSettings?: string;
  globalSettings?: string;
  localRepoDir: string;
}

export async function discoverMavenSettingsAndRepo(
  root: string,
  env: NodeJS.ProcessEnv,
  systemMavenHome?: string,
): Promise<MavenSettingsPaths | undefined> {
  const home = await safeExternalPath(
    root,
    readEnvVar(env, "USERPROFILE") || readEnvVar(env, "HOME"),
  );
  const globalCandidates: string[] = [];
  if (systemMavenHome) globalCandidates.push(join(systemMavenHome, "conf", "settings.xml"));
  for (const key of ["M2_HOME", "MAVEN_HOME"]) {
    const v = readEnvVar(env, key);
    if (v && isAbsolute(v)) {
      globalCandidates.push(
        join(v, "conf", "settings.xml"),
        join(v, "mvn", "conf", "settings.xml"),
      );
    }
  }
  const binNames = process.platform === "win32" ? ["mvn.cmd", "mvn.bat", "mvn"] : ["mvn"];
  for (const dir of (readEnvVar(env, "PATH") ?? "").split(delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed || !isAbsolute(trimmed)) continue;
    for (const bin of binNames) {
      const resolvedBin = await safeExternalPath(root, join(trimmed, bin));
      if (resolvedBin)
        globalCandidates.push(join(dirname(dirname(resolvedBin)), "conf", "settings.xml"));
    }
  }
  let globalSettings: string | undefined;
  for (const candidate of globalCandidates) {
    const resolved = await safeExternalPath(root, candidate);
    if (
      resolved &&
      (await stat(resolved).then(
        (s) => s.isFile() && s.size > 0,
        () => false,
      ))
    ) {
      globalSettings = resolved;
      break;
    }
  }
  let userSettings: string | undefined;
  if (home) {
    const candidate = await safeExternalPath(root, join(home, ".m2", "settings.xml"));
    if (
      candidate &&
      (await stat(candidate).then(
        (s) => s.isFile() && s.size > 0,
        () => false,
      ))
    ) {
      userSettings = candidate;
    }
  }
  const localRepoCandidate =
    (await readLocalRepoTag(userSettings)) ??
    (await readLocalRepoTag(globalSettings)) ??
    (home ? join(home, ".m2", "repository") : undefined);
  if (!localRepoCandidate || !isOutsideWorkspace(root, localRepoCandidate)) return undefined;
  return {
    ...(userSettings ? { userSettings } : {}),
    ...(globalSettings ? { globalSettings } : {}),
    localRepoDir: localRepoCandidate,
  };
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

export async function hasCachedLifecyclePlugins(localRepoDir: string): Promise<boolean> {
  const pluginsBase = join(localRepoDir, "org", "apache", "maven", "plugins");
  const [hasResources, hasCompiler] = await Promise.all([
    directoryHasExtension(join(pluginsBase, "maven-resources-plugin"), ".jar"),
    directoryHasExtension(join(pluginsBase, "maven-compiler-plugin"), ".jar"),
  ]);
  return hasResources && hasCompiler;
}

export async function hasCachedDependencyPlugin381(localRepoDir: string): Promise<boolean> {
  return isRegularFile(
    join(
      localRepoDir,
      "org",
      "apache",
      "maven",
      "plugins",
      "maven-dependency-plugin",
      "3.8.1",
      "maven-dependency-plugin-3.8.1.jar",
    ),
  );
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

async function verifyParentChainInRepo(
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
      return false;
    }
  }
  return true;
}

export async function collectRegularReactorPoms(
  reactorDir: string,
  maxDepth = 4,
  signal?: AbortSignal,
): Promise<string[]> {
  const poms: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: reactorDir, depth: 0 }];
  let visited = 0;
  while (queue.length > 0 && visited < 256 && poms.length < 128) {
    if (signal?.aborted) break;
    const { dir, depth } = queue.shift()!;
    visited++;
    let handle;
    try {
      if ((await realpath(dir)) !== dir) continue;
      handle = await opendir(dir);
    } catch {
      continue;
    }
    const subDirs: string[] = [];
    try {
      for await (const entry of handle) {
        if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
        const lower = entry.name.toLowerCase();
        const full = join(dir, entry.name);
        if (entry.isFile() && lower === "pom.xml") {
          const info = await lstat(full).catch(() => undefined);
          if (
            info?.isFile() &&
            info.nlink === 1 &&
            (await realpath(full).catch(() => "")) === full
          ) {
            poms.push(full);
          }
        } else if (entry.isDirectory() && depth < maxDepth && !SKIP_DIRS.has(lower)) {
          subDirs.push(full);
        }
      }
    } catch {
      continue;
    }
    subDirs.sort();
    for (const child of subDirs) queue.push({ dir: child, depth: depth + 1 });
  }
  return poms;
}

export async function isMavenReactorOfflineReady(
  pomPaths: readonly string[],
  localRepoDir: string | undefined,
): Promise<boolean> {
  if (pomPaths.length === 0) return true;
  if (!localRepoDir || !(await hasCachedLifecyclePlugins(localRepoDir))) return false;

  const props = new Map<string, string>();
  const workspaceArtifacts = new Set<string>();
  const parsed: Array<{
    pom: string;
    xml: string;
    groupId?: string;
    version?: string;
    parentBlock?: string;
  }> = [];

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
      parsed.push({ pom, xml, groupId, version, parentBlock });
    } catch {
      return false;
    }
  }

  for (const rec of parsed) {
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
        if (
          !hasLocal &&
          !(pg && pv && (await verifyParentChainInRepo(localRepoDir, pg, pa, pv, props)))
        ) {
          return false;
        }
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
      if (!g || g.includes("${") || a.includes("${")) return false;
      const ext = depType === "pom" ? ".pom" : ".jar";
      if (v && !v.includes("${")) {
        const exact = join(localRepoDir, ...g.split("."), a, v, `${a}-${v}${ext}`);
        if (!(await isRegularFile(exact))) return false;
      } else {
        const artifactDir = join(localRepoDir, ...g.split("."), a);
        if (!(await directoryHasExtension(artifactDir, ext))) return false;
      }
    }
  }
  return true;
}

export async function inspectMavenWorkspaceMissingDeps(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const poms = await collectRegularReactorPoms(root, 4);
  if (poms.length === 0) return false;
  const settings = await discoverMavenSettingsAndRepo(root, env);
  return !(await isMavenReactorOfflineReady(poms, settings?.localRepoDir));
}
