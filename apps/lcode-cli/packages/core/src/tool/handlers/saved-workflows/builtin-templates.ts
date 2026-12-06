import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SAVED_WORKFLOW_FILE_EXTENSION,
  isValidSavedWorkflowName,
  type BuiltinWorkflowTemplateEntry,
} from "@lcode/contracts";
import { parseSavedWorkflow } from "./frontmatter.js";

export interface BuiltinWorkflowTemplateDir {
  pluginName?: string;
  dir: string;
}

/**
 * 扫描启用插件分发的只读 `.dwf.ts` 内置模板目录。
 * 坏文件或不存在目录静默跳过，不干扰用户 project/global 保存工作流列表。
 */
export function listBuiltinWorkflowTemplates(
  templateDirs: readonly BuiltinWorkflowTemplateDir[] | undefined,
): BuiltinWorkflowTemplateEntry[] {
  if (!templateDirs || templateDirs.length === 0) return [];
  const entries: BuiltinWorkflowTemplateEntry[] = [];
  const seen = new Set<string>();

  for (const sourceDir of templateDirs) {
    let fileNames: string[];
    try {
      fileNames = readdirSync(sourceDir.dir);
    } catch {
      continue;
    }

    for (const fileName of [...fileNames].sort()) {
      if (!fileName.endsWith(SAVED_WORKFLOW_FILE_EXTENSION)) continue;
      const name = fileName.slice(0, -SAVED_WORKFLOW_FILE_EXTENSION.length);
      if (!isValidSavedWorkflowName(name) || seen.has(name)) continue;

      const filePath = join(sourceDir.dir, fileName);
      let source: string;
      try {
        source = readFileSync(filePath, "utf8");
      } catch {
        continue;
      }

      const parsed = parseSavedWorkflow(source);
      if (!parsed.ok) continue;

      seen.add(name);
      entries.push({
        name,
        description: parsed.meta.description,
        ...(parsed.meta.whenToUse === undefined ? {} : { whenToUse: parsed.meta.whenToUse }),
        ...(parsed.meta.args === undefined ? {} : { args: parsed.meta.args }),
        source: "plugin",
        ...(sourceDir.pluginName ? { pluginName: sourceDir.pluginName } : {}),
        path: filePath,
      });
    }
  }

  return entries;
}
