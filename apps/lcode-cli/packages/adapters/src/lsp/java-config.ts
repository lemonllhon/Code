import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir, totalmem } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { envVariable, requireNonEmptyFile } from "./optional-runtime.js";
import {
  canImportMavenOffline,
  inspectJavaExternalDependencies,
  inspectSyntheticEclipseWorkspace,
  resolveEffectiveMavenRepo,
  writeSyntheticEclipseWorkspace,
} from "./java-eclipse-fallback.js";

const EIGHT_GIB = 8 * 1024 * 1024 * 1024;
const activeJavaDataDirs = new Set<string>();

function normalizeKey(filePath: string): string {
  const resolved = resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isProcessAlive(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

async function isDirectory(dirPath: string | undefined): Promise<string | undefined> {
  if (!dirPath || !isAbsolute(dirPath)) return undefined;
  try {
    const canonical = await realpath(dirPath);
    return (await stat(canonical)).isDirectory() ? canonical : undefined;
  } catch {
    return undefined;
  }
}

async function hasExplicitLocalRepository(settingsPath: string): Promise<boolean> {
  try {
    const raw = await readFile(settingsPath, "utf8");
    const stripped = raw.replace(/<!--[\s\S]*?-->/gu, "");
    return /<localRepository>\s*[^<\s][^<]*<\/localRepository>/iu.test(stripped);
  } catch {
    return false;
  }
}

async function discoverGlobalMavenSettings(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const candidates: string[] = [];
  for (const key of ["M2_HOME", "MAVEN_HOME"]) {
    const value = envVariable(env, key);
    if (value && isAbsolute(value)) {
      candidates.push(
        join(value, "conf", "settings.xml"),
        join(value, "mvn", "conf", "settings.xml"),
        join(value, "libexec", "conf", "settings.xml"),
      );
    }
  }
  const pathRaw = envVariable(env, "PATH") ?? "";
  const binNames = process.platform === "win32" ? ["mvn.cmd", "mvn.bat", "mvn"] : ["mvn"];
  for (const rawDir of pathRaw.split(delimiter)) {
    const dir = rawDir.trim();
    if (!dir || !isAbsolute(dir)) continue;
    for (const binName of binNames) {
      const binPath = join(dir, binName);
      try {
        const canonicalBin = await realpath(binPath);
        if ((await stat(canonicalBin)).isFile()) {
          const base = dirname(dirname(canonicalBin));
          candidates.push(
            join(base, "conf", "settings.xml"),
            join(base, "libexec", "conf", "settings.xml"),
          );
        }
      } catch {
        continue;
      }
    }
  }
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = normalizeKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const canonical = await realpath(candidate);
      await requireNonEmptyFile(canonical);
      return canonical;
    } catch {
      continue;
    }
  }
  return undefined;
}

export interface JavaMavenSettings {
  userSettings?: string;
  globalSettings?: string;
}

/**
 * 在保持 -Duser.home 沙箱隔离的前提下，只读探测用户真实的 Maven userSettings / globalSettings：
 * - 支持自定义 M2_HOME / MAVEN_HOME / PATH 中 Maven 3 & Maven 4 的 conf/settings.xml；
 * - 若用户未配置 ~/.m2/settings.xml 且全局配置未声明 <localRepository>，但本机存在默认 ~/.m2/repository，
 *   在独占临时目录内生成只读离线映射文件供 m2e 复用本地 JAR 缓存。
 */
export async function discoverJavaMavenSettings(
  env: NodeJS.ProcessEnv,
  scratchDir: string,
): Promise<JavaMavenSettings> {
  const realHome = await isDirectory(
    envVariable(env, "USERPROFILE") || envVariable(env, "HOME"),
  );
  const globalSettings = await discoverGlobalMavenSettings(env);
  let userSettings: string | undefined;
  if (realHome) {
    const candidate = join(realHome, ".m2", "settings.xml");
    try {
      const canonical = await realpath(candidate);
      await requireNonEmptyFile(canonical);
      userSettings = canonical;
    } catch {
      userSettings = undefined;
    }
    if (
      !userSettings &&
      !(globalSettings && (await hasExplicitLocalRepository(globalSettings)))
    ) {
      const defaultRepo = await isDirectory(join(realHome, ".m2", "repository"));
      if (defaultRepo) {
        const generated = join(scratchDir, "m2-settings.xml");
        await writeFile(
          generated,
          `<settings><localRepository>${escapeXml(defaultRepo)}</localRepository><offline>true</offline></settings>\n`,
          "utf8",
        );
        userSettings = generated;
      }
    }
  }
  return {
    ...(userSettings ? { userSettings } : {}),
    ...(globalSettings ? { globalSettings } : {}),
  };
}

