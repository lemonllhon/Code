import { lstat, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import semver from "semver";

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** 只回收已由当前运行版本证明安装完成的更新缓存，未来待安装版本仍由 updater 持有。 */
export async function cleanupInstalledUpdateCache(
  directory: string,
  installedVersion: string,
  keepInstalledFor?: "mac",
): Promise<void> {
  const current = semver.valid(installedVersion);
  if (!current) return;
  const root = resolve(directory);
  try {
    const rootInfo = await lstat(root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const [, platform, version] = /^(mac|win|linux)-(.+)$/u.exec(entry.name) ?? [];
      if (!entry.isDirectory() || !version || !semver.valid(version)) continue;
      // 只保留与当前运行版本匹配的一份 DMG 作为下次差量基线，旧 DMG 由启动清理回收。
      if (keepInstalledFor === platform && version === current) continue;
      if (semver.gt(version, current)) continue;
      const target = join(root, entry.name);
      if (dirname(target) !== root) continue;
      const info = await lstat(target).catch((error: unknown) => {
        if (isMissing(error)) return undefined;
        throw error;
      });
      if (info?.isDirectory() && !info.isSymbolicLink())
        await rm(target, { recursive: true, force: true });
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}
