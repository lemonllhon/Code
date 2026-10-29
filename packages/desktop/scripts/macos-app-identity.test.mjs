import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { createRequire } from "node:module";
import { desktopProductIdentities } from "./desktop-product-identity.mjs";
import { fixtureLauncherBundles, writeLauncherApp } from "./macos-identity-fixtures.mjs";
import { prepareMacAppIdentity, verifyMacAppIdentity } from "./macos-app-identity.mjs";

const identity = desktopProductIdentities.production;

async function fixture(t, product = identity, signed = true) {
  const directory = await mkdtemp(join(tmpdir(), "lcode-mac-identity-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const appPath = join(directory, `${product.productName}.app`);
  const io = await writeLauncherApp(appPath, product, { signed });
  return {
    ...io,
    appPath,
    identity: product,
    electronPlatformName: "darwin",
    resourcesDir: join(appPath, "Contents", "Resources"),
  };
}

test("完整身份准备和只读验收覆盖全部启动器，正式与 Preview 互相隔离", async (t) => {
  const uuids = new Set();
  for (const product of Object.values(desktopProductIdentities)) {
    const options = await fixture(t, product);
    await prepareMacAppIdentity(options);
    const result = await verifyMacAppIdentity(options);
    assert.equal(result.launchers.length, 5);
    for (const launcher of result.launchers)
      for (const slice of launcher.slices) {
        assert.ok(!uuids.has(slice.uuid));
        uuids.add(slice.uuid);
      }
    const before = await Promise.all(
      fixtureLauncherBundles(options.appPath, product).map((b) =>
        readFile(join(b.appPath, "Contents", "MacOS", b.executable)),
      ),
    );
    await prepareMacAppIdentity(options);
    await verifyMacAppIdentity(options);
    const after = await Promise.all(
      fixtureLauncherBundles(options.appPath, product).map((b) =>
        readFile(join(b.appPath, "Contents", "MacOS", b.executable)),
      ),
    );
    assert.deepEqual(after, before);
  }
});

test("坏 plist、缺少 Helper 或损坏最后一个启动器时，前面的启动器不被修改", async (t) => {
  for (const failure of ["plist", "executable", "missing", "binary"]) {
    const options = await fixture(t);
    const mainPath = join(options.appPath, "Contents", "MacOS", identity.productName);
    const original = await readFile(mainPath);
    const last = fixtureLauncherBundles(options.appPath, identity).at(-1);
    const plist = options.metadata.get(join(last.appPath, "Contents", "Info.plist"));
    if (failure === "plist") plist.CFBundleIdentifier = "com.github.Electron.helper";
    if (failure === "executable") plist.CFBundleExecutable = "../escape";
    if (failure === "missing") await rm(join(last.appPath, "Contents", "MacOS", last.executable));
    if (failure === "binary")
      await writeFile(join(last.appPath, "Contents", "MacOS", last.executable), "invalid");
    await assert.rejects(prepareMacAppIdentity(options));
    assert.deepEqual(await readFile(mainPath), original);
  }
});

test("同一产品移动构建目录保持身份，最终门禁也检查 Helper 的 UUID 与签名标识", async (t) => {
  const first = await fixture(t);
  const second = await fixture(t);
  for (const options of [first, second]) await prepareMacAppIdentity(options);
  const a = await verifyMacAppIdentity(first);
  const b = await verifyMacAppIdentity(second);
  assert.deepEqual(
    a.launchers.map((l) => l.slices),
    b.launchers.map((l) => l.slices),
  );
  const helper = fixtureLauncherBundles(second.appPath, identity).at(-1);
  const path = join(helper.appPath, "Contents", "MacOS", helper.executable);
  const prepared = await readFile(path);
  const wrongUuid = Buffer.from(prepared);
  wrongUuid[192] ^= 1;
  await writeFile(path, wrongUuid);
  await assert.rejects(verifyMacAppIdentity(second), /UUID/u);
  const wrongId = Buffer.from(prepared);
  wrongId[620] ^= 1;
  await writeFile(path, wrongId);
  await assert.rejects(verifyMacAppIdentity(second), /Identifier/u);
});

test("保留 Electron 签名、原版 UUID 或 codesign 失败的产物不能通过验收", async (t) => {
  const options = await fixture(t, identity, false);
  await assert.rejects(verifyMacAppIdentity(options), /UUID/u);
  await prepareMacAppIdentity(options);
  await assert.rejects(verifyMacAppIdentity(options), /Identifier/u);
  const signed = await fixture(t);
  await prepareMacAppIdentity(signed);
  await assert.rejects(
    verifyMacAppIdentity({
      ...signed,
      run: async (command, args, opts) => {
        if (command.endsWith("codesign")) throw new Error("fixture verification failed");
        return signed.run(command, args, opts);
      },
    }),
    /fixture verification failed/u,
  );
});

test("非 Mac 平台不访问文件或调用 Mac 工具", async () => {
  for (const electronPlatformName of ["win32", "linux"])
    for (const operation of [prepareMacAppIdentity, verifyMacAppIdentity]) {
      await operation({
        electronPlatformName,
        resourcesDir: "/missing/resources",
        identity,
        run: () => assert.fail("Mac command on another platform"),
      });
    }
});

test(
  "macOS 实际编译、两种身份准备、嵌套 ad-hoc 签名及完整验签",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const exec = promisify(execFile);
    const directory = await mkdtemp(join(tmpdir(), "lcode-native-identity-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const source = join(directory, "launcher.c");
    const native = join(directory, "launcher");
    await writeFile(source, "int main(void) { return 0; }\n");
    await exec("xcrun", ["clang", source, "-o", native]);
    const { signAsync } = createRequire(import.meta.url)("@electron/osx-sign");
    const uuids = new Set();
    for (const product of Object.values(desktopProductIdentities)) {
      const appPath = join(directory, `${product.productName}.app`);
      await writeLauncherApp(appPath, product);
      for (const bundle of fixtureLauncherBundles(appPath, product)) {
        await cp(native, join(bundle.appPath, "Contents", "MacOS", bundle.executable));
        const plist = `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundle.id}</string><key>CFBundleExecutable</key><string>${bundle.executable}</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`;
        await writeFile(join(bundle.appPath, "Contents", "Info.plist"), plist);
      }
      const options = {
        electronPlatformName: "darwin",
        resourcesDir: join(appPath, "Contents", "Resources"),
        identity: product,
      };
      await prepareMacAppIdentity(options);
      await signAsync({
        app: appPath,
        identity: "-",
        identityValidation: false,
        platform: "darwin",
        preAutoEntitlements: false,
        gatekeeperAssess: false,
        strictVerify: true,
        optionsForFile: () => ({
          hardenedRuntime: false,
          timestamp: "none",
          entitlements: resolve(import.meta.dirname, "../build/entitlements.mac.plist"),
        }),
      });
      const result = await verifyMacAppIdentity(options);
      for (const launcher of result.launchers)
        for (const slice of launcher.slices) {
          assert.ok(!uuids.has(slice.uuid));
          uuids.add(slice.uuid);
        }
      const before = await readFile(join(appPath, "Contents", "MacOS", product.productName));
      await prepareMacAppIdentity(options);
      assert.deepEqual(
        await readFile(join(appPath, "Contents", "MacOS", product.productName)),
        before,
      );
      await verifyMacAppIdentity(options);
    }
  },
);
