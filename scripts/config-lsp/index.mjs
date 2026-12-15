import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";

const yamlEntry = "yaml/lib/server.cjs";
const yamlNotices = "yaml/LICENSES.txt";
const xmlEntry = "xml/lib/server.cjs";
const xmlNotices = "xml/LICENSES.txt";

export const yamlRequiredFiles = [yamlEntry, yamlNotices];
export const xmlRequiredFiles = [xmlEntry, xmlNotices];

async function bundleEntry(entryFile, outfile) {
  await mkdir(dirname(outfile), { recursive: true });
  const result = await build({
    entryPoints: [entryFile],
    outfile,
    platform: "node",
    format: "cjs",
    bundle: true,
    minify: true,
    metafile: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  for (const { imports } of Object.values(result.metafile.outputs)) {
    for (const { path } of imports) {
      if (!isBuiltin(path)) {
        throw new Error(`Unbundled config-lsp dependency in ${outfile}: ${path}`);
      }
    }
  }
  return createHash("sha256")
    .update(await readFile(outfile))
    .digest("hex");
}

export async function stageConfigServers(root) {
  const repoRoot = resolve(import.meta.dirname, "../..");
  const repoRequire = createRequire(join(repoRoot, "package.json"));
  const repoPkg = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
  const yamlPkgPath = repoRequire.resolve("yaml/package.json");
  const yamlDir = dirname(yamlPkgPath);
  const yamlPkg = JSON.parse(await readFile(yamlPkgPath, "utf8"));
  const yamlLicense = await readFile(join(yamlDir, "LICENSE"), "utf8");

  const yamlSha256 = await bundleEntry(
    join(import.meta.dirname, "yaml-server.mjs"),
    join(root, yamlEntry),
  );
  await writeFile(
    join(root, yamlNotices),
    [
      "LCode YAML language server: bundled offline stdio LSP powered by yaml.",
      `yaml@${yamlPkg.version} (${yamlPkg.license})\nhttps://github.com/eemeli/yaml`,
      yamlLicense.trim(),
    ].join("\n\n") + "\n",
    "utf8",
  );

  const xmlSha256 = await bundleEntry(
    join(import.meta.dirname, "xml-server.mjs"),
    join(root, xmlEntry),
  );
  await writeFile(
    join(root, xmlNotices),
    [
      "LCode XML / Maven POM language server: bundled offline UTF-16 stdio LSP.",
      `lcode-xml-lsp@${repoPkg.version} (MIT)`,
      "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files to deal in the Software without restriction.",
    ].join("\n\n") + "\n",
    "utf8",
  );

  return [
    {
      id: "yaml",
      version: yamlPkg.version,
      source: `npm:yaml@${yamlPkg.version}`,
      license: yamlPkg.license,
      sha256: yamlSha256,
    },
    {
      id: "xml",
      version: repoPkg.version,
      source: `lcode:xml-lsp@${repoPkg.version}`,
      license: "MIT",
      sha256: xmlSha256,
    },
  ];
}
