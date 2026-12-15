import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isBuiltin } from "node:module";
import { build } from "esbuild";
import { withVueDependencies } from "../vue-lsp/dependencies.mjs";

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

async function bundle(outfile, entry) {
  const { metafile } = await build({
    absWorkingDir: import.meta.dirname,
    ...entry,
    bundle: true,
    platform: "node",
    // VS Code 语言服务的 UMD 入口会动态 require 相对文件，离线单文件必须解析 ESM 入口。
    mainFields: ["module", "main"],
    format: "cjs",
    loader: { ".css": "text", ".gz": "base64" },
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
  return metafile.inputs;
}

export async function bundleVueStyles(outfile) {
  const inputs = await bundle(outfile, { entryPoints: ["vue-styles.mjs"] });
  return (await notices(inputs, packages.css)).text;
}

export async function stageOfflineServers(root, installed) {
  const stage = ({ directory }) => bundleOfflineServers(root, directory);
  return installed ? stage(installed) : withVueDependencies(stage);
}

async function schemaNotice() {
  const read = (file) => readFile(join(import.meta.dirname, "schemas", file));
  const manifest = JSON.parse(await read("manifest.json"));
  const license = (await read("LICENSE")).toString().replaceAll("\r\n", "\n");
  const catalog = JSON.parse(gunzipSync(await read("catalog.gz")));
  function verify(name, text, digest) {
    if (!text || createHash("sha256").update(text).digest("hex") !== digest)
      throw new Error("Invalid offline schema: " + name);
  }
  verify("LICENSE", license, manifest.license);
  if (Object.keys(catalog).length !== Object.keys(manifest.files).length)
    throw new Error("Schema catalog mismatch");
  for (const [name, digest] of Object.entries(manifest.files)) verify(name, catalog[name], digest);
  return (
    "\n\nSchemaStore · https://github.com/SchemaStore/schemastore/tree/" +
    manifest.revision +
    "/src/schemas/json\n" +
    Object.keys(catalog).join(", ") +
    "\n" +
    license
  );
}
async function bundleOfflineServers(root, vueDirectory) {
  const schemas = await schemaNotice();
  const servers = [];
  for (const [id, name] of Object.entries(packages)) {
    const outfile = resolve(root, offlineEntries[id]);
    const inputs = await bundle(outfile, {
      ...(["css", "tailwind"].includes(id)
        ? {
            alias: {
              "@babel/parser": join(vueDirectory, "node_modules/@babel/parser/lib/index.js"),
              "@vue/compiler-dom": join(vueDirectory, "node_modules/@vue/compiler-dom/index.js"),
            },
            define: { "process.env.NODE_ENV": '"production"' },
          }
        : {}),
      stdin: {
        resolveDir: import.meta.dirname,
        contents:
          'import handlers from "./' +
          (id === "css" ? "css-entry" : id) +
          '.mjs"; import {startStdioLspServer} from "../config-lsp/stdio-rpc.mjs"; startStdioLspServer(handlers);',
      },
    });
    const { version, license, text } = await notices(inputs, name);
    await writeFile(
      join(root, id, "LICENSES.txt"),
      text + (id === "json" || id === "toml" ? schemas : ""),
    );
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