export function buildJavaServerSettings(
  maven?: JavaMavenSettings,
  mavenImportEnabled = true,
) {
  return {
    java: {
      autobuild: { enabled: true },
      import: {
        gradle: { enabled: false, wrapper: { enabled: false }, offline: { enabled: true } },
        maven: { enabled: mavenImportEnabled, offline: { enabled: true } },
        exclusions: [
          "**/node_modules/**",
          "**/.metadata/**",
          "**/archetype-resources/**",
          "**/*-sources.jar",
          "**/*-javadoc.jar",
        ],
      },
      maven: { downloadSources: false, updateSnapshots: false },
      eclipse: { downloadSources: false },
      telemetry: { enabled: false },
      configuration: {
        updateBuildConfiguration: "automatic",
        maven: {
          defaultMojoExecutionAction: "ignore",
          notCoveredPluginExecutionSeverity: "ignore",
          ...(maven?.userSettings ? { userSettings: maven.userSettings } : {}),
          ...(maven?.globalSettings ? { globalSettings: maven.globalSettings } : {}),
        },
      },
    },
  };
}

async function pruneStaleJavaCacheSiblings(
  cacheRoot: string,
  rootPrefix: string,
  legacyName: string,
  keepName: string,
): Promise<void> {
  const entries = await readdir(cacheRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === keepName) continue;
    if (!entry.name.startsWith(`${rootPrefix}-`) && entry.name !== legacyName) continue;
    const siblingDir = join(cacheRoot, entry.name);
    const siblingDataKey = normalizeKey(join(siblingDir, "data"));
    if (activeJavaDataDirs.has(siblingDataKey)) continue;
    const lockPath = join(siblingDir, ".lcode.lock");
    const locked = await readFile(lockPath, "utf8")
      .then((raw) => isProcessAlive((JSON.parse(raw) as { pid?: unknown })?.pid))
      .catch(() => false);
    if (!locked) {
      await rm(siblingDir, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
    }
  }
}

