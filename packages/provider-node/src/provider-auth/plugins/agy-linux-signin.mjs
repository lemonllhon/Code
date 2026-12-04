import { readFile, access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const unreadable = () => ({ state: "unknown", issue: "OAUTH_AGY_KEYRING_REQUIRED" });
async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const defaultIo = { readFile, exists, homedir };
let hostFileBackedMarkerPromise;

async function detectHostFileBackedMarker(io) {
  return (
    (await io.exists("/.dockerenv")) ||
    (await io.exists("/run/.containerenv")) ||
    /microsoft/i.test(await io.readFile("/proc/sys/kernel/osrelease", "utf8").catch(() => ""))
  );
}

/** 仅在测试中重置宿主机静态探针缓存。 */
export function resetLinuxHostMarkerCacheForTests() {
  hostFileBackedMarkerPromise = undefined;
}

/** agy 在 SSH / WSL / 容器中使用文件；不能在钥匙环锁定时误读另一个账号的旧文件。 */
export async function readLinuxAgySignIn({ env, exec }, io = defaultIo) {
  // 根因：容器/WSL 标记文件和 /proc/sys/kernel/osrelease 在进程生命周期内不变，每次凭据检查重复读盘徒增延迟。
  // 修复依据：生产默认 IO 下单次探测并缓存静态宿主机标记；动态环境变量和自定义测试 IO 仍每次实时读取。
  const envFileBacked = Boolean(
    !env.DBUS_SESSION_BUS_ADDRESS ||
    env.SSH_CONNECTION ||
    env.SSH_TTY ||
    env.WSL_DISTRO_NAME ||
    env.WSL_INTEROP ||
    env.container,
  );
  const fileBacked =
    envFileBacked ||
    (io === defaultIo
      ? await (hostFileBackedMarkerPromise ??= detectHostFileBackedMarker(defaultIo))
      : await detectHostFileBackedMarker(io));
  if (fileBacked) {
    try {
      return {
        raw: await io.readFile(
          join(env.HOME || io.homedir(), ".gemini", "antigravity-cli", "antigravity-oauth-token"),
          "utf8",
        ),
      };
    } catch (error) {
      return { state: error?.code === "ENOENT" ? "missing" : "unknown" };
    }
  }
  // search 不传 --unlock，后台身份/额度检查不会触发系统解锁；命令仅查 go-keyring 的两个精确属性。
  const result = await exec("secret-tool", [
    "search",
    "--all",
    "service",
    "gemini",
    "username",
    "antigravity",
  ]);
  if (result.code !== 0) return unreadable();
  const output = String(result.stdout ?? "").replaceAll("\r\n", "\n");
  if (!output.trim()) return { state: "missing" };
  // 多 collection 的匹配项不能猜选账号；锁定项没有 secret 字段，保持 unknown 并给出准备提示。
  if ([...output.matchAll(/^\[[^\n]+\]$/gm)].length !== 1) return unreadable();
  const match =
    /^\[[^\n]+\]\nlabel = [^\n]*\nsecret = ([\s\S]*)\ncreated = [^\n]*\nmodified = [^\n]*(?:\nschema = [^\n]*)?\n?$/.exec(
      output,
    );
  return match ? { raw: match[1] } : unreadable();
}
