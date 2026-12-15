import { type ChildProcess, spawn } from "node:child_process";
import { lstat, mkdtemp, opendir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import {
  shouldSpawnInDetachedProcessGroup,
  terminateProcessTreeAndWait,
} from "#src/foundation/process/processTreeTerminator.js";
import {
  collectRegularReactorPoms,
  discoverMavenSettingsAndRepo,
  hasCachedDependencyPlugin381,
  hasCachedLifecyclePlugins,
  inspectMavenWorkspaceMissingDeps,
  inspectMavenWorkspaceStatus,
  isMavenReactorOfflineReady,
  SKIP_DIRS,
} from "./lspMavenInspect.js";
import {
  hasJavaLspRuntime,
  isOutsideWorkspace,
  prepareBundledM2eLauncher,
  readEnvVar,
  resolveExternalJdk21,
  resolveSystemMavenLauncher,
  type MavenClassworldsLauncher,
} from "./lspMavenRuntime.js";
import { prepareSafeMavenInputs } from "./lspMavenSafety.js";

export { hasJavaLspRuntime, inspectMavenWorkspaceMissingDeps, inspectMavenWorkspaceStatus };

const manifestLimit = 32;
const maxManifestDepth = 3;
const maxInspectedEntries = 512;
const DEPENDENCY_PLUGIN_GO_OFFLINE =
  "org.apache.maven.plugins:maven-dependency-plugin:3.8.1:go-offline";
const DEPENDENCY_PLUGIN_GET = "org.apache.maven.plugins:maven-dependency-plugin:3.8.1:get";
const M2E_CORE_PLUGINS = [
  "org.apache.maven.plugins:maven-resources-plugin:3.3.1:jar",
  "org.apache.maven.plugins:maven-compiler-plugin:3.13.0:jar",
];

function isValidFolderSegment(name: string): boolean {
  return (
    Boolean(name) &&
    !name.startsWith(".") &&
    !SKIP_DIRS.has(name.toLowerCase()) &&
    !/[\u005c:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[. ]$/u.test(name)
  );
}

export async function mavenManifestPath(
  root: string,
  manifest: string,
): Promise<string | undefined> {
  if (typeof manifest !== "string" || manifest.length > 268) return undefined;
  const parts = manifest.split("/");
  const fileName = parts.pop();
  if (fileName !== "pom.xml" || parts.length > maxManifestDepth) return undefined;
  if (!parts.every(isValidFolderSegment)) return undefined;
  const file = join(root, manifest);
  try {
    let dir = root;
    if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir) return undefined;
    for (const part of parts) {
      dir = join(dir, part);
      if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir) return undefined;
    }
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1 || (await realpath(file)) !== file) return undefined;
    return file;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export async function listMavenManifests(
  root: string,
  onError?: (error: unknown) => void,
  signal?: AbortSignal,
): Promise<string[]> {
  const result: string[] = [];
  let inspected = 0;
  function report(error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    if (!onError) throw error;
    onError(error);
  }
  if (signal?.aborted) return result;
  try {
    if ((await realpath(root)) !== root) return result;
  } catch (error) {
    report(error);
    return result;
  }
  if (signal?.aborted) return result;
  try {
    if (await mavenManifestPath(root, "pom.xml")) {
      // 根级存在聚合/顶层 pom.xml 时由单次 Maven reactor 统一解析全仓模块，不再逐个子模块重复拉起 JVM。
      return ["pom.xml"];
    }
  } catch (error) {
    report(error);
  }

  const queue: Array<{ rel: string; depth: number }> = [{ rel: "", depth: 0 }];
  for (const current of queue) {
    if (signal?.aborted || result.length >= manifestLimit || inspected >= maxInspectedEntries) {
      break;
    }
    const abs = current.rel ? join(root, current.rel) : root;
    const entries: string[] = [];
    try {
      for await (const entry of await opendir(abs)) {
        if (signal?.aborted || ++inspected > maxInspectedEntries) break;
        if (!entry.isDirectory() || !isValidFolderSegment(entry.name)) continue;
        entries.push(entry.name);
      }
    } catch (error) {
      report(error);
    }
    entries.sort();
    for (const name of entries) {
      if (signal?.aborted || result.length >= manifestLimit) break;
      const relDir = current.rel ? `${current.rel}/${name}` : name;
      const nextDepth = current.depth + 1;
      const manifest = `${relDir}/pom.xml`;
      try {
        if (await mavenManifestPath(root, manifest)) {
          result.push(manifest);
          continue;
        }
        if (nextDepth < maxManifestDepth) {
          const absDir = join(root, relDir);
          if ((await realpath(absDir)) === absDir) {
            queue.push({ rel: relDir, depth: nextDepth });
          }
        }
      } catch (error) {
        report(error);
      }
    }
  }
  return result;
}

export async function mavenProjectVersion(root: string, manifest: string, signal?: AbortSignal) {
  if (signal?.aborted) return undefined;
  const file = await mavenManifestPath(root, manifest);
  if (!file || signal?.aborted) return undefined;
  const reactorPoms = await collectRegularReactorPoms(dirname(file), 4, signal);
  const allPoms = [...new Set([file, ...reactorPoms])].sort();
  const stamps = await Promise.all(
    allPoms.map(async (pomPath) => {
      const s = await lstat(pomPath, { bigint: true });
      const rel = relative(root, pomPath).replaceAll("\\", "/");
      return `${rel}:${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    }),
  );
  return { kind: "maven" as const, manifest, file, stamps: stamps.join("|") };
}

export type MavenRunResult = "ok" | "failed" | "aborted";

async function buildSanitizedEnv(
  root: string,
  source: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<NodeJS.ProcessEnv | undefined> {
  const paths = new Set<string>();
  for (const entry of (readEnvVar(source, "PATH") ?? "").split(delimiter)) {
    if (signal?.aborted) return undefined;
    if (!isAbsolute(entry) || !isOutsideWorkspace(root, entry)) continue;
    if (process.platform === "win32" && entry[1] !== ":") continue;
    const dir = await realpath(entry).catch(() => undefined);
    if (!dir || !isOutsideWorkspace(root, dir) || dir.includes(delimiter)) continue;
    if (
      await stat(dir).then(
        (s) => s.isDirectory(),
        () => false,
      )
    )
      paths.add(dir);
  }
  const env: NodeJS.ProcessEnv = {
    PATH: [...paths].join(delimiter),
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "Never",
    SSH_ASKPASS_REQUIRE: "never",
    NoDefaultCurrentDirectoryInExePath: "1",
  };
  for (const key of [
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "APPDATA",
    "LOCALAPPDATA",
  ]) {
    const value = readEnvVar(source, key);
    if (value && isAbsolute(value) && isOutsideWorkspace(root, value)) env[key] = value;
  }
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR"]) {
    const value = readEnvVar(source, key);
    if (value) env[key] = value;
  }
  return env;
}

function spawnMavenProcess(params: {
  javaCommand: string;
  launcher: MavenClassworldsLauncher;
  env: NodeJS.ProcessEnv;
  localRepoDir: string;
  userSettings?: string;
  globalSettings?: string;
  isolatedCwd: string;
  mavenArgs: string[];
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<MavenRunResult> {
  return new Promise<MavenRunResult>((resolve) => {
    const { signal, timeoutMs, isolatedCwd, launcher } = params;
    if (signal?.aborted) return resolve("aborted");
    const detached = shouldSpawnInDetachedProcessGroup();
    const started = Date.now();
    const args = [
      "--enable-native-access=ALL-UNNAMED",
      `-Dclassworlds.conf=${launcher.m2Conf}`,
      `-Dmaven.home=${launcher.mavenHome}`,
      ...launcher.jvmSystemProps,
      `-Dmaven.multiModuleProjectDirectory=${isolatedCwd}`,
      `-Duser.dir=${isolatedCwd}`,
      "-Daether.enhancedLocalRepository.split=false",
      "-Dmaven.legacyLocalRepo=true",
      `-Dmaven.repo.local=${params.localRepoDir}`,
      "-Djava.awt.headless=true",
      "-classpath",
      launcher.classworldsJar,
      "org.codehaus.plexus.classworlds.launcher.Launcher",
      "-B",
      "-ntp",
      ...(params.globalSettings ? ["-gs", params.globalSettings] : []),
      ...(params.userSettings ? ["-s", params.userSettings] : []),
      ...params.mavenArgs,
    ];
    let child: ChildProcess;
    try {
      child = spawn(params.javaCommand, args, {
        cwd: isolatedCwd,
        shell: false,
        windowsHide: true,
        stdio: "ignore",
        detached,
        env: params.env,
      });
    } catch {
      return resolve("aborted");
    }
    let exited: number | undefined;
    let stopping = false;
    const finish = (res: MavenRunResult) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve(res);
    };
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await terminateProcessTreeAndWait(child, {
        ownedProcessGroupId: detached ? child.pid : undefined,
        ownedProcessStartedAtMs: started,
        resolveOwnedProcessExitedAtMs: () => exited,
        forceAfterMs: 1000,
        waitAfterForceMs: 3000,
        windowsCleanupDeadlineAtMs: Date.now() + 6000,
      }).catch(() => undefined);
      if (exited === undefined) {
        child.kill("SIGKILL");
        child.unref();
      }
      finish("aborted");
    };
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    child.once("error", () => {
      if (!stopping) finish("aborted");
    });
    child.once("exit", (code) => {
      exited = Date.now();
      if (!stopping) finish(code === null ? "aborted" : code === 0 ? "ok" : "failed");
    });
  });
}

export async function prepareMaven(
  root: string,
  packsRoot: string,
  source: NodeJS.ProcessEnv = process.env,
  timeoutMs = 300_000,
  signal?: AbortSignal,
) {
  const jdk = await resolveExternalJdk21(root, packsRoot, source);
  if (!jdk || signal?.aborted) return undefined;
  const launcher =
    (await resolveSystemMavenLauncher(root, source)) ??
    (await prepareBundledM2eLauncher(root, packsRoot, jdk));
  if (!launcher || signal?.aborted) return undefined;
  const settings = await discoverMavenSettingsAndRepo(root, source, launcher.mavenHome);
  if (!settings || signal?.aborted) return undefined;
  const env = await buildSanitizedEnv(root, source, signal);
  if (!env || signal?.aborted) return undefined;

  return async (
    file: string,
    offline: boolean,
    runSignal?: AbortSignal,
    launch: (spawn: () => Promise<MavenRunResult>) => Promise<MavenRunResult> = (spawn) => spawn(),
  ): Promise<MavenRunResult> => {
    if (runSignal?.aborted || !file || file.includes("\0")) return "aborted";
    if (offline) {
      const reactorPoms = await collectRegularReactorPoms(dirname(file), 4, runSignal);
      if (runSignal?.aborted) return "aborted";
      const poms = reactorPoms.length > 0 ? reactorPoms : [file];
      if (!(await isMavenReactorOfflineReady(poms, settings.localRepoDir))) return "failed";
      if (!(await hasCachedDependencyPlugin381(settings.localRepoDir))) return "ok";
    }

    const rawTemp = await mkdtemp(join(tmpdir(), "lcode-mvn-"));
    // macOS 下 tmpdir() 为 /var/folders 软链，经 realpath 对齐 /private/var/folders 以与 JVM user.dir 完全一致。
    const isolatedCwd = await realpath(rawTemp).catch(() => rawTemp);
    try {
      // 不让 Maven 直接读取可变的工作区 POM；隔离失败不是离线缺包，不能转为联网重试。
      const inputs = await prepareSafeMavenInputs(
        root,
        file,
        isolatedCwd,
        settings.localRepoDir,
        runSignal,
      );
      if (!inputs || runSignal?.aborted) return "aborted";
      const run = (mavenArgs: string[]) =>
        launch(() =>
          spawnMavenProcess({
            javaCommand: jdk.javaCommand,
            launcher,
            env,
            localRepoDir: inputs.localRepoDir,
            userSettings: settings.userSettings,
            globalSettings: settings.globalSettings,
            isolatedCwd,
            mavenArgs,
            timeoutMs,
            signal: runSignal,
          }),
        );
      const primary = await run([
        ...(offline ? ["-o"] : []),
        "-f",
        inputs.file,
        "-DexcludeReactor=true",
        DEPENDENCY_PLUGIN_GO_OFFLINE,
      ]);
      if (primary !== "ok" || offline) return primary;
      if (!(await hasCachedLifecyclePlugins(inputs.localRepoDir))) {
        for (const artifact of M2E_CORE_PLUGINS) {
          if (runSignal?.aborted) return "aborted";
          const pluginRes = await run([
            `-Dartifact=${artifact}`,
            "-Dtransitive=true",
            DEPENDENCY_PLUGIN_GET,
          ]);
          if (pluginRes !== "ok") return pluginRes;
        }
      }
      return "ok";
    } finally {
      await rm(isolatedCwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    }
  };
}
