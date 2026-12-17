import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  opendir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { withFileLock } from "@lcode/shared/node";

const execFileAsync = promisify(execFile);

const JDT_COMPANION_PREFIXES = [
  "slf4j.api_",
  "jakarta.inject.jakarta.inject-api_",
  "jakarta.annotation-api_",
  "com.google.guava_",
  "com.google.guava.failureaccess_",
  "org.apache.commons.cli_",
  "org.apache.commons.commons-codec_",
  "org.apache.commons.lang3_",
];

export function isOutsideWorkspace(root: string, targetPath: string): boolean {
  const rel = relative(root, targetPath);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

export function readEnvVar(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  if (process.platform !== "win32") return undefined;
  const upper = name.toUpperCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toUpperCase() === upper && typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

export async function safeExternalRealpath(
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

async function listChildDirs(parentDir: string | undefined): Promise<string[]> {
  if (!parentDir || !isAbsolute(parentDir)) return [];
  try {
    const entries = await readdir(parentDir, { withFileTypes: true });
    const names: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        names.push(entry.name);
        continue;
      }
      if (entry.isSymbolicLink()) {
        const info = await stat(join(parentDir, entry.name)).catch(() => undefined);
        if (info?.isDirectory()) names.push(entry.name);
      }
    }
    return names
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
      .map((name) => join(parentDir, name));
  } catch {
    return [];
  }
}

async function collectWellKnownJdkBases(env: NodeJS.ProcessEnv): Promise<string[]> {
  const home = readEnvVar(env, "USERPROFILE") || readEnvVar(env, "HOME");
  const bases: string[] = [];
  if (home && isAbsolute(home)) {
    bases.push(join(home, ".sdkman", "candidates", "java", "current"));
    bases.push(...(await listChildDirs(join(home, ".sdkman", "candidates", "java"))));
    bases.push(...(await listChildDirs(join(home, ".jdks"))));
    bases.push(...(await listChildDirs(join(home, ".local", "share", "mise", "installs", "java"))));
    bases.push(...(await listChildDirs(join(home, ".asdf", "installs", "java"))));
  }
  if (process.platform === "win32") {
    for (const pf of [
      readEnvVar(env, "ProgramFiles"),
      readEnvVar(env, "ProgramW6432"),
      readEnvVar(env, "LOCALAPPDATA")
        ? join(readEnvVar(env, "LOCALAPPDATA")!, "Programs")
        : undefined,
    ]) {
      if (!pf || !isAbsolute(pf)) continue;
      for (const vendor of [
        "Eclipse Adoptium",
        "Java",
        "Microsoft",
        "Zulu",
        "BellSoft",
        "Amazon Corretto",
        "SapMachine",
      ]) {
        bases.push(...(await listChildDirs(join(pf, vendor))));
      }
    }
  } else if (process.platform === "darwin") {
    for (const vmDir of [
      "/Library/Java/JavaVirtualMachines",
      home && isAbsolute(home) ? join(home, "Library", "Java", "JavaVirtualMachines") : undefined,
    ]) {
      for (const bundle of await listChildDirs(vmDir)) bases.push(join(bundle, "Contents", "Home"));
    }
    for (const formula of ["openjdk", "openjdk@25", "openjdk@21"]) {
      bases.push(`/opt/homebrew/opt/${formula}/libexec/openjdk.jdk/Contents/Home`);
      bases.push(`/usr/local/opt/${formula}/libexec/openjdk.jdk/Contents/Home`);
    }
  } else {
    bases.push(...(await listChildDirs("/usr/lib/jvm")));
    bases.push(...(await listChildDirs("/usr/lib64/jvm")));
    bases.push(...(await listChildDirs("/usr/java")));
    bases.push("/home/linuxbrew/.linuxbrew/opt/openjdk/libexec");
  }
  return bases;
}

export interface VerifiedJdk {
  home: string;
  javaCommand: string;
  jarCommand?: string;
}

async function verifyJdkHome(
  root: string,
  candidateHome: string | undefined,
): Promise<VerifiedJdk | undefined> {
  const home = await safeExternalRealpath(root, candidateHome);
  if (!home) return undefined;
  try {
    const releaseText = await readFile(join(home, "release"), "utf8");
    const major = Number(/^\s*JAVA_VERSION="([0-9]+)/mu.exec(releaseText)?.[1]);
    if (!Number.isInteger(major) || major < 21) return undefined;
    const javaExe = process.platform === "win32" ? "java.exe" : "java";
    const jarExe = process.platform === "win32" ? "jar.exe" : "jar";
    const javaCommand = await safeExternalRealpath(root, join(home, "bin", javaExe));
    if (!javaCommand || !(await stat(javaCommand)).isFile()) return undefined;
    await access(javaCommand, constants.X_OK);
    const jarCandidate = await safeExternalRealpath(root, join(home, "bin", jarExe));
    const jarCommand =
      jarCandidate &&
      (await stat(jarCandidate).then(
        (s) => s.isFile(),
        () => false,
      ))
        ? jarCandidate
        : undefined;
    return { home, javaCommand, jarCommand };
  } catch {
    return undefined;
  }
}

export async function resolveExternalJdk21(
  root: string,
  packsRoot: string,
  env: NodeJS.ProcessEnv,
): Promise<VerifiedJdk | undefined> {
  const javaExe = process.platform === "win32" ? "java.exe" : "java";
  const candidates: Array<string | undefined> = [readEnvVar(env, "JAVA_HOME")];
  for (const dir of (readEnvVar(env, "PATH") ?? "").split(delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed || !isAbsolute(trimmed)) continue;
    const realJava = await safeExternalRealpath(root, join(trimmed, javaExe));
    if (realJava) candidates.push(dirname(dirname(realJava)));
    candidates.push(dirname(trimmed));
  }
  candidates.push(...(await collectWellKnownJdkBases(env)));
  const managedJdk = join(packsRoot, "runtimes", "jdk");
  candidates.push(
    process.platform === "darwin" ? join(managedJdk, "Contents", "Home") : managedJdk,
  );

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const norm =
      process.platform === "win32" ? resolve(candidate).toLowerCase() : resolve(candidate);
    if (seen.has(norm)) continue;
    seen.add(norm);
    const verified = await verifyJdkHome(root, candidate);
    if (verified) return verified;
  }
  return undefined;
}

async function findPluginByPrefix(pluginsDir: string, prefix: string): Promise<string | undefined> {
  try {
    const entries = await readdir(pluginsDir, { withFileTypes: true });
    const matched = entries
      .filter((e) => e.isFile() && e.name.startsWith(prefix) && e.name.endsWith(".jar"))
      .map((e) => e.name)
      .sort();
    return matched.at(-1);
  } catch {
    return undefined;
  }
}

export async function hasJavaLspRuntime(
  packsRoot: string,
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const safePacks = await safeExternalRealpath(root, packsRoot);
  if (!safePacks) return false;
  const pluginsDir = join(safePacks, "java", "jdtls", "plugins");
  const [launcher, core, osgi] = await Promise.all([
    findPluginByPrefix(pluginsDir, "org.eclipse.equinox.launcher_"),
    findPluginByPrefix(pluginsDir, "org.eclipse.jdt.ls.core_"),
    findPluginByPrefix(pluginsDir, "org.eclipse.osgi_"),
  ]);
  if (!launcher || !core || !osgi) return false;
  return Boolean(await resolveExternalJdk21(root, safePacks, env));
}

export interface MavenClassworldsLauncher {
  mavenHome: string;
  classworldsJar: string;
  m2Conf: string;
  jvmSystemProps: string[];
}

async function probeSystemMavenHome(
  root: string,
  candidateDir: string | undefined,
): Promise<MavenClassworldsLauncher | undefined> {
  const mavenHome = await safeExternalRealpath(root, candidateDir);
  if (!mavenHome) return undefined;
  const m2Conf = await safeExternalRealpath(root, join(mavenHome, "bin", "m2.conf"));
  const bootDir = await safeExternalRealpath(root, join(mavenHome, "boot"));
  if (!m2Conf || !bootDir) return undefined;
  try {
    const bootFiles = (await readdir(bootDir))
      .filter((f) => f.startsWith("plexus-classworlds-") && f.endsWith(".jar"))
      .sort();
    if (!bootFiles.length) return undefined;
    const classworldsJar = await safeExternalRealpath(root, join(bootDir, bootFiles.at(-1)!));
    if (!classworldsJar || !(await stat(classworldsJar)).isFile()) return undefined;
    const confText = await readFile(m2Conf, "utf8");
    const jvmSystemProps: string[] = [];
    if (confText.includes("${maven.mainClass}")) {
      jvmSystemProps.push("-Dmaven.mainClass=org.apache.maven.cling.MavenCling");
    }
    return { mavenHome, classworldsJar, m2Conf, jvmSystemProps };
  } catch {
    return undefined;
  }
}

export async function resolveSystemMavenLauncher(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<MavenClassworldsLauncher | undefined> {
  const homes: string[] = [];
  for (const key of ["M2_HOME", "MAVEN_HOME"]) {
    const val = readEnvVar(env, key);
    if (val && isAbsolute(val)) homes.push(val, join(val, "mvn"), join(val, "libexec"));
  }
  const binNames = process.platform === "win32" ? ["mvn.cmd", "mvn.bat", "mvn"] : ["mvn"];
  const pathDirs = (readEnvVar(env, "PATH") ?? "")
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry && isAbsolute(entry));
  for (const trimmed of pathDirs) {
    for (const bin of binNames) {
      const resolvedBin = await safeExternalRealpath(root, join(trimmed, bin));
      if (
        resolvedBin &&
        (await stat(resolvedBin).then(
          (s) => s.isFile(),
          () => false,
        ))
      ) {
        const base = dirname(dirname(resolvedBin));
        homes.push(base, join(base, "libexec"));
      }
    }
  }
  if (pathDirs.length > 0) {
    if (process.platform === "darwin") {
      homes.push("/opt/homebrew/opt/maven/libexec", "/usr/local/opt/maven/libexec");
    } else if (process.platform === "linux") {
      homes.push("/usr/share/maven", "/opt/maven");
    }
  }
  const seen = new Set<string>();
  for (const candidate of homes) {
    const norm =
      process.platform === "win32" ? resolve(candidate).toLowerCase() : resolve(candidate);
    if (seen.has(norm)) continue;
    seen.add(norm);
    const found = await probeSystemMavenHome(root, candidate);
    if (found) return found;
  }
  return undefined;
}

export async function prepareBundledM2eLauncher(
  root: string,
  packsRoot: string,
  jdk: VerifiedJdk,
): Promise<MavenClassworldsLauncher | undefined> {
  if (!jdk.jarCommand) return undefined;
  const safePacks = await safeExternalRealpath(root, packsRoot);
  if (!safePacks) return undefined;
  const pluginsDir = join(safePacks, "java", "jdtls", "plugins");
  const runtimeJarName = await findPluginByPrefix(pluginsDir, "org.eclipse.m2e.maven.runtime_");
  if (!runtimeJarName) return undefined;
  for (const prefix of JDT_COMPANION_PREFIXES) {
    if (!(await findPluginByPrefix(pluginsDir, prefix))) return undefined;
  }
  const tag = basename(runtimeJarName, ".jar").replace(/[^A-Za-z0-9_.-]/gu, "_");
  const cacheBase = join(safePacks, "java", ".cache");
  await mkdir(cacheBase, { recursive: true });
  const targetHome = join(cacheBase, `m2e-cli-${tag}`);
  const lockTarget = join(cacheBase, `m2e-cli-${tag}.ready`);

  return withFileLock(lockTarget, async () => {
    const existing = await findExtractedM2eLauncher(root, targetHome, pluginsDir);
    if (existing) return existing;
    const staging = await mkdtemp(join(cacheBase, ".m2e-extract-"));
    try {
      await execFileAsync(jdk.jarCommand!, ["xf", join(pluginsDir, runtimeJarName), "jars"], {
        cwd: staging,
        windowsHide: true,
        timeout: 30_000,
      });
      await rm(targetHome, { recursive: true, force: true }).catch(() => undefined);
      await rename(join(staging, "jars"), join(staging, "lib"));
      await writeFile(
        join(staging, "m2.conf"),
        [
          "main is org.apache.maven.cli.MavenCli from plexus.core",
          "[plexus.core]",
          "load ${maven.home}/lib/*.jar",
          ...JDT_COMPANION_PREFIXES.map((prefix) => `load \${jdtls.plugins}/${prefix}*.jar`),
          "",
        ].join("\n"),
        "utf8",
      );
      await rename(staging, targetHome);
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
    return findExtractedM2eLauncher(root, targetHome, pluginsDir);
  });
}

async function findExtractedM2eLauncher(
  root: string,
  targetHome: string,
  pluginsDir: string,
): Promise<MavenClassworldsLauncher | undefined> {
  const libDir = await safeExternalRealpath(root, join(targetHome, "lib"));
  const m2Conf = await safeExternalRealpath(root, join(targetHome, "m2.conf"));
  if (!libDir || !m2Conf) return undefined;
  try {
    let cwJar: string | undefined;
    for await (const entry of await opendir(libDir)) {
      if (
        entry.isFile() &&
        entry.name.startsWith("plexus-classworlds-") &&
        entry.name.endsWith(".jar")
      ) {
        cwJar = join(libDir, entry.name);
        break;
      }
    }
    if (!cwJar) return undefined;
    return {
      mavenHome: targetHome,
      classworldsJar: cwJar,
      m2Conf,
      jvmSystemProps: [`-Djdtls.plugins=${pluginsDir}`],
    };
  } catch {
    return undefined;
  }
}
