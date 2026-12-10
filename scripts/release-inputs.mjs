import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { collectRuntimeModuleClosure } from "./node-runtime-assets.mjs";

const defaultRoot = resolve(import.meta.dirname, "..");
const buildFiles = [
  ".github/workflows/cua-helper-release.yml",
  "build/entitlements.mac.inherit.plist",
  "build/icon.icns",
  "native/macos-cua-pip-presenter/main.swift",
  "package.json",
  "scripts/koffi-package-assets.mjs",
  "scripts/macos-code-signing.mjs",
  "scripts/macos-helper-app.mjs",
  "scripts/node-release-archive.mjs",
  "scripts/node-runtime-assets.mjs",
  "scripts/node-runtime-manifest.mjs",
  "scripts/release-artifact.mjs",
];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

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
    const children = Object.entries(deps);
    const patch = lock.patchedDependencies?.[metadataKey] ?? lock.patchedDependencies?.[name];
    records.set(key, [key, integrity, children.sort(), patch?.hash ?? null]);
    for (const [child, ref] of children) include(child, ref);
  }
  const rootImporter = lock.importers["."];
  for (const [section, name] of [
    ["dependencies", "@crowecawcaw/xa11y"],
    ["dependencies", "koffi"],
    ["devDependencies", "@electron/osx-sign"],
    ["devDependencies", "postject"],
    ["devDependencies", "typescript"],
    ["devDependencies", "yauzl"],
    ["devDependencies", "yazl"],
  ]) {
    include(name, rootImporter[section][name].version);
  }
  return [...records.keys()].sort().map((key) => records.get(key));
}

export async function readCuaReleaseInputs(root = defaultRoot) {
  const readText = (path) => readFile(resolve(root, path), "utf8");
  const [mise, manifestText, lockText] = await Promise.all([
    readText("mise.toml"),
    readText("package.json"),
    readText("pnpm-lock.yaml"),
  ]);
  const manifest = JSON.parse(manifestText);
  const { version } = manifest;
  const nodeVersion = /^node\s*=\s*"(\d+\.\d+\.\d+)"/mu.exec(mise)?.[1];
  if (
    !nodeVersion ||
    typeof version !== "string" ||
    !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u.test(version)
  ) {
    throw new Error("Expected a pinned Node version and numeric Computer Use Helper release version");
  }
  const { entry, nativeAddon } = manifest.lcodeCuaRuntime.macos;
  const modules = await collectRuntimeModuleClosure(resolve(root), [entry, nativeAddon]);
  const paths = [...new Set([...buildFiles, ...modules])].sort();
  const files = await Promise.all(
    paths.map(async (path) => {
      const bytes = await readFile(resolve(root, path));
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

export const readMacCuaReleaseInputs = readCuaReleaseInputs;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const inputs = await readCuaReleaseInputs();
  const args = process.argv.slice(2);
  if (!args.length) console.log(JSON.stringify(inputs));
  else if (args.length === 2 && args[0] === "--field" && Object.hasOwn(inputs, args[1]))
    console.log(inputs[args[1]]);
  else throw new Error("Usage: release-inputs.mjs [--field version|sourceId|nodeVersion]");
}
