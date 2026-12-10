import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { WorktreeScope } from "../contract.js";
import { isAbsolute, join } from "node:path";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";
import {
  DEFAULT_WORKTREE_MANAGEMENT_SETTINGS,
  worktreeManagementSettingsSchema,
} from "@lcode/shared";
import type { WorktreeManagementSettings } from "@lcode/shared";

export function createWorktreeManagementSettings(dataDir: string) {
  const file = (scope?: WorktreeScope) =>
    join(
      dataDir,
      scope
        ? `management-${createHash("sha256")
            .update(scope.workspaceIdentity?.trim() || scope.workspacePath)
            .digest("hex")}.json`
        : "management.json",
    );
  async function readOverrides(
    scope?: WorktreeScope,
  ): Promise<Partial<WorktreeManagementSettings>> {
    try {
      return worktreeManagementSettingsSchema
        .partial()
        .parse(JSON.parse(await readFile(file(scope), "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }
  async function getManagementSettings(scope?: WorktreeScope): Promise<WorktreeManagementSettings> {
    return worktreeManagementSettingsSchema.parse({
      ...(scope ? await getManagementSettings() : DEFAULT_WORKTREE_MANAGEMENT_SETTINGS),
      ...(await readOverrides(scope)),
    });
  }
  return {
    getManagementSettings,
    updateManagementSettings: (patch: Partial<WorktreeManagementSettings>, scope?: WorktreeScope) =>
      withFileLock(file(scope), async () => {
        const next = worktreeManagementSettingsSchema.parse({
          ...(await getManagementSettings(scope)),
          ...patch,
        });
        if (
          next.rootDirectory &&
          (!isAbsolute(next.rootDirectory) || /[\0\r\n]/.test(next.rootDirectory))
        )
          throw new Error("Worktree root must be an absolute path without control characters");
        // 项目只保存显式覆盖项，避免一次保存把其它 Host 默认值永久冻结。
        await atomicWritePrivateTextFile(
          file(scope),
          `${JSON.stringify(scope ? { ...(await readOverrides(scope)), ...patch } : next)}\n`,
        );
        return next;
      }),
  };
}
