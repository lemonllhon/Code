import { z } from "zod";

// Windows 会将尾随点、空格和保留设备名解释成其他目标。确认框和启动器必须使用同一条明确路径。
export function localWindowsPath(value: string): string | null {
  const path = value.replaceAll("/", "\\");
  if (!/^[a-zA-Z]:\\/.test(path) || path.length > 32767) return null;
  const parts = path.slice(3).split("\\");
  if (parts.at(-1) === "") parts.pop();
  for (const part of parts) {
    if (
      !part ||
      /[. ]$/u.test(part) ||
      /[<>:"|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(part) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/iu.test(part)
    )
      return null;
  }
  return path.slice(0, 3) + parts.join("\\");
}

export function isWorkspaceExecutable(workspacePath: string, path: string): boolean {
  if (!/[^\\/]\.exe$/i.test(path)) return false;
  const root = localWindowsPath(workspacePath);
  const file = localWindowsPath(path);
  if (!root || !file) return false;
  const prefix = root.endsWith("\\") ? root : root + "\\";
  return file.toLowerCase().startsWith(prefix.toLowerCase());
}

export const workspaceExecutableRequestSchema = z
  .strictObject({ workspacePath: z.string(), path: z.string() })
  .refine(({ workspacePath, path }) => isWorkspaceExecutable(workspacePath, path));

export type WorkspaceExecutableRequest = z.infer<typeof workspaceExecutableRequestSchema>;
export type WorkspaceExecutableResult = "started" | "canceled" | "failed";
