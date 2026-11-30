import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import * as signingFixture from "./macos-cua-signing-fixture.mjs";
import { signMacExecutable } from "./macos-code-signing.mjs";
import {
  MAC_CUA_HELPER_APP_NAME,
  MAC_CUA_HELPER_BUNDLE_ID,
  MAC_CUA_PIP_PRESENTER_ENV,
  MAC_CUA_PIP_PRESENTER_EXECUTABLE_NAME,
  createMacCuaBuildVersion,
  createMacCuaSeaBootstrapSource,
  stageMacCuaHelperApp,
} from "./macos-cua-helper-app.mjs";

const ARM64_NATIVE_PACKAGE = "@crowecawcaw/xa11y-darwin-arm64";
const X64_NATIVE_PACKAGE = "@crowecawcaw/xa11y-darwin-x64";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeFixtureFile(path, contents) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

async function createFixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lcode-cua-mac-stage-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resourcesDir = resolve(root, "LCode.app/Contents/Resources");
  const lcodeCuaRoot = resolve(root, "lcode-cua");
  const xa11yRoot = resolve(root, "xa11y");
  const arm64NativeRoot = resolve(root, "xa11y-darwin-arm64");
  const x64NativeRoot = resolve(root, "xa11y-darwin-x64");
  const nodeExecutablePath = resolve(root, "node");
  const compileCalls = [];
  const executableArchReads = [];
  await mkdir(resourcesDir, { recursive: true });
  await writeFixtureFile(nodeExecutablePath, "darwin arm64 node fixture");
  await writeFixtureFile(
    resolve(lcodeCuaRoot, "package.json"),
    JSON.stringify({
      name: "@lcode/lcode-cua",
      version: "0.1.0",
      type: "module",
      lcodeCuaRuntime: {
        schema: 1,
        macos: { entry: "helper-entry.js", nativeAddon: "xa11y-native-loader.js" },
      },
    }),
  );
  await writeFixtureFile(
    resolve(lcodeCuaRoot, "helper-entry.js"),
    'import { serve } from "./server.js";\nexport const parseHelperArguments = (args) => args;\nexport async function runHelperProcess({ args }) { serve(); console.log("helper-entry", ...args); }\n',
  );
  await writeFixtureFile(resolve(lcodeCuaRoot, "server.js"), "export function serve() {}\n");
  await writeFixtureFile(
    resolve(lcodeCuaRoot, "xa11y-native-loader.js"),
    'export const loadXa11y = () => import("@crowecawcaw/xa11y");\n',
  );
  await writeFixtureFile(
    resolve(xa11yRoot, "package.json"),
    JSON.stringify({ name: "@crowecawcaw/xa11y", version: "0.15.0", main: "index.js" }),
  );
  await writeFixtureFile(resolve(xa11yRoot, "index.js"), "module.exports = {};\n");
  for (const [packageRoot, packageName, arch] of [
    [arm64NativeRoot, ARM64_NATIVE_PACKAGE, "arm64"],
    [x64NativeRoot, X64_NATIVE_PACKAGE, "x64"],
  ]) {
    const binaryName = `xa11y.darwin-${arch}.node`;
    await writeFixtureFile(
      resolve(packageRoot, "package.json"),
      JSON.stringify({ name: packageName, version: "0.15.0", main: binaryName }),
    );
    await writeFixtureFile(resolve(packageRoot, binaryName), `${arch} native fixture`);
  }
  return {
    electronPlatformName: "darwin",
    resourcesDir,
    targetPlatform: { os: "darwin", arch: "arm64", key: "darwin-arm64" },
    lcodeCuaRoot,
    appVersion: "3.14.2",
    buildIdentity: "release-2026-09-23:commit-deadbeef",
    nodeExecutablePath,
    nodeVersion: process.versions.node,
    nodeSha256: sha256(await readFile(nodeExecutablePath)),
    dependencyPackageRoots: {
      koffi: dirname(createRequire(import.meta.url).resolve("koffi/package.json")),
      "@crowecawcaw/xa11y": xa11yRoot,
      [ARM64_NATIVE_PACKAGE]: arm64NativeRoot,
      [X64_NATIVE_PACKAGE]: x64NativeRoot,
    },
    readExecutableArchs: async (executablePath) => {
      executableArchReads.push(executablePath);
      return ["arm64"];
    },
    prepareSeaExecutable: async ({ sourceNodePath, targetPath, bootstrapSource }) => {
      assert.match(bootstrapSource, /integrity check failed/u);
      assert.match(bootstrapSource, /runHelperProcess/u);
      await copyFile(sourceNodePath, targetPath);
      await writeFile(targetPath, `${await readFile(targetPath, "utf8")}\nSEA\n`);
    },
    sealExecutable: async (targetPath) => {
      const isPresenter = basename(targetPath) === MAC_CUA_PIP_PRESENTER_EXECUTABLE_NAME;
      const contents = await readFile(targetPath, "utf8");
      assert.match(contents, isPresenter ? /PiP presenter fixture/u : /SEA/u);
      if (isPresenter) assert.ok(executableArchReads.includes(await realpath(targetPath)));
      await writeFile(targetPath, `${contents}ad-hoc sealed\n`);
    },
    compilePipPresenter: async (input) => {
      compileCalls.push(input);
      await writeFile(input.targetPath, `${input.targetArch} PiP presenter fixture`);
    },
    compileCalls,
    executableArchReads,
  };
}

