// 仅手动更新来源时运行。构建与查询只使用已提交的快照。
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const revision = "0d3b61fad2fcd92dd5f4815f620bd5aad2fcfc2e";
const base = "https://raw.githubusercontent.com/SchemaStore/schemastore/" + revision + "/";
const root = join(import.meta.dirname, "schemas");
const entries = ["package.json", "tsconfig.json", "jsconfig.json", "cargo.json", "pyproject.json"];
const files = new Map();
async function download(path) {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(path + " HTTP " + response.status);
  return await response.text();
}
function collect(value) {
  if (!value || typeof value !== "object") return;
  const ref = value.$ref;
  if (typeof ref === "string" && !ref.startsWith("#")) {
    const file = ref.split("#")[0].replace(/^https?:\/\/(?:www\.|json\.)?schemastore\.org\//, "");
    if (!/^[\w.-]+\.json$/.test(file)) throw new Error("Unexpected reference " + ref);
    if (!entries.includes(file)) entries.push(file);
  }
  for (const child of Object.values(value)) collect(child);
}
for (let i = 0; i < entries.length; ) {
  const batch = entries.slice(i, i + 6);
  const texts = await Promise.all(batch.map((name) => download("src/schemas/json/" + name)));
  for (const [j, name] of batch.entries()) {
    const text = texts[j];
    files.set(name, text);
    collect(JSON.parse(text));
  }
  i += batch.length;
}
const license = await download("LICENSE");
const digest = (text) => createHash("sha256").update(text).digest("hex");
const sorted = [...files].sort(([a], [b]) => a.localeCompare(b, "en"));
const manifest = {
  revision,
  license: digest(license),
  files: Object.fromEntries(sorted.map(([name, text]) => [name, digest(text)])),
};
await mkdir(root, { recursive: true });
await writeFile(
  join(root, "catalog.gz"),
  gzipSync(JSON.stringify(Object.fromEntries(sorted)), { level: 9 }),
);
await writeFile(join(root, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
await writeFile(join(root, "LICENSE"), license);
console.log(files.size + " schemas pinned");
