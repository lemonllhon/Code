import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execCommand } from "../../../scripts/spawn-command.mjs";
import { prepareMacLauncher, verifyMacLauncher } from "./macos-launcher-uuid.mjs";

function launcherBundles(appPath, identity) {
  return [
    { appPath, bundleId: identity.appId, executable: identity.productName },
    ...["", " (Plugin)", " (GPU)", " (Renderer)"].map((suffix) => ({
      appPath: join(
        appPath,
        "Contents",
        "Frameworks",
        `${identity.productName} Helper${suffix}.app`,
      ),
      bundleId: `${identity.appId}.helper${suffix ? `.${suffix.slice(2, -1)}` : ""}`,
      executable: `${identity.productName} Helper${suffix}`,
    })),
  ];
}

async function readLaunchers(resourcesDir, identity, run) {
  const appPath = resolve(resourcesDir, "../..");
  const launchers = await Promise.all(
    launcherBundles(appPath, identity).map(async (bundle) => {
      const { stdout } = await run(
        "/usr/bin/plutil",
        ["-convert", "json", "-o", "-", join(bundle.appPath, "Contents", "Info.plist")],
        { timeout: 10_000, maxBuffer: 1024 * 1024 },
      );
      const plist = JSON.parse(stdout);
      if (
        plist.CFBundleIdentifier !== bundle.bundleId ||
        plist.CFBundleExecutable !== bundle.executable
      ) {
        throw new Error(`macOS launcher plist identity mismatch: ${bundle.bundleId}`);
      }
      const executablePath = join(bundle.appPath, "Contents", "MacOS", bundle.executable);
      return { ...bundle, executablePath, bytes: await readFile(executablePath) };
    }),
  );
  return { appPath, launchers };
}

export async function prepareMacAppIdentity({
  electronPlatformName,
  resourcesDir,
  identity,
  run = execCommand,
}) {
  if (electronPlatformName !== "darwin") return;
  const { launchers } = await readLaunchers(resourcesDir, identity, run);
  // 修复依据：旧包只重命名 Electron，LC_UUID 和签名标识仍与其他 Electron 应用共用。
  // 所有输入先校验再写入；UUID 只在签名前修改，签名仍由 builder 原有链路统一完成。
  const prepared = launchers.map((launcher) => ({
    ...launcher,
    prepared: prepareMacLauncher(launcher.bytes, {
      appId: identity.appId,
      bundleId: launcher.bundleId,
    }),
  }));
  for (const launcher of prepared) {
    if (!launcher.bytes.equals(launcher.prepared))
      await writeFile(launcher.executablePath, launcher.prepared);
  }
}

export async function verifyMacAppIdentity({
  electronPlatformName,
  resourcesDir,
  identity,
  requireAdhoc = true,
  run = execCommand,
}) {
  if (electronPlatformName !== "darwin") return;
  const { appPath, launchers } = await readLaunchers(resourcesDir, identity, run);
  const records = launchers.map((launcher) => ({
    bundleId: launcher.bundleId,
    executablePath: launcher.executablePath,
    slices: verifyMacLauncher(
      launcher.bytes,
      { appId: identity.appId, bundleId: launcher.bundleId },
      { requireAdhoc },
    ),
  }));
  // 静态 Identifier/UUID 正确仍不代表签名封印有效；最终只读验签必须覆盖嵌套代码和主 app。
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], {
    timeout: 120_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return { appPath, launchers: records };
}