test("stages an open macOS Helper.app with the target xa11y package and full manifest", async (t) => {
  const fixture = await createFixture(t);
  const result = await stageMacCuaHelperApp(fixture);
  assert.equal(result.staged, true);
  assert.match(await readFile(result.executablePath, "utf8"), /SEA\nad-hoc sealed/u);
  assert.equal(
    result.appRoot,
    resolve(fixture.resourcesDir, "cua-helper", MAC_CUA_HELPER_APP_NAME),
  );
  assert.equal(result.manifest.bundleId, MAC_CUA_HELPER_BUNDLE_ID);
  assert.equal(result.manifest.arch, "arm64");
  assert.equal(result.manifest.appVersion, fixture.appVersion);
  assert.equal(result.manifest.buildVersion, createMacCuaBuildVersion(fixture.buildIdentity));
  assert.equal(
    result.manifest.presenter,
    `Contents/MacOS/${MAC_CUA_PIP_PRESENTER_EXECUTABLE_NAME}`,
  );
  assert.equal(result.nativePackageName, ARM64_NATIVE_PACKAGE);
  assert.deepEqual(
    fixture.compileCalls.map(({ sourcePath, targetArch, targetTriple }) => ({
      sourcePath,
      targetArch,
      targetTriple,
    })),
    [
      {
        sourcePath: resolve(import.meta.dirname, "../native/macos-cua-pip-presenter/main.swift"),
        targetArch: "arm64",
        targetTriple: "arm64-apple-macos12.0",
      },
    ],
  );
  const presenterSuffix = new RegExp(
    `Contents[\\\\/]MacOS[\\\\/]${MAC_CUA_PIP_PRESENTER_EXECUTABLE_NAME}$`,
    "u",
  );
  assert.match(fixture.compileCalls[0].targetPath, presenterSuffix);
  assert.ok(fixture.executableArchReads.some((path) => presenterSuffix.test(path)));

  const plist = await readFile(resolve(result.appRoot, "Contents/Info.plist"), "utf8");
  assert.match(plist, /<string>dev\.lcode\.cua-helper<\/string>/u);
  assert.match(plist, /<key>CFBundleShortVersionString<\/key>\s*<string>3\.14\.2<\/string>/u);
  assert.match(
    plist,
    new RegExp(
      `<key>CFBundleVersion<\\/key>\\s*<string>${result.manifest.buildVersion.replaceAll(".", "\\.")}<\\/string>`,
      "u",
    ),
  );
  assert.match(plist, /<key>LSMinimumSystemVersion<\/key>\s*<string>12\.0<\/string>/u);
  assert.match(plist, /<key>LSUIElement<\/key>\s*<true\/>/u);
  await assert.doesNotReject(
    readFile(
      resolve(
        result.runtimeRoot,
        "node_modules/@crowecawcaw/xa11y-darwin-arm64/xa11y.darwin-arm64.node",
      ),
    ),
  );
  await assert.rejects(
    readFile(
      resolve(result.runtimeRoot, "node_modules/@crowecawcaw/xa11y-darwin-x64/package.json"),
    ),
    { code: "ENOENT" },
  );

  const manifestPath = resolve(result.appRoot, "Contents/Resources/runtime-manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.deepEqual(manifest, result.manifest);
  await signingFixture.verifyMacCuaIcon(result.appRoot, plist, manifest);
  assert.ok(manifest.files.some((file) => file.path === "Contents/MacOS/LCode Computer Use"));
  assert.ok(manifest.files.some((file) => file.path === manifest.presenter));
  assert.ok(manifest.files.some((file) => file.path.endsWith("xa11y.darwin-arm64.node")));
  assert.ok(manifest.signedMutablePaths.includes("Contents/MacOS/LCode Computer Use"));
  assert.ok(manifest.signedMutablePaths.includes(manifest.presenter));
  assert.ok(manifest.signedMutablePaths.some((path) => path.endsWith(".node")));
  for (const file of manifest.files) {
    assert.equal(
      file.sha256,
      sha256(await readFile(resolve(result.appRoot, ...file.path.split("/")))),
    );
  }
});

test("macOS staging is a no-op for another platform before validating build inputs", async () => {
  assert.deepEqual(await stageMacCuaHelperApp({ electronPlatformName: "linux" }), {
    staged: false,
  });
});

test("re-signing may replace bundle CodeResources while runtime hashes remain enforced", async (t) =>
  signingFixture.verifyMacCuaSignatureRewrite(await createFixture(t)));

test("macOS staging rejects unpinned or wrong-architecture Node inputs", async (t) => {
  const fixture = await createFixture(t);
  await assert.rejects(
    stageMacCuaHelperApp({ ...fixture, nodeSha256: undefined }),
    /LCODE_CUA_MAC_NODE_SHA256/u,
  );
  await assert.rejects(
    stageMacCuaHelperApp({ ...fixture, readExecutableArchs: async () => ["x86_64"] }),
    /does not contain arm64/u,
  );
});

test("PiP sealing precedes manifest hashing for both macOS architectures", async (t) => {
  for (const arch of ["x64", "arm64"]) {
    const fixture = await createFixture(t);
    const result = await stageMacCuaHelperApp({
      ...fixture,
      targetPlatform: { os: "darwin", arch, key: `darwin-${arch}` },
      readExecutableArchs: async (path) => {
        fixture.executableArchReads.push(path);
        return [arch];
      },
    });
    assert.equal(result.manifest.arch, arch);
    await signingFixture.verifyMacPermissionBinding(result, arch);
    assert.equal(
      result.nativePackageName,
      arch === "x64" ? X64_NATIVE_PACKAGE : ARM64_NATIVE_PACKAGE,
    );
    assert.equal(fixture.compileCalls[0].targetArch, arch);
    assert.equal(
      fixture.compileCalls[0].targetTriple,
      `${arch === "x64" ? "x86_64" : arch}-apple-macos12.0`,
    );
    const presenter = await readFile(result.presenterPath);
    assert.match(presenter.toString(), /PiP presenter fixturead-hoc sealed/u);
    assert.equal(
      result.manifest.files.find((file) => file.path === result.manifest.presenter)?.sha256,
      sha256(presenter),
    );
  }
});

test("failed PiP signing or verification preserves the previous Helper and removes staging", async (t) => {
  for (const failureIndex of [0, 1]) {
    const fixture = await createFixture(t);
    const installed = await stageMacCuaHelperApp(fixture);
    const previous = await readFile(installed.presenterPath);
    const manifestPath = resolve(installed.appRoot, "Contents/Resources/runtime-manifest.json");
    const previousManifest = await readFile(manifestPath);
    const calls = [];
    await assert.rejects(
      stageMacCuaHelperApp({
        ...fixture,
        sealExecutable: async (path) => {
          if (basename(path) !== MAC_CUA_PIP_PRESENTER_EXECUTABLE_NAME) {
            return fixture.sealExecutable(path);
          }
          await signMacExecutable(path, {
            run: async (_command, args) => {
              calls.push(args);
              if (calls.length === failureIndex + 1) throw new Error("PiP seal rejected");
            },
          });
        },
      }),
      /PiP seal rejected/u,
    );
    assert.equal(calls.length, failureIndex + 1);
    assert.deepEqual(await readFile(installed.presenterPath), previous);
    assert.deepEqual(await readFile(manifestPath), previousManifest);
    assert.deepEqual(await readdir(dirname(installed.appRoot)), [MAC_CUA_HELPER_APP_NAME]);
  }
});

test(
  "macOS stages a real SEA and Swift PiP and launches the Helper after nested signing",
  { skip: process.platform !== "darwin" },
  async (t) => signingFixture.verifyNativeMacCuaSigning(await createFixture(t)),
);

test("macOS staging fails closed when the PiP presenter is missing or has the wrong arch", async (t) => {
  const missingFixture = await createFixture(t);
  await assert.rejects(
    stageMacCuaHelperApp({ ...missingFixture, compilePipPresenter: async () => {} }),
    /compiled PiP presenter is missing/u,
  );

  const wrongArchFixture = await createFixture(t);
  // stager 传入 realpath；macOS 临时目录别名与 Windows junction 不能被误判为 PiP。
  const nodePath = await realpath(wrongArchFixture.nodeExecutablePath);
  await assert.rejects(
    stageMacCuaHelperApp({
      ...wrongArchFixture,
      readExecutableArchs: async (path) => (path === nodePath ? ["arm64"] : ["x86_64"]),
    }),
    /must contain only arm64/u,
  );
});

test("failed PiP presenter compilation preserves the previously staged Helper.app", async (t) => {
  const fixture = await createFixture(t);
  const installed = await stageMacCuaHelperApp(fixture);
  const markerPath = resolve(installed.appRoot, "Contents/Resources/preserved.txt");
  await writeFile(markerPath, "old helper");

  await assert.rejects(
    stageMacCuaHelperApp({ ...fixture, compilePipPresenter: async () => {} }),
    /compiled PiP presenter is missing/u,
  );
  assert.equal(await readFile(markerPath, "utf8"), "old helper");
});

test("macOS Helper build version is stable, numeric, and changes with build identity", () => {
  const first = createMacCuaBuildVersion("commit-a:2026-09-23T00:00:00.000Z");
  assert.match(first, /^\d+\.\d+\.\d+$/u);
  assert.equal(first, createMacCuaBuildVersion("commit-a:2026-09-23T00:00:00.000Z"));
  assert.notEqual(first, createMacCuaBuildVersion("commit-b:2026-09-23T00:00:00.000Z"));
});

test("a failed SEA seal preserves the previously staged Helper", async (t) => {
  const fixture = await createFixture(t);
  const installed = await stageMacCuaHelperApp(fixture);
  const previous = await readFile(installed.executablePath);
  await assert.rejects(
    stageMacCuaHelperApp({
      ...fixture,
      sealExecutable: async () => {
        throw new Error("seal rejected");
      },
    }),
    /seal rejected/,
  );
  assert.deepEqual(await readFile(installed.executablePath), previous);
});

test("SEA bootstrap binds the fixed bundle and verifies the runtime before importing it", () => {
  const source = createMacCuaSeaBootstrapSource();
  assert.match(source, /dev\.lcode\.cua-helper/u);
  assert.match(source, /runtime file set changed/u);
  assert.match(source, /LCODE_CUA_HELPER_ADDON/u);
  assert.match(source, new RegExp(MAC_CUA_PIP_PRESENTER_ENV, "u"));
  assert.match(source, new RegExp(MAC_CUA_PIP_PRESENTER_EXECUTABLE_NAME, "u"));
  assert.match(source, /manifest\.presenter !== expectedPresenter/u);
  assert.match(source, /!mutable\.has\(expectedPresenter\)/u);
  assert.match(source, /parseHelperArguments/u);
});

test("Swift PiP presenter is stdin-only, bounded, acknowledges applied updates, and non-activating", async () => {
  const source = await readFile(
    resolve(import.meta.dirname, "../native/macos-cua-pip-presenter/main.swift"),
    "utf8",
  );
  assert.match(source, /FileHandle\.standardInput/u);
  assert.match(source, /FileHandle\.standardError/u);
  assert.match(source, /maxInputLineBytes/u);
  assert.match(source, /maxPngBytes/u);
  assert.match(source, /maxCommandIdBytes/u);
  assert.match(source, /private var commandInFlight = false/u);
  assert.match(source, /handle\.readabilityHandler = nil/u);
  assert.match(source, /func resumeAfterApplied\(\)/u);
  assert.match(
    source,
    /let id = try requireCommandId\(object\["id"\]\)[\s\S]*guard let type = object\["type"\] as\? String/u,
  );
  assert.match(
    source,
    /let requiredKeys: Set<String> = \["id", "type", "pngBase64", "width", "height"\]/u,
  );
  assert.match(source, /guard keys == Set\(\["id", "type"\]\)/u);
  assert.match(source, /styleMask: \[\.borderless, \.nonactivatingPanel\]/u);
  assert.match(source, /panel\.isFloatingPanel = true/u);
  assert.match(source, /override var canBecomeKey: Bool \{ false \}/u);
  assert.match(source, /private let applicationDelegate = PresenterApplicationDelegate\(\)/u);
  assert.match(source, /setActivationPolicy\(\.accessory\)/u);
  assert.ok(source.includes('Data("{\\"type\\":\\"ready\\",\\"version\\":1}\\n".utf8)'));
  assert.ok(source.includes(String.raw`Data("{\"id\":\"\(id)\",\"type\":\"applied\"}\n".utf8)`));
  assert.ok(
    source.includes(
      String.raw`Data("{\"id\":\"\(id)\",\"type\":\"error\",\"error\":\"invalid_command\"}\n".utf8)`,
    ),
  );
  assert.match(source, /try controller\.show[\s\S]*writeApplied\(id: id\)/u);
  assert.match(source, /writeApplied\(id: id\)[\s\S]*reader\?\.resumeAfterApplied\(\)/u);
  assert.match(
    source,
    /controller\.hide\(\)[\s\S]*writeApplied\(id: id\)[\s\S]*reader\?\.resumeAfterApplied\(\)/u,
  );
  assert.match(source, /controller\.close\(\)[\s\S]*writeApplied\(id: appliedId\)/u);
  assert.doesNotMatch(
    source,
    /URLSession|Network|NWConnection|FileManager|Data\(contentsOf:|makeKeyAndOrderFront|NSApp\.activate/u,
  );
});
