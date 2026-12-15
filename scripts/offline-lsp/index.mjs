import { createHash } from "node:crypto";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isBuiltin } from "node:module";
import { build } from "esbuild";

const packages = {
  json: "vscode-json-languageservice",
  css: "vscode-css-languageservice",
  toml: "smol-toml",
  markdown: "marked",
  bash: "unbash",
  tailwind: "tailwindcss",
};
export const offlineEntries = Object.fromEntries(
  Object.keys(packages).map((id) => [id, id + "/lib/server.cjs"]),
);

async function notices(inputs, primary) {
  let metadata;
  const sources = new Set();
  for (const input of Object.keys(inputs)) {
    const path = resolve(import.meta.dirname, input).replaceAll("\\", "/");
    const marker = "/node_modules/";
    const at = path.lastIndexOf(marker);
    if (at < 0) continue;
    const start = at + marker.length;
    const name = path
      .slice(start)
      .split("/")
      .slice(0, path[start] === "@" ? 2 : 1)
      .join("/");
    sources.add(path.slice(0, start) + name);
  }
  const result = [];
  for (const path of [...sources].sort()) {
    const { name, version, license } = JSON.parse(
      await readFile(join(path, "package.json"), "utf8"),
    );
    if (name === primary) metadata = { version, license };
    const file = (await readdir(path)).find((f) => /^licen[sc]e(?:\.(?:md|txt))?$/i.test(f));
    // @vscode/l10n 的 npm 包只声明 MIT，随同捆绑的 Microsoft 语言服务共用许可文本。
    if (!file && name === "@vscode/l10n" && license === "MIT") {
      result.push(
        name +
          "@" +
          version +
          " (MIT)\nCopyright (c) Microsoft Corporation. See Microsoft MIT license below.",
      );
      continue;
    }
    if (!file) throw new Error("Missing license for " + name);
    result.push(
      name + "@" + version + " (" + license + ")\n" + (await readFile(join(path, file), "utf8")),
    );
  }
  if (!metadata) throw new Error("Missing bundled package: " + primary);
  return { ...metadata, text: result.join("\n\n") };
}

export async function stageOfflineServers(root) {
  const servers = [];
  for (const [id, name] of Object.entries(packages)) {
    const outfile = resolve(root, offlineEntries[id]);
    const { metafile } = await build({
      absWorkingDir: import.meta.dirname,
      stdin: {
        resolveDir: import.meta.dirname,
        contents:
          'import handlers from "./' +
          id +
          '.mjs"; import {startStdioLspServer} from "../config-lsp/stdio-rpc.mjs"; startStdioLspServer(handlers);',
      },
      bundle: true,
      platform: "node",
      // VS Code 语言服务的 UMD 入口会动态 require 相对文件，离线单文件必须解析 ESM 入口。
      mainFields: ["module", "main"],
      format: "cjs",
      loader: { ".css": "text" },
      metafile: true,
      minify: true,
      outfile,
    });
    for (const output of Object.values(metafile.outputs)) {
      for (const dependency of output.imports) {
        if (!isBuiltin(dependency.path))
          throw new Error("Unbundled LSP dependency: " + dependency.path);
      }
    }
    // pnpm hoisted 下依赖可位于上级目录，清单取实际打入产物的包。
    const { version, license, text } = await notices(metafile.inputs, name);
    await writeFile(join(root, id, "LICENSES.txt"), text);
    servers.push({
      id,
      version,
      license,
      source: "npm:" + name + "@" + version,
      sha256: createHash("sha256")
        .update(await readFile(outfile))
        .digest("hex"),
    });
  }
  return servers;
}
