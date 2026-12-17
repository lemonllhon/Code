import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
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

function normalizeKey(filePath: string): string {
  const resolved = resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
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
  const pathDirs = pathRaw
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry && isAbsolute(entry));
  const binNames = process.platform === "win32" ? ["mvn.cmd", "mvn.bat", "mvn"] : ["mvn"];
  for (const dir of pathDirs) {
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
  if (pathDirs.length > 0) {
    if (process.platform === "darwin") {
      candidates.push(
        "/opt/homebrew/opt/maven/libexec/conf/settings.xml",
        "/usr/local/opt/maven/libexec/conf/settings.xml",
      );
    } else if (process.platform === "linux") {
      // Fedora/RHEL/Arch 上 /usr/bin/mvn 为 shell 包装脚本，需补充发行版标准 Maven 配置路径。
      candidates.push(
        "/usr/share/maven/conf/settings.xml",
        "/etc/maven/settings.xml",
        "/opt/maven/conf/settings.xml",
      );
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
  const realHome = await isDirectory(envVariable(env, "USERPROFILE") || envVariable(env, "HOME"));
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
    if (!userSettings && !(globalSettings && (await hasExplicitLocalRepository(globalSettings)))) {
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

export function buildJavaServerSettings(maven?: JavaMavenSettings, mavenImportEnabled = true) {
  return {
    java: {
      autobuild: { enabled: true },
      // JDT LS 可声明签名能力但默认返回空列表，初始化和工程更新均需显式启用。
      signatureHelp: { enabled: true },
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

// 读取旧 PID 后再删除锁会误删新持有者的锁。抢占失败只回退，清理旧索引也须先独占。
async function lockJavaEntry(entryDir: string) {
  const path = join(entryDir, ".lcode.lock");
  const payload = JSON.stringify({ pid: process.pid, token: randomUUID() });
  await writeFile(path, payload, { flag: "wx" });
  return async () => {
    const current = await readFile(path, "utf8").catch(() => undefined);
    if (current === payload) await rm(path, { force: true }).catch(() => undefined);
  };
}

async function pruneStaleJavaCacheSiblings(
  cacheRoot: string,
  rootPrefix: string,
  keepName: string,
): Promise<void> {
  const entries = await readdir(cacheRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === keepName || !entry.name.startsWith(rootPrefix + "-"))
      continue;
    const siblingDir = join(cacheRoot, entry.name);
    const release = await lockJavaEntry(siblingDir).catch(() => undefined);
    if (!release) continue;
    // 先原子移走持锁目录，避免递归删除期间另一进程在同一路径创建新索引。
    const retired = join(cacheRoot, ".retired-" + randomUUID());
    try {
      await rename(siblingDir, retired);
    } catch {
      await release();
      continue;
    }
    await rm(retired, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
  }
}

async function acquirePersistentJavaDataDir(
  cacheRoot: string,
  serverRoot: string,
  configDir: string,
  modeTag: string,
  workspaceKey: string,
  remoteSessionId?: string,
): Promise<{ entryDir: string; dataDir: string; release: () => Promise<void> } | undefined> {
  const canonicalRoot = await realpath(serverRoot);
  const rootPrefix = createHash("sha256")
    .update(
      JSON.stringify([
        normalizeKey(canonicalRoot),
        normalizeKey(configDir),
        workspaceKey,
        remoteSessionId,
      ]),
    )
    .digest("hex")
    .slice(0, 24);
  const entryName = `${rootPrefix}-${modeTag}`;
  const entryDir = join(cacheRoot, entryName);
  const dataDir = join(entryDir, "data");
  let release: (() => Promise<void>) | undefined;
  try {
    await mkdir(entryDir, { recursive: true });
    release = await lockJavaEntry(entryDir);
    await mkdir(dataDir, { recursive: true });
    await pruneStaleJavaCacheSiblings(cacheRoot, rootPrefix, entryName);
    return { entryDir, dataDir, release };
  } catch {
    await release?.();
    return undefined;
  }
}

export async function prepareJavaLaunch(params: {
  workspaceKey?: string;
  remoteSessionId?: string | undefined;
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
    const modeTag = useMavenImporter ? "m2e" : `syn-${inspectedSynthetic?.jarSignature ?? "plain"}`;
    persistent = await acquirePersistentJavaDataDir(
      cacheRoot,
      params.serverRoot,
      params.configDir,
      modeTag,
      params.workspaceKey ?? params.serverRoot,
      params.remoteSessionId,
    );
    const synthetic = inspectedSynthetic
      ? await writeSyntheticEclipseWorkspace(
          persistent ? join(persistent.entryDir, "project") : join(cwd, "project"),
          inspectedSynthetic,
        )
      : undefined;
    const workspaceIncomplete = Boolean(
      // 合成工程只收集源码和本地 JAR，Gradle 导入已关闭，不能把局部命中当完整类路径。
      inspectedSynthetic?.hasGradle ||
      synthetic?.hasMissingExternalDeps ||
      m2eDeps?.hasMissingExternalDeps,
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
