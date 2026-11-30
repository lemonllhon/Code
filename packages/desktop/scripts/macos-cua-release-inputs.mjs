import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { collectRuntimeModuleClosure } from "./windows-cua-runtime-assets.mjs";

const defaultRoot = resolve(import.meta.dirname, "../../..");
const helper = "packages/lcode-cua";
const desktop = "packages/desktop";
const buildFiles = [
  ".github/workflows/macos-cua-helper-release.yml",
  desktop + "/build/entitlements.mac.inherit.plist",
  desktop + "/build/icon.icns",
  desktop + "/native/macos-cua-pip-presenter/main.swift",
  desktop + "/scripts/koffi-package-assets.mjs",
  desktop + "/scripts/macos-code-signing.mjs",
  desktop + "/scripts/macos-cua-helper-app.mjs",
  desktop + "/scripts/macos-cua-release-artifact.mjs",
  desktop + "/scripts/windows-cua-runtime-assets.mjs",
  desktop + "/scripts/windows-cua-runtime-manifest.mjs",
  helper + "/package.json",
];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// 桌面 UI 依赖也使用同一份锁文件；只取 Helper 实际打包的两个 macOS 架构及构建工具的锁定依赖。
function lockedInputs(lock) {
  const records = new Map();
  function include(name, version) {
    const key = name + "@" + version;
    if (records.has(key)) return;
    const metadataKey = key.split("(")[0];
    const snapshot = lock.snapshots[key];
    const integrity = lock.packages[metadataKey]?.resolution?.integrity;
    if (!snapshot || !integrity) throw new Error("Missing locked Helper dependency: " + key);
    const deps = { ...snapshot.dependencies, ...snapshot.optionalDependencies };
    const children = Object.entries(deps).filter(
      ([child]) =>
        !child.startsWith("@crowecawcaw/xa11y-") || child.startsWith("@crowecawcaw/xa11y-darwin-"),
    );
    const patch = lock.patchedDependencies?.[metadataKey] ?? lock.patchedDependencies?.[name];
    records.set(key, [key, integrity, children.sort(), patch?.hash ?? null]);
    for (const [child, ref] of children) include(child, ref);
  }
  for (const [importer, section, name] of [
    [helper, "dependencies", "@crowecawcaw/xa11y"],
    [helper, "dependencies", "koffi"],
    [".", "devDependencies", "postject"],
    [desktop, "devDependencies", "typescript"],
    [desktop, "devDependencies", "@electron/osx-sign"],
  ]) {
    include(name, lock.importers[importer][section][name].version);
  }
  return [...records.keys()].sort().map((key) => records.get(key));
}

export async function readMacCuaReleaseInputs(root = defaultRoot) {
  const readText = (path) => readFile(resolve(root, path), "utf8");
  const [config, mise, manifest, lockText] = await Promise.all([
    readText(desktop + "/resources/macos-cua-helper-release.json"),
    readText("mise.toml"),
    readText(helper + "/package.json"),
    readText("pnpm-lock.yaml"),
  ]);
  const { version } = JSON.parse(config);
  const nodeVersion = /^node\s*=\s*"(\d+\.\d+\.\d+)"/mu.exec(mise)?.[1];
  if (
    !nodeVersion ||
    typeof version !== "string" ||
    !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u.test(version)
  ) {
    throw new Error("Expected a pinned Node version and numeric macOS Helper release version");
  }
  const { entry, nativeAddon } = JSON.parse(manifest).lcodeCuaRuntime.macos;
  const modules = await collectRuntimeModuleClosure(resolve(root, helper), [entry, nativeAddon]);
  const paths = [...buildFiles, ...modules.map((path) => helper + "/" + path)].sort();
  const files = await Promise.all(
    paths.map(async (path) => {
      const bytes = await readFile(resolve(root, path));
      // 同一 Git 源在本机可能检出为 CRLF。图标保留原字节，文本与 macOS 构建检出一致。
      return [
        path,
        sha256(path.endsWith(".icns") ? bytes : bytes.toString("utf8").replaceAll("\r\n", "\n")),
      ];
    }),
  );
  const packages = lockedInputs(YAML.parse(lockText));
  return {
    version,
    sourceId: sha256(JSON.stringify({ version, nodeVersion, files, packages })),
    nodeVersion,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const inputs = await readMacCuaReleaseInputs();
  const args = process.argv.slice(2);
  if (!args.length) console.log(JSON.stringify(inputs));
  else if (args.length === 2 && args[0] === "--field" && Object.hasOwn(inputs, args[1]))
    console.log(inputs[args[1]]);
  else
    throw new Error("Usage: macos-cua-release-inputs.mjs [--field version|sourceId|nodeVersion]");
}
