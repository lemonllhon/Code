import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { LCodeImportSessionProject } from "@lcode/shared";

export function normalizeCodexPath(path: string): string {
  // Codex 的 Windows 索引会保存命名空间前缀，不能让同一目录产生两个身份。
  return path.startsWith("\\\\?\\UNC\\") ? `\\\\${path.slice(8)}` : path.replace(/^\\\\\?\\/u, "");
}

async function optionalFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  rootPaths: z.array(z.string()),
});
const assignmentSchema = z.object({ projectKind: z.literal("local"), projectId: z.string() });
const titleSchema = z.object({ id: z.string(), thread_name: z.string(), updated_at: z.string() });

export async function readCodexDesktopMetadata(codexHome: string) {
  const [rawState, rawIndex] = await Promise.all([
    optionalFile(join(codexHome, ".codex-global-state.json")),
    optionalFile(join(codexHome, "session_index.jsonl")),
  ]);
  const projects = new Map<string, LCodeImportSessionProject>();
  const assignments = new Map<string, string>();
  const titles = new Map<string, { title: string; updatedAt: number }>();
  if (rawState) {
    const state = z.record(z.string(), z.unknown()).parse(JSON.parse(rawState));
    const localProjects = z.record(z.string(), z.unknown()).safeParse(state["local-projects"]);
    for (const value of Object.values(localProjects.success ? localProjects.data : {})) {
      const project = projectSchema.safeParse(value);
      if (project.success)
        projects.set(project.data.id, {
          id: project.data.id,
          name: project.data.name,
          workspacePaths: project.data.rootPaths.map(normalizeCodexPath),
        });
    }
    const members = z
      .record(z.string(), z.unknown())
      .safeParse(state["thread-project-assignments"]);
    const hosts = z
      .record(z.string(), z.string())
      .safeParse(state["thread-project-membership-host-ids"]);
    const projectless = new Set(
      z.array(z.string()).catch([]).parse(state["projectless-thread-ids"]),
    );
    for (const [id, value] of Object.entries(members.success ? members.data : {})) {
      const assignment = assignmentSchema.safeParse(value);
      const host = hosts.success ? hosts.data[id] : undefined;
      if (assignment.success && !projectless.has(id) && (!host || host === "local"))
        assignments.set(id, assignment.data.projectId);
    }
  }
  for (const line of rawIndex?.split(/\r?\n/u) ?? []) {
    if (!line.trim()) continue;
    try {
      const item = titleSchema.safeParse(JSON.parse(line));
      if (!item.success) continue;
      const updatedAt = Date.parse(item.data.updated_at);
      if (Number.isFinite(updatedAt) && updatedAt >= (titles.get(item.data.id)?.updatedAt ?? -1))
        titles.set(item.data.id, { title: item.data.thread_name, updatedAt });
    } catch {
      /* 追加写入中的末行不能让其他已保存会话丢失。 */
    }
  }
  return { projects, assignments, titles };
}
