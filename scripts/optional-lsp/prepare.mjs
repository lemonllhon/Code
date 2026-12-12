import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const packs = {
  java: {
    name: "jdtls",
    version: "1.58.0",
    archive: "jdt-language-server-1.58.0-202604151538.tar.gz",
    url: "https://download.eclipse.org/jdtls/milestones/1.58.0/jdt-language-server-1.58.0-202604151538.tar.gz",
    sha256: "2a5bbe55ec91b4325392050dc422cead3220a2459b3766be35e1fff45b4a50d9",
    license: "EPL-2.0",
    source: "https://github.com/eclipse-jdtls/eclipse.jdt.ls/tree/v1.58.0",
    licenseFile: "JDT-LICENSE",
    licenseSha256: "209fe24bf55677bbf81c2b0481c1403201fab57b3b4c609971eba4ec8162b99c",
  },
  csharp: {
    name: "csharp-ls",
    version: "0.28.0",
    archive: "csharp-ls.0.28.0.nupkg",
    url: "https://api.nuget.org/v3-flatcontainer/csharp-ls/0.28.0/csharp-ls.0.28.0.nupkg",
    sha256: "8f815e4f22674106a8244beba07e4b4b062e31528e404aa8489312effb8c0e0c",
    license: "MIT",
    source:
      "https://github.com/razzmatazz/csharp-language-server/tree/72671fc7fa810c158864e72485db68e8b9b25c3d",
    licenseFile: "LICENSE",
    licenseSha256: "2077a187c02688a6e2e816ea81f846667c50d09c2ee5c7f0f82594b452e63118",
  },
};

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
