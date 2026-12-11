import { projectPathApi } from "../../tool/project-routing.js";
export function toolInstructionDirectories(
  tool: string,
  data: Record<string, unknown> | undefined,
  cwd: string,
) {
  const api = projectPathApi(cwd);
  const path = data?.file_path ?? data?.path ?? data?.cwd;
  const absolute = typeof path === "string" ? api.resolve(cwd, path) : cwd;
  const directory =
    (tool === "Read" || tool === "Write" || tool === "Edit") && typeof path === "string"
      ? api.dirname(absolute)
      : absolute;
  const directories = new Set([directory]);
  if (tool === "BashBatch" && Array.isArray(data?.jobs)) {
    // job cwd 以批次 cwd 为基准；一次准备所有目标后才能放行批次。
    for (const job of data.jobs) {
      if (typeof job?.cwd === "string") directories.add(api.resolve(directory, job.cwd));
    }
  }
  return directories;
}
