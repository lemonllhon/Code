import { join } from "node:path";
import { homedir } from "node:os";

export const quickPreparationError = (code = "OAUTH_AWS_QUICK_DESKTOP_REQUIRED") =>
  Object.assign(new Error(code), { code });
export function quickAgentCandidates(
  platform = process.platform,
  env = process.env,
  home = homedir(),
) {
  const exe = platform === "win32" ? "quickwork-agent.exe" : "quickwork-agent";
  const dirs =
    platform === "win32"
      ? [
          env.LOCALAPPDATA && join(env.LOCALAPPDATA, "quickwork", "agent"),
          env.APPDATA && join(env.APPDATA, "quickwork", "agent"),
          env.APPDATA && join(env.APPDATA, "Amazon Quick", "agent"),
        ]
      : platform === "darwin"
        ? [
            join(home, "Library", "Application Support", "quickwork", "agent"),
            join(home, "Library", "Application Support", "Amazon Quick", "agent"),
            "/Applications/Amazon Quick.app/Contents/Resources/agent",
            "/Applications/Amazon Quick.app/Contents/Resources",
          ]
        : [
            join(env.XDG_CONFIG_HOME || join(home, ".config"), "quickwork", "agent"),
            join(env.XDG_DATA_HOME || join(home, ".local", "share"), "quickwork", "agent"),
            "/opt/quickwork/agent",
            "/usr/lib/quickwork/agent",
          ];
  return dirs.filter(Boolean).map((dir) => join(dir, exe));
}
export function chooseQuickCredential(credentials, active) {
  const candidates = active
    ? credentials.filter((c) => c.target.endsWith("-" + active))
    : credentials;
  if (candidates.length > 1 || (active && !candidates.length))
    throw quickPreparationError("OAUTH_AWS_QUICK_KEYRING_REQUIRED");
  return candidates[0];
}
