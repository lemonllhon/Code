import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, rm, symlink, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { acquireFileLock } from "@lcode/shared/node";
import { installLspPackage, managedPack, managedRuntimeSdk } from "./lspPackages.js";
import { sdkArchive } from "./lspDownloads.js";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "lsp packages "));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const base = join(dir, "language-servers");
  await mkdir(base);
  const target = join(base, "java", "jdtls");
  const request = {
    workspacePath: dir,
    root: dir,
    kind: "package" as const,
    id: "jdtls" as const,
    action: "import" as const,
    directory: dir,
  };
  const commit = async (run: () => Promise<void>) => run();
  return { dir, base, target, request, commit };
}

test("SDK pins cover both CPU architectures and supported desktop systems", () => {
  for (const platform of ["win32", "darwin", "linux"] as const)
    for (const arch of ["x64", "arm64"] as const) {
      const java = sdkArchive("jdtls", platform, arch, false)!;
      const cs = sdkArchive("csharp-ls", platform, arch, false)!;
      const dart = sdkArchive("dart", platform, arch, false)!;
      assert.equal(new URL(java.url).hostname, "cdn.azul.com");
      assert.match(java.hash, /^[a-f0-9]{64}$/);
      assert.equal(new URL(cs.url).hostname, "builds.dotnet.microsoft.com");
      assert.match(cs.hash, /^[a-f0-9]{128}$/);
      assert.equal(new URL(dart.url).hostname, "storage.googleapis.com");
      assert.match(dart.hash, /^[a-f0-9]{64}$/);
      assert.equal(dart.url.endsWith("-release.zip"), true);
      assert.equal(java.url.endsWith(".zip"), platform === "win32");
      assert.equal(cs.url.endsWith(".zip"), platform === "win32");
      if (platform === "linux") {
        for (const id of ["jdtls", "csharp-ls"] as const)
          assert.match(sdkArchive(id, platform, arch, true)!.url, /musl/);
        assert.equal(sdkArchive("dart", platform, arch, true), undefined);
      }
    }
  assert.equal(sdkArchive("jdtls", "freebsd", "x64", false), undefined);
  assert.equal(sdkArchive("csharp-ls", "linux", "ia32", false), undefined);
  assert.equal(sdkArchive("dart", "freebsd", "x64", false), undefined);
});

test("reject damaged inputs before publishing; hold the per-profile lease only while installing", async (t) => {
  const { dir, base, request, commit } = await fixture(t);
  const release = await acquireFileLock(join(base, ".install"), [], 0, 0);
  try {
    assert.equal(await installLspPackage(base, request, commit), "busy");
  } finally {
    await release();
  }
  assert.equal(await installLspPackage(base, request, commit), "invalidArchive");
  await writeFile(join(dir, "jdt-language-server-1.58.0-202604151538.tar.gz"), "not a package");
  assert.equal(await installLspPackage(base, request, commit), "checksum");
  assert.deepEqual(await readdir(base), []);
});

test("installer refuses unowned folders and redirected parents, including uninstall", async (t) => {
  const { dir, base, target, request, commit } = await fixture(t);
  await mkdir(target, { recursive: true });
  const keep = join(target, "my-file");
  await writeFile(keep, "keep");
  assert.equal(await managedPack(base, request.id), false);
  assert.equal(await installLspPackage(base, request, commit), "unmanaged");
  const uninstall = { ...request, action: "uninstall" as const };
  assert.equal(await installLspPackage(base, uninstall, commit), "unmanaged");
  assert.equal(await readFile(keep, "utf8"), "keep");
  await symlink(dir, join(base, "csharp"), "junction");
  assert.equal(await installLspPackage(base, { ...request, id: "csharp-ls" }, commit), "unmanaged");
});

test("failed network requests never commit or leave partial downloads", async (t) => {
  const { base, request } = await fixture(t);
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  assert.equal(
    await installLspPackage(base, { ...request, action: "install" }, async () => assert.fail()),
    "network",
  );
  assert.deepEqual(await readdir(base), []);
});

test("uninstall rolls back a failed configuration write and keeps other packages and SDKs", async (t) => {
  const { base, target, dir, commit } = await fixture(t);
  const request = {
    workspacePath: dir,
    root: dir,
    kind: "package" as const,
    id: "jdtls" as const,
    action: "uninstall" as const,
  };
  await mkdir(target, { recursive: true });
  await writeFile(
    join(target, ".lcode-install.json"),
    JSON.stringify({ owner: "lcode", name: "jdtls" }),
  );
  await writeFile(join(target, "old"), "original");
  await mkdir(join(base, "runtimes"));
  await mkdir(join(base, "csharp"));
  assert.equal(await managedPack(base, request.id), true);
  assert.equal(
    await installLspPackage(base, request, async (apply) => {
      await apply();
      throw new Error("config not writable");
    }),
    "installFailed",
  );
  assert.equal(await readFile(join(target, "old"), "utf8"), "original");
  assert.equal(await installLspPackage(base, request, commit), undefined);
  assert.equal(await managedPack(base, request.id), false);
  assert.deepEqual((await readdir(base)).sort(), ["csharp", "java", "runtimes"]);

  const dartTarget = join(base, "dart", "dart");
  await mkdir(dartTarget, { recursive: true });
  await writeFile(
    join(dartTarget, ".lcode-install.json"),
    JSON.stringify({ owner: "lcode", name: "dart" }),
  );
  assert.equal(await managedPack(base, "dart"), true);
  assert.equal(await installLspPackage(base, { ...request, id: "dart" }, commit), undefined);
  assert.equal(await managedPack(base, "dart"), false);

  const managedJdk = join(base, "runtimes", "jdk");
  await mkdir(managedJdk, { recursive: true });
  await writeFile(
    join(managedJdk, ".lcode-install.json"),
    JSON.stringify({ owner: "lcode", name: "jdk" }),
  );
  assert.equal(await managedRuntimeSdk(base, "jdtls"), true);
  assert.equal(
    await installLspPackage(base, { ...request, action: "uninstallDependency" }, commit),
    undefined,
  );
  assert.equal(await managedRuntimeSdk(base, "jdtls"), false);
  assert.equal(
    await installLspPackage(
      base,
      { ...request, id: "dart", action: "uninstallDependency" },
      commit,
    ),
    "unsupported",
  );
});
