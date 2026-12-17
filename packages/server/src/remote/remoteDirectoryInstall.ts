import { buildRemoteChmodExecutableCommand, buildRemoteMoveCommand } from "./deployShared.js";
import { quotePosixPathArg } from "./posixShell.js";

export interface DirectoryInstall {
  componentId: string;
  sourceRelativePath: string;
  remoteDir: string;
  requiredRelativePaths?: string[];
  executableRelativePaths?: string[];
  /**
   * 替换目标目录前，若目标目录中已存在独立维护的子目录且新 staging 中未携带，
   * 先原子迁入新 staging（例如 glm/packages 刷新时保留独立版本管理的 language-servers）。
   */
  preserveExistingSubdirs?: string[];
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

export function preserveExistingSubdirs(
  remoteDir: string,
  stagingRoot: string,
  params: DirectoryInstall,
): string[] {
  const subdirs = params.preserveExistingSubdirs ?? [];
  return subdirs.map((subdir) => {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/u.test(subdir)) {
      throw new Error(`Invalid preserved subdirectory name: ${subdir}`);
    }
    const existingSubdir = `${remoteDir}/${subdir}`;
    const targetSubdir = `${stagingRoot}/${subdir}`;
    return `if [ -e ${quotePosixPathArg(existingSubdir)} ] && [ ! -e ${quotePosixPathArg(targetSubdir)} ]; then ${buildRemoteMoveCommand(existingSubdir, targetSubdir)}; fi`;
  });
}