async function acquirePersistentJavaDataDir(
  cacheRoot: string,
  serverRoot: string,
  configDir: string,
  modeTag: string,
): Promise<{ entryDir: string; dataDir: string; release: () => Promise<void> } | undefined> {
  const canonicalRoot = await realpath(serverRoot).catch(() => resolve(serverRoot));
  const fullHash = createHash("sha256")
    .update(JSON.stringify([normalizeKey(canonicalRoot), normalizeKey(configDir)]))
    .digest("hex");
  // 修复依据：按导入模式（m2e 与 synthetic:<jarSignature>）严格分区 -data 缓存目录，
  // 并在切换模式后清理已解锁的旧合成工程缓存，确保 Maven 依赖下载完成后自动触发原生 m2e 完整重导入。
  const rootPrefix = fullHash.slice(0, 16);
  const legacyName = fullHash.slice(0, 24);
  const entryName = `${rootPrefix}-${modeTag}`;
  const entryDir = join(cacheRoot, entryName);
  const dataDir = join(entryDir, "data");
  const lockKey = normalizeKey(dataDir);
  if (activeJavaDataDirs.has(lockKey)) return undefined;

  const token = randomUUID();
  const lockPath = join(entryDir, ".lcode.lock");
  const payload = JSON.stringify({ pid: process.pid, token });

  try {
    await mkdir(entryDir, { recursive: true });
    await pruneStaleJavaCacheSiblings(cacheRoot, rootPrefix, legacyName, entryName);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await writeFile(lockPath, payload, { flag: "wx" });
        activeJavaDataDirs.add(lockKey);
        await mkdir(dataDir, { recursive: true });
        return {
          entryDir,
          dataDir,
          release: async () => {
            activeJavaDataDirs.delete(lockKey);
            const current = await readFile(lockPath, "utf8")
              .then((raw) => JSON.parse(raw) as { token?: string })
              .catch(() => undefined);
            if (current?.token === token) {
              await rm(lockPath, { force: true }).catch(() => undefined);
            }
          },
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 0) return undefined;
        try {
          const existing = JSON.parse(await readFile(lockPath, "utf8")) as { pid?: unknown };
          if (isProcessAlive(existing?.pid)) return undefined;
          await rm(lockPath, { force: true });
        } catch {
          return undefined;
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function prepareJavaLaunch(params: {
  packsRoot: string;
  serverRoot: string;
  configDir: string;
  pluginsDir: string;
  launcherJar: string;
  env: NodeJS.ProcessEnv;
  totalMemoryBytes?: number;
}) {
  const rawCwd = await mkdtemp(join(tmpdir(), "lcode-lsp-"));
  const cwd = await realpath(rawCwd).catch(() => rawCwd);
  const cacheRoot = join(params.packsRoot, "java", ".cache");
  let persistent: Awaited<ReturnType<typeof acquirePersistentJavaDataDir>>;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await persistent?.release();
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    const realHome = await isDirectory(
      envVariable(params.env, "USERPROFILE") || envVariable(params.env, "HOME"),
    );
    const maven = await discoverJavaMavenSettings(params.env, cwd);
    const localRepoDir = await resolveEffectiveMavenRepo(maven, realHome);
    const useMavenImporter = await canImportMavenOffline(params.serverRoot, localRepoDir);
    const inspectedSynthetic = useMavenImporter
      ? undefined
      : await inspectSyntheticEclipseWorkspace({
          serverRoot: params.serverRoot,
          localRepoDir,
        });
    const m2eDeps = useMavenImporter
      ? await inspectJavaExternalDependencies(params.serverRoot, localRepoDir)
      : undefined;
    const modeTag = useMavenImporter
      ? "m2e"
      : `syn-${inspectedSynthetic?.jarSignature ?? "plain"}`;
    persistent = await acquirePersistentJavaDataDir(
      cacheRoot,
      params.serverRoot,
      params.configDir,
      modeTag,
    );
    const synthetic = inspectedSynthetic
      ? await writeSyntheticEclipseWorkspace(
          persistent ? join(persistent.entryDir, "project") : join(cwd, "project"),
          inspectedSynthetic,
        )
      : undefined;
    const workspaceIncomplete = Boolean(
      synthetic?.hasMissingExternalDeps || m2eDeps?.hasMissingExternalDeps,
    );
    const settings = buildJavaServerSettings(maven, useMavenImporter);
    const maxHeap = (params.totalMemoryBytes ?? totalmem()) >= EIGHT_GIB ? "-Xmx2G" : "-Xmx1024m";
    const dataDir = persistent?.dataDir ?? join(cwd, "data");
    return {
      cwd,
      ...(synthetic ? { workspaceFolderRoot: synthetic.projectDir } : {}),
      ...(workspaceIncomplete ? { workspaceIncomplete: true } : {}),
      settings,
      initializationOptions: {
        settings,
        extendedClientCapabilities: { shouldLanguageServerExitOnShutdown: true },
      },
      args: [
        "-Declipse.application=org.eclipse.jdt.ls.core.id1",
        "-Declipse.product=org.eclipse.jdt.ls.core.product",
        "-Dosgi.bundles.defaultStartLevel=4",
        `-Dosgi.sharedConfiguration.area=${params.configDir}`,
        "-Dosgi.sharedConfiguration.area.readOnly=true",
        "-Dosgi.configuration.cascaded=true",
        "-Djava.import.generatesMetadataFilesAtProjectRoot=false",
        "-Daether.enhancedLocalRepository.split=false",
        "-Dmaven.legacyLocalRepo=true",
        "-Dsun.zip.disableMemoryMapping=true",
        `-Duser.home=${cwd}`,
        `-Djava.io.tmpdir=${cwd}`,
        "-XX:+UseG1GC",
        maxHeap,
        "--add-modules=ALL-SYSTEM",
        "--add-opens=java.base/java.util=ALL-UNNAMED",
        "--add-opens=java.base/java.lang=ALL-UNNAMED",
        "-jar",
        join(params.pluginsDir, params.launcherJar),
        "-configuration",
        join(cwd, "configuration"),
        "-data",
        dataDir,
      ],
      environment: {
        HOME: cwd,
        USERPROFILE: cwd,
        APPDATA: cwd,
        LOCALAPPDATA: cwd,
        XDG_CACHE_HOME: cwd,
        DOTNET_CLI_HOME: cwd,
        TMPDIR: cwd,
        TEMP: cwd,
        TMP: cwd,
      },
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
