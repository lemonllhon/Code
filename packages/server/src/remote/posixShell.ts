export function quotePosixShellArg(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** transport 启动协议固定用非 login POSIX Shell；用户的交互/Agent Shell 另行解析。 */
export function buildPosixShellArgs(command: string): string[] {
  return ["/bin/sh", "-c", command];
}

export function buildPosixShellExecCommand(command: string): string {
  return `/bin/sh -c ${quotePosixShellArg(command)}`;
}

export function quotePosixPathArg(path: string): string {
  if (path === "~") {
    return '"$HOME"';
  }

  if (path.startsWith("~/")) {
    return `"$HOME"${quotePosixShellArg(path.slice(1))}`;
  }

  return quotePosixShellArg(path);
}

export function resolvePosixHomePath(remotePath: string, homeDir: string): string {
  // HOME 被 profile 输出污染或未设置时，不能误把部署资源写到相对目录或其他账号目录。
  if (!homeDir.startsWith("/") || /[\r\n\0]/u.test(homeDir)) {
    throw new Error("Remote HOME must be an absolute POSIX path");
  }
  if (remotePath === "~") {
    return homeDir;
  }

  if (remotePath.startsWith("~/")) {
    return `${homeDir.replace(/\/$/, "")}/${remotePath.slice(2)}`;
  }

  return remotePath;
}

export function buildWriteLiteralFileCommand(targetPath: string, content: string): string {
  return `printf %s ${quotePosixShellArg(content)} > ${quotePosixPathArg(targetPath)}`;
}
