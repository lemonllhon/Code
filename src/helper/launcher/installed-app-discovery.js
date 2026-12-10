import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const WINDOWS_START_APPS_SCRIPT = [
  "$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new()",
  "Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress",
].join("; ");
const MAC_APP_QUERY = "kMDItemContentType == 'com.apple.application-bundle'";

function parseWindowsStartApps(stdout, createError) {
  if (stdout.trim().length === 0) return [];
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw createError("LAUNCH_FAILED", "Windows Start Apps returned invalid data", {
      cause: error,
    });
  }
  return (Array.isArray(parsed) ? parsed : [parsed])
    .filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof entry.Name === "string" &&
        typeof entry.AppID === "string",
    )
    .map((entry) => ({ name: entry.Name.trim(), appId: entry.AppID.trim() }));
}

export async function discoverWindowsInstalledApps(run, signal, createError) {
  const result = await run({
    file: "powershell.exe",
    args: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      WINDOWS_START_APPS_SCRIPT,
    ],
    signal,
  });
  return parseWindowsStartApps(result.stdout, createError);
}

function cleanMetadataValue(value) {
  const trimmed = value.trim();
  return trimmed === "(null)" || trimmed.length === 0 ? undefined : trimmed;
}

export async function discoverMacOsInstalledApps(run, signal) {
  const result = await run({ file: "/usr/bin/mdfind", args: ["-0", MAC_APP_QUERY], signal });
  const paths = result.stdout.split("\0").filter((value) => value.endsWith(".app"));
  // 修复：限制 mdls 并发（最多 8 个 .app 同时查询）并单条容错。
  const entries = Array.from({ length: paths.length });
  let nextIndex = 0;
  const query = async (path, key) =>
    cleanMetadataValue(
      (await run({ file: "/usr/bin/mdls", args: ["-name", key, "-raw", path], signal })).stdout,
    );
  const worker = async () => {
    while (nextIndex < paths.length) {
      const i = nextIndex++;
      const path = paths[i];
      const [bundle, displayName] = await Promise.allSettled([
        query(path, "kMDItemCFBundleIdentifier"),
        query(path, "kMDItemDisplayName"),
      ]);
      const name = displayName.status === "fulfilled" ? displayName.value : undefined;
      entries[i] = {
        path,
        name: name ?? basename(path, ".app"),
        bundleId: bundle.status === "fulfilled" ? bundle.value : undefined,
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, paths.length) }, worker));
  return entries;
}

function desktopIdForPath(path, applicationsDirectory) {
  return path.slice(applicationsDirectory.length + 1).replace(/[\\/]/gu, "-");
}

function firstDesktopExecToken(command) {
  let token = "";
  let quote;
  let escaped = false;
  for (const character of command.trim()) {
    if (escaped) {
      token += character;
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (quote) {
      if (character === quote) quote = undefined;
      else token += character;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (/\s/u.test(character)) {
      break;
    } else {
      token += character;
    }
  }
  return token;
}

function parseDesktopEntry(source, path, applicationsDirectory) {
  let inDesktopEntry = false;
  const values = new Map();
  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.startsWith("[") && line.endsWith("]")) {
      inDesktopEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!inDesktopEntry || line.length === 0 || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (!values.has(key)) values.set(key, line.slice(separator + 1).trim());
  }
  if (
    values.get("Type") !== "Application" ||
    values.get("Hidden") === "true" ||
    values.get("NoDisplay") === "true" ||
    !values.get("Name") ||
    !values.get("Exec")
  ) {
    return undefined;
  }
  const executableToken = firstDesktopExecToken(values.get("Exec"));
  return {
    path,
    name: values.get("Name"),
    desktopId: desktopIdForPath(path, applicationsDirectory),
    executable: executableToken ? basename(executableToken) : undefined,
  };
}

async function desktopEntryPaths(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "EACCES") return [];
    throw error;
  }
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return desktopEntryPaths(path);
      return entry.isFile() && entry.name.endsWith(".desktop") ? [path] : [];
    }),
  );
  return nested.flat();
}

export async function discoverLinuxInstalledApps(env) {
  const dataHome = env.XDG_DATA_HOME || join(env.HOME || homedir(), ".local", "share");
  const dataDirs =
    env.XDG_DATA_DIRS === undefined
      ? ["/usr/local/share", "/usr/share"]
      : env.XDG_DATA_DIRS.split(":").filter(Boolean);
  const applicationDirectories = [dataHome, ...dataDirs].map((directory) =>
    join(directory, "applications"),
  );
  const pathGroups = await Promise.all(applicationDirectories.map(desktopEntryPaths));
  const selectedPaths = new Map();
  for (let index = 0; index < pathGroups.length; index += 1) {
    for (const path of pathGroups[index]) {
      const desktopId = desktopIdForPath(path, applicationDirectories[index]);
      const key = desktopId.normalize("NFKC").toLocaleLowerCase("en-US");
      // Bug 根因：XDG 用户目录优先于系统目录；先按路径身份选中覆盖项，才能让用户级
      // Hidden=true 墓碑同时压住系统项，而不是过滤墓碑后重新暴露系统应用。
      if (!selectedPaths.has(key)) {
        selectedPaths.set(key, { path, applicationsDirectory: applicationDirectories[index] });
      }
    }
  }
  const records = await Promise.all(
    [...selectedPaths.values()].map(async ({ path, applicationsDirectory }) => {
      try {
        return parseDesktopEntry(await readFile(path, "utf8"), path, applicationsDirectory);
      } catch (error) {
        if (error?.code === "ENOENT" || error?.code === "EACCES") return undefined;
        throw error;
      }
    }),
  );
  return records.filter(Boolean);
}
