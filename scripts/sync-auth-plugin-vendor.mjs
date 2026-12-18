import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Explicit maintenance command; never runs while a user signs in.
const revision = "5d5d86e2251169e0f5c0fd7a884957ac2dbe184a";
const latestReviewedRevision = "89df5a62c5ab27b426e585eaa852a52f1316162d";
const december11Revision = "b54c504c7c91edcf3bb3cc9b5f1a705118d169cf";
const december18Revision = "020ecc61a5e47439c06957cbaba7ebad77ab86c6";
const overrides = {
  "agy-cli": { revision: "c18d87f7439cb9a62bbd93e338e7d06c428c1ade", version: "0.1.95" },
  cline: { revision: december11Revision, version: "0.1.18" },
  commandcode: { revision: december18Revision, version: "0.1.32" },
  cursor: { revision: december18Revision, version: "0.2.88" },
  devin: { revision: december11Revision, version: "0.1.53" },
  factory: { revision: "ec1c675f72f885f99248e64fc731be52c420146a", version: "0.1.49" },
  grok: { revision: december18Revision, version: "0.2.17" },
  kiro: { revision: december18Revision, version: "0.1.57" },
  minimax: { revision: december18Revision, version: "0.2.23" },
  mimo: { revision: december11Revision, version: "0.1.13" },
  qoder: { revision: latestReviewedRevision, version: "0.2.71" },
  trae: { revision: "ca8c41bda452512c38c97a2e3fe99649b45a15c5", version: "0.2.66" },
  workbuddy: { revision: "a34ab4b72dd20fa9a447f733e45cbf13852da5e2", version: "0.2.38" },
  zcode: { revision: "34e9057c3c6c0ab44152b289364ca2e123c584f9", version: "0.1.71" },
  zed: { revision: december11Revision, version: "0.1.21" },
  "zen-free": { revision: "64540ee8cff6614cc12a3dae655f117654af98b2", version: "0.1.31" },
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
  // factory 保留旧包调度契约，单独取同一包上游已经发布的 Gemini schema 投影；commandcode 0.1.32 已原生引入。
  const backport = name === "factory" ? "ref-loops.mjs" : undefined;
  if (backport) files.add(backport);
  const copied = [];
  for (const file of files) {
    let sourceRevision = file === backport ? december11Revision : undefined;
    // Zen 仅吸收维护后的模型目录；模型请求继续使用既有版本。
    if (name === "zen-free" && file === "models.mjs")
      sourceRevision = "64608ca0ec4699ed41906fd2cb6ce08875bd02ec";
    const bytes = sourceRevision
      ? await snapshot(sourceRevision, `${folder}/${file}`)
      : await read(file);
    const target = join(destination, name, file + ".source");
    await mkdir(dirname(target), { recursive: true });
    // .source keeps immutable third-party code out of TypeScript/lint. The build script
    // loads it as JavaScript and embeds the complete bundle in a static TS import.
    await writeSnapshot(target, bytes);
    copied.push({
      file: file + ".source",
      ...(sourceRevision ? { revision: sourceRevision } : {}),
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
