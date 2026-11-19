import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import YAML from "yaml";
import { execCommand } from "./spawn-command.mjs";

export const hashBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const noticeName =
  /(?:^|[._-])(?:licen[sc]es?|copying|notice|copyright|unlicense|third.party|ofl)(?:[._-]|$)/iu;

async function readPackageNotices(directory) {
  const files = [];
  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (["node_modules", ".git", "test", "tests", "fixtures"].includes(entry.name)) continue;
      // Chromium 聚合许可由打包流程经 resources/licenses/electron 单独分发，不进 npm 通知。
      if (entry.isFile() && entry.name === "LICENSES.chromium.html") continue;
      const full = join(path, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile() && noticeName.test(entry.name)) {
        const bytes = await readFile(full);
        if (bytes.includes(0) || bytes.length === 0) continue;
        files.push({ member: relative(directory, full).replaceAll("\\", "/"), bytes });
      } else if (entry.isFile() && /^readme(?:\.[^/]*)?$/iu.test(entry.name)) {
        const text = await readFile(full, "utf8");
        const match = /^(?:#{1,6}\s+licen[sc]e[^\n]*\n|licen[sc]e\s*\n[=-]+\n)/imu.exec(text);
        if (match) {
          const section = text.slice(match.index).split(/\n(?=#{1,6}\s)/u)[0];
          files.push({
            member: `${relative(directory, full).replaceAll("\\", "/")} (license section)`,
            bytes: Buffer.from(section),
          });
        }
      }
    }
  }
  await visit(directory);
  return files.sort((a, b) => a.member.localeCompare(b.member, "en"));
}

function currentArchitectures() {
  return {
    os: process.platform,
    cpu: process.arch,
    libc:
      process.platform === "linux"
        ? process.report.getReport().header.glibcVersionRuntime
          ? "glibc"
          : "musl"
        : undefined,
  };
}

function platformMatches(conditions, targets) {
  // 未知平台不能证明包不适用；无条件、any 和纯否定列表遵循包管理器的平台语义。
  if (typeof conditions === "string") conditions = [conditions];
  if (!Array.isArray(conditions) || !conditions.length || targets.includes(undefined)) return true;
  conditions = conditions.filter((value) => typeof value === "string");
  if (conditions.length === 1 && conditions[0] === "any") return true;
  // pnpm 10 的否定条件针对全部支持目标；任一目标命中否定条件就不能安装。
  if (targets.some((target) => conditions.includes(`!${target}`))) return false;
  const negativeCount = conditions.filter((value) => value.startsWith("!")).length;
  return (
    targets.some((target) => conditions.includes(target)) ||
    negativeCount * targets.length === conditions.length
  );
}

function productionPackages(lockfile, importerIds, policy) {
  if (lockfile?.lockfileVersion !== "9.0" || !lockfile.importers)
    throw new Error("Unsupported pnpm lockfile format; expected v9 importers");
  const required = new Map();
  const current = policy.current ?? currentArchitectures();
  const targets = Object.fromEntries(
    ["os", "cpu", "libc"].map((dimension) => [
      dimension,
      (policy.supportedArchitectures?.[dimension] ?? ["current"]).map((value) =>
        value === "current" ? current[dimension] : value,
      ),
    ]),
  );
  const pending = [];
  function addEdges(node, optional = false, excluded = false) {
    for (const [alias, entry] of Object.entries(node.dependencies ?? {})) {
      pending.push({ alias, ref: entry?.version ?? entry, optional, excluded });
    }
    for (const [alias, entry] of Object.entries(node.optionalDependencies ?? {})) {
      pending.push({ alias, ref: entry?.version ?? entry, optional: true, excluded });
    }
  }
  for (const id of importerIds) {
    const importer = lockfile.importers[id];
    if (!importer) throw new Error(`Missing workspace importer: ${id}. Run pnpm install.`);
    addEdges(importer);
  }

  const visited = new Map();
  const snapshots = lockfile.snapshots ?? {};
  while (pending.length) {
    const { alias, ref, optional, excluded } = pending.pop();
    if (typeof ref !== "string") throw new Error(`Invalid pnpm reference for ${alias}`);
    // workspace 链接的依赖由其 importer 单独进入，别名则可能已经是完整 snapshot ID。
    if (ref.startsWith("link:")) continue;
    const id = Object.hasOwn(snapshots, ref) ? ref : `${alias}@${ref}`;
    const snapshot = snapshots[id];
    if (!snapshot) throw new Error(`Missing pnpm snapshot: ${id}. Run pnpm install.`);
    const key = id.split("(")[0];
    const metadata = lockfile.packages?.[key];
    const platformExcluded =
      excluded ||
      (optional &&
        Object.entries(targets).some(
          ([dimension, values]) =>
            !(dimension === "libc" && !current.libc) &&
            !platformMatches(metadata?.[dimension], values),
        ));
    // 修复：无限深度列表会按每条引用复制公共子树。按 peer 实例与路径状态去重，
    // 同一版本仍允许必需路径覆盖另一条不适用的可选路径。
    const state = platformExcluded ? 4 : optional ? 2 : 1;
    const previousStates = visited.get(id) ?? 0;
    if (previousStates & state) continue;
    visited.set(id, previousStates | state);
    const separator = key.indexOf("@", 1);
    const name = key.slice(0, separator);
    if (!name.startsWith("@lcode/") && !policy.ownNames?.has(name)) {
      const previous = required.get(key);
      if (!previous || (previous.platformExcluded && !platformExcluded)) {
        required.set(key, {
          name,
          version: key.slice(separator + 1),
          ...(platformExcluded ? { platformExcluded: true } : {}),
        });
      }
    }
    addEdges(snapshot, optional, platformExcluded);
  }
  return required;
}

export function assertProductionGraphs(wantedLock, installedLock, policy = {}) {
  const importerIds = policy.importerIds ?? Object.keys(wantedLock.importers ?? {});
  const locked = productionPackages(wantedLock, importerIds, policy);
  const installed = productionPackages(installedLock, importerIds, policy);
  const missing = [...locked].filter(
    ([key, item]) => !installed.has(key) && !item.platformExcluded,
  );
  const stale = [...installed.keys()].filter((key) => !locked.has(key));
  if (missing.length || stale.length) {
    throw new Error(
      `Installed production graph differs from pnpm-lock.yaml. Run pnpm install --frozen-lockfile.\nMissing: ${missing.map(([key]) => key).join(", ")}\nStale: ${stale.join(", ")}`,
    );
  }
  return locked;
}

export async function readWorkspaceProductionGraph(root) {
  root = await realpath(root);
  const [workspace, wantedLock, installedLock, { stdout }] = await Promise.all([
    readFile(join(root, "pnpm-workspace.yaml"), "utf8").then(YAML.parse),
    readFile(join(root, "pnpm-lock.yaml"), "utf8").then(YAML.parse),
    readInstalledLockfile(root),
    execCommand("pnpm", ["-r", "ls", "--json", "--depth", "-1"], { cwd: root, windowsHide: true }),
  ]);
  const projects = JSON.parse(stdout);
  const importerIds = projects.map(({ path }) => relative(root, path).replaceAll("\\", "/") || ".");
  if (!importerIds.includes("."))
    throw new Error("pnpm workspace list is missing the root project");
  const required = assertProductionGraphs(wantedLock, installedLock, {
    importerIds,
    ownNames: new Set(projects.map(({ name }) => name)),
    supportedArchitectures: workspace.supportedArchitectures,
  });
  return { required, projects };
}

async function readInstalledLockfile(root) {
  const nodeModules = join(root, "node_modules");
  try {
    const metadata = YAML.parse(await readFile(join(nodeModules, ".modules.yaml"), "utf8"));
    if (!metadata?.virtualStoreDir) throw new Error("Missing pnpm virtualStoreDir");
    return YAML.parse(
      await readFile(resolve(nodeModules, metadata.virtualStoreDir, "lock.yaml"), "utf8"),
    );
  } catch (error) {
    throw new Error("Cannot read pnpm installation snapshot. Run pnpm install --frozen-lockfile.", {
      cause: error,
    });
  }
}

export async function scanInstalledPackages(root, projects) {
  // 安装锁文件只能证明 pnpm 记录的图；继续扫描真实的 node_modules 确认精确版本实际存在。
  const installed = new Map();
  const visited = new Set();
  async function scanNodeModules(directory) {
    let actual;
    try {
      actual = await realpath(directory);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    if (visited.has(actual)) return;
    visited.add(actual);
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(directory, entry.name);
      if (entry.name.startsWith("@")) {
        for (const scoped of await readdir(path)) await scanPackage(join(path, scoped));
      } else await scanPackage(path);
    }
  }
  async function scanPackage(directory) {
    let pkg;
    try {
      pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return;
      throw error;
    }
    if (pkg.name && pkg.version) installed.set(`${pkg.name}@${pkg.version}`, { pkg, directory });
    await scanNodeModules(join(directory, "node_modules"));
  }
  for (const project of projects) await scanNodeModules(join(project.path, "node_modules"));
  await scanNodeModules(join(root, "node_modules"));
  await scanNodeModules(join(root, "apps/lcode-cli/node_modules"));
  return installed;
}

export function missingProductionPackages(required, installed) {
  const missing = [...required].filter(([key]) => !installed.has(key)).map(([, item]) => item);
  for (const item of missing) {
    if (!item.platformExcluded)
      throw new Error(`Missing installed dependency: ${item.name}@${item.version}`);
  }
  return missing.map(({ name, version }) => ({ name, version }));
}

export async function collectNpmNotices(root, overrides) {
  root = await realpath(root);
  const { required, projects } = await readWorkspaceProductionGraph(root);
  // 修复：标识门禁和声明生成必须扫描同一安装集合，避免嵌套版本只进声明、不进门禁。
  const installed = await scanInstalledPackages(root, projects);
  const packages = [];
  const missing = [];
  const notInstalled = missingProductionPackages(required, installed);
  for (const [key, item] of [...required].sort(([a], [b]) => a.localeCompare(b, "en"))) {
    const installedPackage = installed.get(key);
    if (!installedPackage) {
      continue;
    }
    const { pkg, directory } = installedPackage;
    const notices = await readPackageNotices(directory);
    const override = overrides.find((record) => record.package === key);
    if (override?.file) {
      const bytes = await readFile(join(root, override.file));
      if (hashBytes(bytes) !== override.sha256) throw new Error(`Changed upstream notice: ${key}`);
      notices.push({ member: override.source, bytes });
    }
    // README 中仅有 MIT 等标签不能冒充完整许可文件；这种包仍需要版本固定的补充材料。
    if (
      !notices.some(({ member }) => !member.endsWith(" (license section)")) &&
      !override?.acceptedMissingNotice
    )
      missing.push(key);
    packages.push({
      name: item.name,
      version: item.version,
      license:
        pkg.license ??
        pkg.licenses?.map((item) => (typeof item === "string" ? item : item.type)).join(" OR ") ??
        override?.license ??
        "(not declared)",
      repository: typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url,
      ...(override?.acceptedMissingNotice
        ? { acceptedMissingNotice: override.acceptedMissingNotice }
        : {}),
      notices,
    });
  }
  if (missing.length) throw new Error(`Missing complete upstream notices:\n${missing.join("\n")}`);
  return {
    packages,
    notInstalled,
    workspaceManifests: projects.map((project) =>
      relative(root, join(project.path, "package.json")).replaceAll("\\", "/"),
    ),
  };
}
