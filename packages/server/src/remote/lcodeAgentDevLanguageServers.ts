import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  buildRemoteAgentOfficialPluginSourceRelativePath,
  buildRemoteLanguageServerSourceRelativePath,
  REMOTE_LANGUAGE_SERVER_PORTABLE_REQUIRED_RELATIVE_PATHS as portableFiles,
  REMOTE_LANGUAGE_SERVER_PROGRAMS as nativePrograms,
} from "./lcodeAgentOfficialPluginAssets.js";

async function readMetadata(path: string): Promise<{ version?: unknown; target?: unknown } | null> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

async function isFile(root: string, file: string): Promise<boolean> {
  return (await lstat(join(root, file)).catch(() => null))?.isFile() ?? false;
}

async function availablePrograms(root: string, platformArch: string): Promise<string[]> {
  if ((await readMetadata(join(root, "manifest.json")))?.target !== platformArch) return [];
  const available: string[] = [];
  for (const file of nativePrograms) {
    if (await isFile(root, file)) available.push(file);
  }
  return available;
}

export interface DevelopmentLanguageServers {
  root: string;
  members: string[];
  executables: string[];
}

export async function resolveDevelopmentLanguageServers(params: {
  repoRoot: string;
  localBundlePath: string;
  runtimeResourceDir: string;
  platformArch: string;
}): Promise<DevelopmentLanguageServers> {
  const { repoRoot, localBundlePath, platformArch } = params;
  const dist = join(dirname(localBundlePath), "packages/language-servers");
  const version = (await readMetadata(join(repoRoot, "package.json")))?.version;
  const supported = /^(linux|darwin)-(x64|arm64)$/u.test(platformArch);
  if (supported && typeof version === "string" && /^[\w.+-]+$/u.test(version)) {
    const releaseBase = join(repoRoot, "packages/desktop/mock-cdn/releases", version);
    const prebuiltCandidates = [
      join(releaseBase, buildRemoteLanguageServerSourceRelativePath(platformArch)),
      join(
        releaseBase,
        buildRemoteAgentOfficialPluginSourceRelativePath(params),
        "language-servers",
      ),
    ];
    for (const prebuilt of prebuiltCandidates) {
      const executables = await availablePrograms(prebuilt, platformArch);
      if (
        executables.length === nativePrograms.length &&
        (await Promise.all(portableFiles.map((file) => isFile(prebuilt, file)))).every(Boolean)
      ) {
        return { root: prebuilt, members: (await readdir(prebuilt)).sort(), executables };
      }
    }
  }

  // 构建机的原生目录不能混入其他 OS/CPU 的包。原样保留清单，CLI 仍能发现可移植服务。
  const executables = supported ? await availablePrograms(dist, platformArch) : [];
  const members = (await readdir(dist))
    .filter((name) => {
      const program = nativePrograms.find((path) => path.startsWith(`${name}/`));
      return !program || executables.includes(program);
    })
    .sort();
  return { root: dist, members, executables };
}
