import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { CODEX_DATABASE_WORKER_SOURCE } from "./codexDatabaseWorkerSource.js";

const catalogSchema = z.object({
  sessions: z.array(
    z.object({
      id: z.string(),
      workspacePath: z.string(),
      sourcePath: z.string(),
      name: z.string().nullable(),
      title: z.string().nullable(),
      createdAt: z.number(),
      updatedAt: z.number(),
      source: z.string(),
      archived: z.number(),
      projectId: z.string().nullable(),
      historyMode: z.string(),
    }),
  ),
  projects: z.array(z.object({ id: z.string(), name: z.string(), path: z.string() })),
  historyIds: z.array(z.string()),
});
const historySchema = z.array(z.object({ json: z.string(), timestamp: z.number() }));
export type CodexDatabaseCatalog = z.infer<typeof catalogSchema>;

async function databasePaths(codexHome: string) {
  let names: string[];
  try {
    names = await readdir(codexHome);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const latest = (prefix: string) =>
    names
      .filter((name) => new RegExp(`^${prefix}_[0-9]+\\.sqlite$`, "u").test(name))
      .sort(
        (a, b) => Number(b.match(/_(\d+)\.sqlite$/u)![1]) - Number(a.match(/_(\d+)\.sqlite$/u)![1]),
      )[0];
  const state = latest("state");
  const history = latest("thread_history");
  return {
    ...(state ? { statePath: join(codexHome, state) } : {}),
    ...(history ? { historyPath: join(codexHome, history) } : {}),
  };
}

function queryDatabase(workerData: {
  statePath?: string;
  historyPath?: string;
  sessionId?: string;
}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // worker 是独立 CommonJS 脚本，不能继承 Host 的 ESM/TS 启动参数。
    const worker = new Worker(CODEX_DATABASE_WORKER_SOURCE, {
      eval: true,
      execArgv: [],
      workerData,
    });
    let received = false;
    worker.once("message", (value: unknown) => {
      received = true;
      resolve(value);
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (!received) reject(new Error(`Codex history reader exited (${code})`));
    });
  });
}

export async function readCodexDatabaseCatalog(
  codexHome: string,
): Promise<CodexDatabaseCatalog | null> {
  const paths = await databasePaths(codexHome);
  if (!paths.statePath) return null;
  return catalogSchema.parse(await queryDatabase(paths));
}

export async function readCodexDatabaseHistory(codexHome: string, sessionId: string) {
  const paths = await databasePaths(codexHome);
  if (!paths.historyPath || !paths.statePath) return [];
  return historySchema.parse(await queryDatabase({ ...paths, sessionId }));
}
