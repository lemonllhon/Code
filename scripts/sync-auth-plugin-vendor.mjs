import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Explicit maintenance command; never runs while a user signs in.
const revision = "5d5d86e2251169e0f5c0fd7a884957ac2dbe184a";
const novemberNextRevision = "f379bf907cc2226b9b04bfc1e33482fd64a0e619";
const reviewedRevision = "b35d4b35b2446bd929896ddeb58f3cb299e9e2d1";
const latestReviewedRevision = "89df5a62c5ab27b426e585eaa852a52f1316162d";
const november23Revision = "18fa1467fe50d760133bc0955f3ff3dbec735688";
const overrides = {
  "agy-cli": { revision: "c18d87f7439cb9a62bbd93e338e7d06c428c1ade", version: "0.1.95" },
  cline: { revision: reviewedRevision, version: "0.1.15" },
  commandcode: { revision: "aae4a3322dc079c41d04a2e162cb8e311a70e99e", version: "0.1.25" },
  cursor: { revision: "8fa1950be400252619de6ce38eaef6a0361b1bae", version: "0.2.50" },
  devin: { revision: "cd9b6d54184170d97ebb2f8d8901c18ded144331", version: "0.1.47" },
  factory: { revision: "ec1c675f72f885f99248e64fc731be52c420146a", version: "0.1.49" },
  grok: { revision: reviewedRevision, version: "0.2.7" },
  kiro: { revision: november23Revision, version: "0.1.41" },
  minimax: { revision: reviewedRevision, version: "0.2.9" },
  mimo: { revision: novemberNextRevision, version: "0.1.10" },
  qoder: { revision: latestReviewedRevision, version: "0.2.71" },
  trae: { revision: november23Revision, version: "0.2.48" },
  workbuddy: { revision: "a34ab4b72dd20fa9a447f733e45cbf13852da5e2", version: "0.2.38" },
  zcode: { revision: "34e9057c3c6c0ab44152b289364ca2e123c584f9", version: "0.1.71" },
  zed: { revision: reviewedRevision, version: "0.1.19" },
  "zen-free": { revision: latestReviewedRevision, version: "0.1.28" },
};
const names = [
  "agy-cli",
  "cline",
  "commandcode",
  "cursor",
  "devin",
  "factory",
  "grok",
  "kiro",
  "minimax",
  "mimo",
  "qoder",
  "trae",
  "workbuddy",
  "zcode",
  "zed",
  "zen-free",
];
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = process.argv[2] && resolve(process.argv[2]);
if (!source) throw new Error("Usage: node scripts/sync-auth-plugin-vendor.mjs <plugins-checkout>");
const git = promisify(execFile);
// 修复：单包升级不能连带更新其他供应商；按固定 Git 对象读取也不会混入工作区改动。
async function snapshot(ref, file) {
  const { stdout } = await git("git", ["show", `${ref}:${file}`], {
    cwd: source,
    encoding: "buffer",
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  // 旧快照由 Windows checkout 导入，哈希包含 CRLF；只保留其既有字节，新 pin 使用 Git 原字节。
  return ref === revision ? Buffer.from(stdout.toString("utf8").replace(/\r?\n/g, "\r\n")) : stdout;
}
async function writeSnapshot(file, bytes) {
  try {
    if ((await readFile(file)).equals(Buffer.from(bytes))) return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await writeFile(file, bytes);
}
const destination = join(root, "packages/provider-node/src/provider-auth/vendor");
await mkdir(destination, { recursive: true });
await writeSnapshot(join(destination, "LICENSE"), await snapshot(revision, "LICENSE"));
const manifest = {
  repository: "https://github.com/magpie-community/plugins",
  revision,
  packages: [],
};
for (const name of names) {
  const pin = overrides[name];
  const ref = pin?.revision ?? revision;
  const folder = `packages/${name}`;
  const read = (file) => snapshot(ref, `${folder}/${file}`);
  const pkg = JSON.parse((await read("package.json")).toString("utf8"));
  if (pin && pkg.version !== pin.version) throw new Error(`Unexpected ${name} version at ${ref}`);
  const files = new Set(["index.mjs"]);
  // ACP 的 nc 子进程脚本不是静态 import，同样属于不可变交付闭包。
  if (name === "agy-cli") files.add("mcp-server.mjs");
  // Copy only transitive runtime modules, never tests, installation hooks or credentials.
  for (const file of files) {
    const content = (await read(file)).toString("utf8");
    for (const match of content.matchAll(/(?:from\s*|import\s*)["'](\.\/[^"']+)["']/g)) {
      if (match[1].endsWith(".mjs")) files.add(match[1].slice(2));
    }
    // 部分固定模块以 import.meta.url 读取静态 schema，也属于可复现源码闭包。
    for (const match of content.matchAll(
      /new URL\(["']\.\/([A-Za-z0-9_.-]+\.json)["'],\s*import\.meta\.url\)/g,
    ))
      files.add(match[1]);
  }
  const copied = [];
  for (const file of files) {
    const bytes = await read(file);
    const target = join(destination, name, file + ".source");
    await mkdir(dirname(target), { recursive: true });
    // .source keeps immutable third-party code out of TypeScript/lint. The build script
    // loads it as JavaScript and embeds the complete bundle in a static TS import.
    await writeSnapshot(target, bytes);
    copied.push({
      file: file + ".source",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  const { stdout: listing } = await git("git", ["ls-tree", "--name-only", `${ref}:${folder}`], {
    cwd: source,
    windowsHide: true,
  });
  for (const file of listing.trim().split("\n")) {
    if (!file.startsWith("LICENSE") && file !== "NOTICE.md") continue;
    await writeSnapshot(join(destination, name, file), await read(file));
  }
  manifest.packages.push({
    directory: name,
    name: pkg.name,
    version: pkg.version,
    ...(pin ? { revision: ref } : {}),
    license: pkg.license,
    files: copied,
  });
}
// 社区独立仓库由其固定同步入口维护，主仓同步不能抹掉已审阅采用点。
const existing = JSON.parse(await readFile(join(destination, "manifest.json"), "utf8"));
manifest.packages.push(
  ...existing.packages.filter((pkg) => pkg.repository && pkg.repository !== manifest.repository),
);
await writeSnapshot(join(destination, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
process.stdout.write(`Vendored ${manifest.packages.length} provider packages at ${revision}\n`);
