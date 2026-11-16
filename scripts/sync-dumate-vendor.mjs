import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 显式维护入口；运行时绝不下载插件。主线已吸收 RanceLee 的跨平台与模型修复。
const repository = "https://github.com/R227BOUT/magpie-dumate";
const revision = "1d950b324b971fa162183d8114ce38a9ea411559";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vendor = resolve(root, "packages/provider-node/src/provider-auth/vendor");
const checkout = process.argv[2] && resolve(process.argv[2]);
const files = ["index.mjs", "paths.mjs", "models.mjs", "reasoning.mjs", "models.default.json"];
const expected = {
  "index.mjs": "775825686482e3063e1e3f460794fa3473fccbe3a37e5189378a3a6303c55dfb",
  "paths.mjs": "95b799ec05462857be40091da023bfb0d08cf45e13fbb4315d48ed281d171ec3",
  "models.mjs": "9d38191d2bada8dc92581a99eeee4ee1c1064af404ae41304862888ac2fb549b",
  "reasoning.mjs": "dfe3d0948b2cd95fa7b543c9b8cad3d85b37086e88ebeca14a01145788a4a6d9",
  "models.default.json": "785eb0ccdaed52c12c6e39e5971e6958d19774c18d3cd2918a7f30e67e83c0a9",
  LICENSE: "15e71d65a558ff77c6167fb527c09da883b7c5842c6979d0835227cb790f6ba8",
};
await mkdir(resolve(vendor, "dumate"), { recursive: true });
const entries = [];
for (const file of [...files, "LICENSE"]) {
  const response = checkout
    ? undefined
    : await fetch(`https://raw.githubusercontent.com/R227BOUT/magpie-dumate/${revision}/${file}`, {
        signal: AbortSignal.timeout(30000),
      });
  if (response && !response.ok)
    throw new Error(`Pinned DuMate download failed: ${response.status}`);
  const bytes = checkout
    ? await readFile(resolve(checkout, file))
    : Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== expected[file])
    throw new Error(`Pinned DuMate source mismatch: ${file}`);
  const target = file === "LICENSE" ? file : `${file}.source`;
  await writeFile(resolve(vendor, "dumate", target), bytes);
  if (file !== "LICENSE")
    entries.push({ file: target, sha256: createHash("sha256").update(bytes).digest("hex") });
}
const manifestPath = resolve(vendor, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
manifest.packages = manifest.packages.filter((pkg) => pkg.directory !== "dumate");
manifest.packages.push({
  directory: "dumate",
  name: "magpie-dumate",
  version: "0.3.0",
  repository,
  revision,
  license: "MIT",
  files: entries,
});
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
process.stdout.write(`Vendored magpie-dumate@0.3.0 @ ${revision}\n`);
