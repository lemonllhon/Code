import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { extractPrebuiltBinary } from "./prebuilt-binary-extract.mjs";
import { resolveNativeSearchPrebuiltPlan } from "./native-search-tools-config.mjs";
import { verifyNativeSearchBinaryTarget } from "./native-search-tools-verify.mjs";

const { ZipFile } = createRequire(new URL("../packages/desktop/package.json", import.meta.url))(
  "yazl",
);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lcode-archive-"));
  // 仅清理本测试创建的临时目录，保留真实工作区和用户归档。
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "中文 tools' archive");
  await mkdir(folder);
  const archivePath = join(folder, "tools' bundle.zip");
  const binaryPath = join(folder, "prepared", "tool.exe");
  const zip = new ZipFile();
  zip.addBuffer(Buffer.from("fixture binary"), "nested/tool.exe");
  zip.end();
  const chunks = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  await writeFile(archivePath, bytes);
  return {
    root,
    archivePath,
    binaryPath,
    archiveSha256: sha256(bytes),
    archiveExt: "zip",
    binaryName: "tool.exe",
    targetPlatform: process.platform,
    cwd: root,
  };
}

test(
  "Windows ZIP extraction ignores incompatible inherited Archive modules",
  { skip: process.platform !== "win32" },
  async (t) => {
    const options = await fixture(t);
    const modules = join(options.root, "Modules");
    const module = join(modules, "Microsoft.PowerShell.Archive", "99.0.0");
    await mkdir(module, { recursive: true });
    await writeFile(
      join(module, "Microsoft.PowerShell.Archive.psd1"),
      "@{ RootModule = 'Archive.psm1'; ModuleVersion = '99.0.0'; GUID = 'd35345a6-2204-4e08-9c4a-ce05cdaf1099'; FunctionsToExport = @('Expand-Archive') }\n",
    );
    await writeFile(
      join(module, "Archive.psm1"),
      "function Expand-Archive { [CmdletBinding()] param([string]$LiteralPath, [string]$DestinationPath, [switch]$Force) Write-Error 'incompatible inherited Archive module' }; Export-ModuleMember -Function Expand-Archive\n",
    );
    const previous = process.env.PSModulePath;
    process.env.PSModulePath = `${modules}${previous ? delimiter + previous : ""}`;
    try {
      let validated = false;
      await extractPrebuiltBinary({
        ...options,
        validateBinary: async (path) => {
          assert.equal(await readFile(path, "utf8"), "fixture binary");
          validated = true;
        },
      });
      assert.equal(validated, true);
      assert.equal(await readFile(options.binaryPath, "utf8"), "fixture binary");
    } finally {
      if (previous === undefined) delete process.env.PSModulePath;
      else process.env.PSModulePath = previous;
    }
  },
);

test("corrupt ZIP fails at extraction and preserves the previous binary", async (t) => {
  const options = await fixture(t);
  const bytes = Buffer.from("not a zip archive");
  await writeFile(options.archivePath, bytes);
  await mkdir(join(options.binaryPath, ".."), { recursive: true });
  await writeFile(options.binaryPath, "previous binary");
  await assert.rejects(
    extractPrebuiltBinary({ ...options, archiveSha256: sha256(bytes) }),
    /(?:powershell\.exe|unzip).*failed with code/s,
  );
  assert.equal(await readFile(options.binaryPath, "utf8"), "previous binary");
});

test("validation failure never replaces the previous binary", async (t) => {
  const options = await fixture(t);
  await mkdir(join(options.binaryPath, ".."), { recursive: true });
  await writeFile(options.binaryPath, "previous binary");
  await assert.rejects(
    extractPrebuiltBinary({
      ...options,
      validateBinary: async () => {
        throw new Error("wrong target architecture");
      },
    }),
    /wrong target architecture/,
  );
  assert.equal(await readFile(options.binaryPath, "utf8"), "previous binary");
});

test("repository Windows ARM64 archives extract and pass target validation without executing foreign binaries", async (t) => {
  const options = await fixture(t);
  const plan = resolveNativeSearchPrebuiltPlan({
    platform: "win32",
    arch: "arm64",
    outputDir: join(options.root, "arm64"),
  });
  for (const artifact of plan.artifacts) {
    await extractPrebuiltBinary({
      ...artifact,
      cwd: process.cwd(),
      targetPlatform: "win32",
      validateBinary: (path) =>
        verifyNativeSearchBinaryTarget(path, { platform: "win32", arch: "arm64" }),
    });
    verifyNativeSearchBinaryTarget(artifact.binaryPath, { platform: "win32", arch: "arm64" });
  }
  assert.deepEqual(plan.artifacts.map((artifact) => artifact.binaryName).sort(), [
    "rg.exe",
    "ugrep.exe",
  ]);
});
