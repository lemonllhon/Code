import { createHash } from "node:crypto";
import { mkdir, opendir, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  canImportMavenOffline,
  collectCachedRepoJars,
  resolveEffectiveMavenRepo,
} from "./java-maven-inspect.js";

export { canImportMavenOffline, resolveEffectiveMavenRepo };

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

function isNestedDir(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return Boolean(rel) && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

export interface WorkspaceJavaScan {
  hasBuildManifest: boolean;
  hasGradle: boolean;
  sourceDirs: string[];
  pomPaths: string[];
  localJars: string[];
}

export async function scanJavaWorkspaceLayout(serverRoot: string): Promise<WorkspaceJavaScan> {
  const canonicalRoot = await realpath(serverRoot);
  const sourceCandidates: string[] = [];
  const pomPaths: string[] = [];
  const localJars: string[] = [];
  let rootHasJavaFiles = false;
  let hasBuildManifest = false;
  let hasGradle = false;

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
            if (nameLower !== "pom.xml") hasGradle = true;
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
        if (!entry.isDirectory() || SCAN_IGNORED_DIRS.has(nameLower)) continue;
        if (nameLower === "target") {
          const gen = join(full, "generated-sources", "annotations");
          if (
            await stat(gen).then(
              (s) => s.isDirectory(),
              () => false,
            )
          )
            sourceCandidates.push(gen);
          continue;
        }
        if (nameLower === "build") {
          const gen = join(full, "generated", "sources", "annotationProcessor", "java", "main");
          if (
            await stat(gen).then(
              (s) => s.isDirectory(),
              () => false,
            )
          )
            sourceCandidates.push(gen);
          continue;
        }
        subDirs.push(full);
      }
    } catch {
      continue;
    }

    const relNorm = relative(canonicalRoot, dir).replaceAll("\\", "/");
    if (/(?:^|\/)src\/(?:main|test|it)\/java$/u.test(relNorm) && sourceCandidates.length < 256) {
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
    if (
      await stat(plainSrc).then(
        (s) => s.isDirectory(),
        () => false,
      )
    ) {
      sourceCandidates.push(plainSrc);
    } else if (rootHasJavaFiles) {
      sourceCandidates.push(canonicalRoot);
    }
  }

  sourceCandidates.sort((a, b) => a.length - b.length || a.localeCompare(b));
  const pruned: string[] = [];
  for (const candidate of sourceCandidates) {
    // 生成目录和兜底 src 可能经过联接，stat 成功不代表可将其授权给 JDT。
    const dir = await realpath(candidate);
    if (dir !== canonicalRoot && !isNestedDir(canonicalRoot, dir)) {
      throw Object.assign(new Error("Java source directory outside project"), { code: "EACCES" });
    }
    if (!pruned.some((existing) => existing === dir || isNestedDir(existing, dir))) {
      pruned.push(dir);
    }
  }
  return { hasBuildManifest, hasGradle, sourceDirs: pruned, pomPaths, localJars };
}

export interface SyntheticEclipseInspection {
  hasGradle: boolean;
  sourceDirs: string[];
  allJars: string[];
  hasMissingExternalDeps: boolean;
  jarSignature: string;
}

export async function inspectJavaExternalDependencies(
  serverRoot: string,
  localRepoDir?: string,
): Promise<{ layout: WorkspaceJavaScan; repoJars: string[]; hasMissingExternalDeps: boolean }> {
  const layout = await scanJavaWorkspaceLayout(serverRoot);
  const { jars: repoJars, hasMissingExternalDeps } = await collectCachedRepoJars(
    layout.pomPaths,
    localRepoDir,
  );
  return { layout, repoJars, hasMissingExternalDeps };
}

export async function inspectSyntheticEclipseWorkspace(params: {
  serverRoot: string;
  localRepoDir?: string;
}): Promise<SyntheticEclipseInspection | undefined> {
  const { layout, repoJars, hasMissingExternalDeps } = await inspectJavaExternalDependencies(
    params.serverRoot,
    params.localRepoDir,
  );
  if ((!layout.hasBuildManifest && layout.sourceDirs.length <= 1) || layout.sourceDirs.length === 0)
    return undefined;
  const allJars = [...new Set([...layout.localJars, ...repoJars])].sort();
  const jarSignature = createHash("sha256")
    .update(JSON.stringify(allJars))
    .digest("hex")
    .slice(0, 8);
  return {
    sourceDirs: layout.sourceDirs,
    allJars,
    hasMissingExternalDeps,
    jarSignature,
    hasGradle: layout.hasGradle,
  };
}

export async function writeSyntheticEclipseWorkspace(
  projectDir: string,
  inspected: SyntheticEclipseInspection,
): Promise<{ projectDir: string; hasMissingExternalDeps: boolean }> {
  await mkdir(projectDir, { recursive: true });
  const linksXml = inspected.sourceDirs
    .map(
      (dir, i) =>
        `    <link><name>src_${i}</name><type>2</type><locationURI>${escapeXml(pathToFileURL(dir).href)}</locationURI></link>`,
    )
    .join("\n");
  const projectXml = `<?xml version="1.0" encoding="UTF-8"?>\n<projectDescription>\n  <name>lcode-java-workspace</name>\n  <comment></comment>\n  <projects></projects>\n  <buildSpec>\n    <buildCommand><name>org.eclipse.jdt.core.javabuilder</name><arguments></arguments></buildCommand>\n  </buildSpec>\n  <natures><nature>org.eclipse.jdt.core.javanature</nature></natures>\n  <linkedResources>\n${linksXml}\n  </linkedResources>\n</projectDescription>\n`;
  const srcEntries = inspected.sourceDirs.map(
    (_, i) => `  <classpathentry kind="src" path="src_${i}"/>`,
  );
  const libEntries = inspected.allJars.map(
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
    writeFile(join(projectDir, ".project"), projectXml, "utf8"),
    writeFile(join(projectDir, ".classpath"), classpathXml, "utf8"),
  ]);
  return { projectDir, hasMissingExternalDeps: inspected.hasMissingExternalDeps };
}

export async function prepareSyntheticEclipseWorkspace(params: {
  serverRoot: string;
  projectDir: string;
  localRepoDir?: string;
}): Promise<{ projectDir: string; hasMissingExternalDeps: boolean } | undefined> {
  const inspected = await inspectSyntheticEclipseWorkspace(params);
  return inspected ? writeSyntheticEclipseWorkspace(params.projectDir, inspected) : undefined;
}
