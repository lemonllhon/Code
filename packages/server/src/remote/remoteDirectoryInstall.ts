import { buildRemoteChmodExecutableCommand } from "./deployShared.js";

export interface DirectoryInstall {
  componentId: string;
  sourceRelativePath: string;
  remoteDir: string;
  requiredRelativePaths?: string[];
  executableRelativePaths?: string[];
  forceRefresh?: boolean;
}

export function requiredFiles(params: DirectoryInstall) {
  const executables = params.executableRelativePaths ?? [];
  for (const file of executables) {
    if (!file.split("/").every((segment) => /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/u.test(segment)))
      throw new Error("Invalid relative executable path");
  }
  return [...(params.requiredRelativePaths ?? []), ...executables];
}

export function makeExecutable(root: string, params: DirectoryInstall) {
  // Windows 中转会丢失 POSIX 模式，须在替换旧目录之前恢复构建时标记的入口。
  return (params.executableRelativePaths ?? []).map((file) =>
    buildRemoteChmodExecutableCommand(`${root}/${file}`),
  );
}
