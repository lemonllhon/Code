import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, relative } from "node:path";
import { stageConfigServers, xmlRequiredFiles, yamlRequiredFiles } from "./config-lsp/index.mjs";
import { nativeRequiredFiles, stageNativeServers } from "./native-lsp/index.mjs";
import { withVueDependencies } from "./vue-lsp/dependencies.mjs";
import { stageVueServer, vueRequiredFiles } from "./vue-lsp/index.mjs";

import { offlineEntries, stageOfflineServers } from "./offline-lsp/index.mjs";

const directory = "packages/language-servers";
const localTarget = `${process.platform}-${process.arch}`;
const nativeEntries = {
  phpantom: "phpantom/phpantom_lsp",
  gopls: "gopls/gopls",
  "rust-analyzer": "rust-analyzer/rust-analyzer",
  clangd: "clangd/bin/clangd",
};
const portableEntries = {
  ...offlineEntries,
  typescript: "typescript-language-server/lib/cli.mjs",
  basedpyright: "basedpyright/langserver.index.js",
  vue: vueRequiredFiles[0],
  yaml: yamlRequiredFiles[0],
  xml: xmlRequiredFiles[0],
};
const packageFiles = {
  "typescript-language-server": ["lib/cli.mjs", "LICENSE"],
  typescript: ["lib", "LICENSE.txt", "ThirdPartyNoticeText.txt"],
  basedpyright: ["langserver.index.js", "dist", "LICENSE.txt"],
};

export const languageServerRelativePaths = [
  "manifest.json",
  ...vueRequiredFiles,
  ...yamlRequiredFiles,
  ...xmlRequiredFiles,
  ...Object.entries(offlineEntries).flatMap(([id, file]) => [file, id + "/LICENSES.txt"]),
  "typescript-language-server/lib/cli.mjs",
  "typescript/lib/tsserver.js",
  "typescript/lib/_tsserver.js",
  "typescript/lib/typescript.js",
  "typescript/lib/lib.es5.d.ts",
  "basedpyright/langserver.index.js",
  "basedpyright/dist/pyright-langserver.js",
  "basedpyright/dist/typeshed-fallback/stdlib/builtins.pyi",
];

export const languageServerRequiredPaths = languageServerRelativePaths.map(
  (file) => `${directory}/${file}`,
);

export function languageServerRelativeExecutables(target) {
  return Object.values(nativeEntries).map(
    (file) => `${file}${target.startsWith("win32-") ? ".exe" : ""}`,
  );
}

export function languageServerExecutables(target) {
  return languageServerRelativeExecutables(target).map((file) => `${directory}/${file}`);
}

export function languageServerRelativeFilesFor(target) {
  if (!/^(win32|linux|darwin)-(x64|arm64)$/u.test(target))
    throw new Error(`Invalid language server target ${target}`);
  return [...languageServerRelativePaths, ...nativeRequiredFiles(target)];
}

export function languageServerFilesFor(target) {
  return languageServerRelativeFilesFor(target).map((file) => `${directory}/${file}`);
}

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function verifyLanguageServersRoot(root, expected) {
  const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
  const { target, servers } = manifest;
  if (manifest.schemaVersion !== 1 || (expected && target !== expected) || !Array.isArray(servers))
    throw new Error("Invalid language server manifest or target");
  for (const file of languageServerRelativeFilesFor(target)) {
    if (!(await stat(join(root, file))).isFile())
      throw new Error(`Missing language server file ${directory}/${file}`);
  }
  const entries = {
    ...portableEntries,
    ...Object.fromEntries(
      Object.keys(nativeEntries).map((id, i) => [id, languageServerRelativeExecutables(target)[i]]),
    ),
  };
  if (servers.length !== Object.keys(entries).length)
    throw new Error("Incomplete language server manifest");
  for (const [id, file] of Object.entries(entries)) {
    const server = servers.find((entry) => entry.id === id);
    if (
      !server?.version ||
      !server.source ||
      !server.license ||
      server.sha256 !== (await digest(join(root, file)))
    )
      throw new Error(`Invalid language server asset ${id} for ${target}`);
  }
  return manifest;
}

async function verifyLanguageServers(dist, expected) {
  return verifyLanguageServersRoot(join(dist, directory), expected);
}

async function writeManifestAtRoot(root, target, servers) {
  await writeFile(
    join(root, "manifest.json"),
    JSON.stringify({ schemaVersion: 1, target, servers }, null, 2) + "\n",
  );
  await verifyLanguageServersRoot(root, target);
}

async function writeManifest(dist, target, servers) {
  await writeManifestAtRoot(join(dist, directory), target, servers);
}

export async function buildLanguageServers(cliRoot, dist) {
  const manifest = join(cliRoot, "package.json");
  const require = createRequire(manifest);
  const { dependencies } = JSON.parse(await readFile(manifest, "utf8"));
  const root = join(dist, directory);
  const servers = [];
  await rm(join(dist, directory), { recursive: true, force: true });
  for (const [name, files] of Object.entries(packageFiles)) {
    // CLI 编译器由父工作区提供 5.x；使用独立别名锁定随包分析器的 SDK。
    const dependency = name === "typescript" ? "lcode-typescript-sdk" : name;
    const version = dependencies[dependency].replace(/^npm:typescript@/u, "");
    const source = dirname(require.resolve(`${dependency}/package.json`));
    const metadata = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    if (metadata.name !== name || metadata.version !== version) {
      throw new Error(`Expected ${name}@${version} in the CLI installation`);
    }
    for (const file of ["package.json", ...files]) {
      await cp(join(source, file), join(dist, directory, name, file), {
        recursive: true,
        filter: (path) => basename(path) !== "node_modules" && !path.endsWith(".map"),
      });
    }
    if (name !== "typescript") {
      const id = name === "typescript-language-server" ? "typescript" : name;
      servers.push({
        id,
        version,
        source: `npm:${name}@${version}`,
        license: metadata.license,
        sha256: await digest(join(root, portableEntries[id])),
      });
    }
  }
  await withVueDependencies(async (installed) => {
    servers.push(await stageVueServer(root, cliRoot, installed));
    servers.push(...(await stageConfigServers(root)));
    servers.push(...(await stageOfflineServers(root, installed)));
  });
  servers.push(...(await stageNativeServers(root, localTarget)));
  await writeManifest(dist, localTarget, servers);
}

export async function copyLanguageServersToRoot(dist, dest, platformKey = localTarget) {
  languageServerRelativeFilesFor(platformKey);
  const source = join(dist, directory);
  const manifest = await verifyLanguageServers(dist);
  const cross = manifest.target !== platformKey;
  // 跨平台不能复制构建机原生目录，即使两个架构的文件名完全一致。
  await cp(source, dest, {
    recursive: true,
    filter: (file) =>
      !cross ||
      ((basename(file) !== "manifest.json" || dirname(file) !== source) &&
        !Object.hasOwn(nativeEntries, relative(source, file))),
  });
  if (cross) {
    const portable = manifest.servers.filter((server) => Object.hasOwn(portableEntries, server.id));
    await writeManifestAtRoot(dest, platformKey, [
      ...portable,
      ...(await stageNativeServers(dest, platformKey)),
    ]);
  } else await verifyLanguageServersRoot(dest, platformKey);
}

export async function copyLanguageServers(dist, target, platformKey = localTarget) {
  await copyLanguageServersToRoot(dist, join(target, directory), platformKey);
}
