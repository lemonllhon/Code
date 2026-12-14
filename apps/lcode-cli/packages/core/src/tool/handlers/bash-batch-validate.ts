import {
  BASH_BATCH_MAX_JOBS,
  BASH_BATCH_TOOL_NAME,
  CoreErrorType,
  createCoreError,
  type BashBatchInput,
} from "@lcode/contracts";

export interface NormalizedBatchJob {
  id: string;
  cmd: string;
  cwd?: string;
  after: string[];
  timeout?: number;
}

export function normalizeAndValidateBatchJobs(
  input: BashBatchInput,
  toolCallId: string,
): NormalizedBatchJob[] {
  const jobs: NormalizedBatchJob[] = [];
  for (let i = 0; i < (input.cmds?.length ?? 0); i += 1) {
    jobs.push({
      id: `c${i + 1}`,
      cmd: input.cmds![i]!,
      after: [],
      ...(input.timeout !== undefined ? { timeout: input.timeout } : {}),
    });
  }
  for (const job of input.jobs ?? []) {
    const effectiveTimeout = job.timeout ?? input.timeout;
    jobs.push({
      id: job.id,
      cmd: job.cmd,
      cwd: job.cwd,
      after: job.after ?? [],
      ...(effectiveTimeout !== undefined ? { timeout: effectiveTimeout } : {}),
    });
  }

  if (jobs.length === 0) {
    throw createCoreError(
      CoreErrorType.InvalidInput,
      "BashBatch requires at least one command in `cmds` or `jobs`",
      { context: { toolCallId, toolName: BASH_BATCH_TOOL_NAME }, recoverable: true },
    );
  }
  if (jobs.length > BASH_BATCH_MAX_JOBS) {
    throw createCoreError(
      CoreErrorType.InvalidInput,
      `BashBatch supports at most ${BASH_BATCH_MAX_JOBS} commands per call (got ${jobs.length})`,
      { context: { toolCallId, toolName: BASH_BATCH_TOOL_NAME }, recoverable: true },
    );
  }

  const ids = new Set<string>();
  for (const job of jobs) {
    if (ids.has(job.id)) {
      throw createCoreError(CoreErrorType.InvalidInput, `Duplicate BashBatch job id: "${job.id}"`, {
        context: { toolCallId, toolName: BASH_BATCH_TOOL_NAME },
        recoverable: true,
      });
    }
    ids.add(job.id);
  }

  for (const job of jobs) {
    for (const dep of job.after) {
      if (!ids.has(dep) || dep === job.id) {
        throw createCoreError(
          CoreErrorType.InvalidInput,
          `Invalid \`after\` dependency "${dep}" on BashBatch job "${job.id}"`,
          { context: { toolCallId, toolName: BASH_BATCH_TOOL_NAME }, recoverable: true },
        );
      }
    }
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const job of jobs) {
    inDegree.set(job.id, job.after.length);
    for (const dep of job.after) {
      const list = dependents.get(dep) ?? [];
      list.push(job.id);
      dependents.set(dep, list);
    }
  }
  const queue = [...inDegree.entries()].filter(([, deg]) => deg === 0).map(([id]) => id);
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const next of dependents.get(cur) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  if (visited !== jobs.length) {
    throw createCoreError(
      CoreErrorType.InvalidInput,
      "BashBatch `jobs` dependency graph contains a cycle",
      { context: { toolCallId, toolName: BASH_BATCH_TOOL_NAME }, recoverable: true },
    );
  }

  return jobs;
}

export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
  return results;
}

export function sanitizeBatchEnvKey(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_]/gu, "_");
}
