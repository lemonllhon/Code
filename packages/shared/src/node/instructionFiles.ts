import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export function personalInstructionPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.HOME?.trim() || env.USERPROFILE?.trim() || homedir(), ".lcode", "AGENTS.md");
}

export async function findInstructionProjectRoot(startDir: string): Promise<string | null> {
  for (let current = resolve(startDir); current !== dirname(current); current = dirname(current)) {
    if (await stat(join(current, ".git")).catch(() => null)) return current;
  }
  return null;
}

export async function findWorkspaceInstructionFile(
  startDir: string,
  projectRoot: string | null,
  priorityFiles: readonly string[],
): Promise<{ filePath: string; fileName: string } | undefined> {
  for (let current = resolve(startDir); ; current = dirname(current)) {
    for (const fileName of priorityFiles) {
      const filePath = join(current, fileName);
      if ((await stat(filePath).catch(() => null))?.isFile()) return { filePath, fileName };
    }
    if (current === projectRoot || current === dirname(current)) return undefined;
  }
}
