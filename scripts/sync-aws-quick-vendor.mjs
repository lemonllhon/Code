import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const execute = promisify(execFile);
const revision = "adf163c11bdffc74f3ab54af04b63328ec3ec3ed";
const repository = "https://github.com/httpdone/magpie-aws-quick";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vendor = resolve(root, "packages/provider-node/src/provider-auth/vendor");
const checkout = process.argv[2] && resolve(process.argv[2]);
if (!checkout) throw new Error("Usage: node scripts/sync-aws-quick-vendor.mjs <checkout>");
const files = [
  "index.mjs",
  "package.json",
  ...[
    "attach",
    "credman",
    "handler",
    "oauth",
    "outpost",
    "quickws",
    "sessions",
    "tools",
    "translate",
    "usage",
    "wincred",
  ].map((name) => `lib/${name}.mjs`),
];
const entries = [];
// 维护入口只读固定 Git 对象；检出的脏文件或后续 HEAD 不会混入 vendor。
for (const file of [...files, "LICENSE"]) {
  const { stdout: bytes } = await execute("git", ["show", `${revision}:${file}`], {
    cwd: checkout,
    encoding: "buffer",
    maxBuffer: 2 * 1024 * 1024,
  });
  const target = file === "LICENSE" ? file : `${file}.source`;
  await mkdir(dirname(resolve(vendor, "aws-quick", target)), { recursive: true });
  await writeFile(resolve(vendor, "aws-quick", target), bytes);
  if (file !== "LICENSE")
    entries.push({ file: target, sha256: createHash("sha256").update(bytes).digest("hex") });
}
const path = resolve(vendor, "manifest.json");
const manifest = JSON.parse(await readFile(path, "utf8"));
manifest.packages = manifest.packages.filter((pkg) => pkg.directory !== "aws-quick");
manifest.packages.push({
  directory: "aws-quick",
  name: "magpie-aws-quick",
  version: "0.1.4",
  repository,
  revision,
  license: "MIT",
  files: entries,
});
await writeFile(path, JSON.stringify(manifest, null, 2) + "\n");
process.stdout.write(`Vendored magpie-aws-quick@0.1.4 @ ${revision}\n`);
