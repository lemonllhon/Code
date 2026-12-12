import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { lspPacks as packs } from "../../packages/shared/src/node/lspPacks.ts";

const [, , selected, input, output] = process.argv;
if (!input || !output || (selected !== "all" && !Object.hasOwn(packs, selected))) {
  throw new Error("Usage: node prepare.mjs java|csharp|all INPUT_DIR OUTPUT_DIR");
}

async function verify(path, sha256) {
  const bytes = await readFile(path);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error(`SHA-256 mismatch: ${path}`);
  }
}

const selectedPacks = selected === "all" ? Object.keys(packs) : [selected];
for (const lang of selectedPacks) {
  const pack = packs[lang];
  const target = resolve(output, lang, pack.name);
  const existing = await lstat(target).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) throw new Error(`${target} already exists`);
  await verify(resolve(input, pack.archive), pack.sha256);
  await verify(resolve(input, pack.licenseFile), pack.licenseSha256);
}

for (const lang of selectedPacks) {
  const pack = packs[lang];
  const parent = resolve(output, lang);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, ".prepare-"));
  try {
    const archive = resolve(input, pack.archive);
    const win = process.platform === "win32";
    const tar = win ? join(process.env.SystemRoot, "System32", "tar.exe") : "tar";
    const unzip = lang === "csharp" && !win;
    await promisify(execFile)(
      unzip ? "unzip" : tar,
      unzip ? ["-q", archive, "-d", staging] : ["-xf", archive, "-C", staging],
      { timeout: 120_000, windowsHide: true },
    );
    await copyFile(resolve(input, pack.licenseFile), join(staging, pack.licenseFile));
    await writeFile(join(staging, "source.json"), `${JSON.stringify(pack, null, 2)}\n`);
    await rename(staging, join(parent, pack.name));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
