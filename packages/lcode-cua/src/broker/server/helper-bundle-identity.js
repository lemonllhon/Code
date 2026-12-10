import { realpath, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { readMacExecutableArchs } from "./macos-executable-archs.js";
import { execFileResult, helperError, nonEmptyString } from "./server-shared.js";

async function defaultReadPlistValue(infoPlistPath, key) {
  const { stdout } = await execFileResult("/usr/bin/plutil", [
    "-extract",
    key,
    "raw",
    "-o",
    "-",
    infoPlistPath,
  ]);
  return stdout.trim();
}

async function optionalPlistValue(readPlistValue, infoPlistPath, key) {
  try {
    const value = await readPlistValue(infoPlistPath, key);
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

function assertBundleExecutableName(value) {
  const executable = nonEmptyString(value, "CFBundleExecutable");
  if (basename(executable) !== executable || executable === "." || executable === "..") {
    throw helperError("Helper CFBundleExecutable is unsafe.", "invalid_helper_bundle");
  }
  return executable;
}

export function isPathInside(parentPath, childPath) {
  const result = relative(resolve(parentPath), resolve(childPath));
  return result === "" || (!result.startsWith(`..${sep}`) && result !== "..");
}

export async function resolveHelperPermissionSubjectIdentity(appPath, options = {}) {
  const platform = options.platform ?? process.platform;
  const dependencies = options.dependencies ?? options;
  if (platform !== "darwin" && typeof dependencies.readPlistValue !== "function") {
    throw helperError(
      "Computer Use Helper permission identity is only available on macOS.",
      "unsupported_platform",
    );
  }
  const resolveRealPath = dependencies.realpath ?? realpath;
  const readPathStat = dependencies.stat ?? stat;
  const readPlistValue = dependencies.readPlistValue ?? defaultReadPlistValue;
  const canonicalAppPath = await resolveRealPath(nonEmptyString(appPath, "Helper app path"));
  const appStat = await readPathStat(canonicalAppPath);
  if (!appStat.isDirectory?.() || !canonicalAppPath.toLowerCase().endsWith(".app")) {
    throw helperError(
      "Computer Use Helper path is not an application bundle.",
      "invalid_helper_bundle",
    );
  }
  const infoPlistPath = await resolveRealPath(join(canonicalAppPath, "Contents", "Info.plist"));
  if (!isPathInside(canonicalAppPath, infoPlistPath)) {
    throw helperError(
      "Computer Use Helper Info.plist escapes its bundle.",
      "invalid_helper_bundle",
    );
  }
  const infoPlistStat = await readPathStat(infoPlistPath);
  if (!infoPlistStat.isFile?.()) {
    throw helperError(
      "Computer Use Helper Info.plist is not a regular file.",
      "invalid_helper_bundle",
    );
  }
  const executableName = assertBundleExecutableName(
    await readPlistValue(infoPlistPath, "CFBundleExecutable"),
  );
  const executablePath = await resolveRealPath(
    join(canonicalAppPath, "Contents", "MacOS", executableName),
  );
  if (!isPathInside(canonicalAppPath, executablePath)) {
    throw helperError(
      "Computer Use Helper executable escapes its bundle.",
      "invalid_helper_bundle",
    );
  }
  const executableStat = await readPathStat(executablePath);
  if (!executableStat.isFile?.()) {
    throw helperError(
      "Computer Use Helper executable is not a regular file.",
      "invalid_helper_bundle",
    );
  }
  const bundleId = nonEmptyString(
    await readPlistValue(infoPlistPath, "CFBundleIdentifier"),
    "CFBundleIdentifier",
  );
  const displayName =
    (await optionalPlistValue(readPlistValue, infoPlistPath, "CFBundleDisplayName")) ??
    (await optionalPlistValue(readPlistValue, infoPlistPath, "CFBundleName")) ??
    basename(canonicalAppPath, ".app");
  const version = await optionalPlistValue(
    readPlistValue,
    infoPlistPath,
    "CFBundleShortVersionString",
  );
  const buildVersion = await optionalPlistValue(readPlistValue, infoPlistPath, "CFBundleVersion");
  return {
    appPath: canonicalAppPath,
    executablePath,
    displayName,
    bundleId,
    ...(version ? { version } : {}),
    ...(buildVersion ? { buildVersion } : {}),
  };
}

async function readCodeSignatureDetails(appPath) {
  try {
    const result = await execFileResult("/usr/bin/codesign", ["-d", "--verbose=4", appPath]);
    return `${result.stdout}\n${result.stderr}`;
  } catch (error) {
    const output = `${error?.stdout ?? ""}\n${error?.stderr ?? ""}`.trim();
    if (output) return output;
    throw error;
  }
}

export const defaultCuaHelperVerifierDependencies = Object.freeze({
  readExecutableArchs: readMacExecutableArchs,
  async verifyCodeSignature(appPath) {
    await execFileResult("/usr/bin/codesign", [
      "--verify",
      "--deep",
      "--strict",
      "--verbose=2",
      appPath,
    ]);
  },
  async verifyTeamIdentifier(appPath, expectedTeamIdentifier) {
    const details = await readCodeSignatureDetails(appPath);
    const actual = /^TeamIdentifier=(.+)$/mu.exec(details)?.[1]?.trim();
    if (!actual || actual === "not set") {
      throw helperError(
        "Computer Use Helper signature has no TeamIdentifier.",
        "signature_invalid",
      );
    }
    if (expectedTeamIdentifier && actual !== expectedTeamIdentifier) {
      throw helperError(
        "Computer Use Helper TeamIdentifier does not match LCode.",
        "signature_invalid",
      );
    }
    return actual;
  },
  async verifyGatekeeper(appPath) {
    await execFileResult("/usr/sbin/spctl", [
      "--assess",
      "--type",
      "execute",
      "--verbose=4",
      appPath,
    ]);
  },
  resolveIdentity: resolveHelperPermissionSubjectIdentity,
  async copyBundle(source, destination) {
    await execFileResult("/usr/bin/ditto", ["--rsrc", "--extattr", source, destination]);
  },
});
