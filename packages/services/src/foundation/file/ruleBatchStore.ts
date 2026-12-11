import { createHash } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  ruleBatchSchema,
  ruleBatchScopeSchema,
  ruleBatchChangeSchema,
  type RuleBatchScope,
  type RuleBatchChange,
  type RuleBatch,
} from "@lcode/shared";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";
export function createRuleBatchStore(library: string) {
  const pathFor = (input: RuleBatchScope) =>
    join(
      dirname(library),
      "rule-batches",
      createHash("sha256")
        .update(JSON.stringify(ruleBatchScopeSchema.parse(input)))
        .digest("hex") + ".json",
    );
  async function readRuleBatch(scope: RuleBatchScope): Promise<RuleBatch | null> {
    try {
      return ruleBatchSchema.parse(JSON.parse(await readFile(pathFor(scope), "utf8")));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      return null;
    }
  }
  async function changeRuleBatch(scope: RuleBatchScope, input: RuleBatchChange) {
    const change = ruleBatchChangeSchema.parse(input);
    const path = pathFor(scope);
    return withFileLock(path, async () => {
      let batch = await readRuleBatch(scope);
      if (change.type === "begin") {
        if (
          batch ||
          change.batch.scope.projectId !== scope.projectId ||
          change.batch.scope.origin !== scope.origin ||
          change.batch.revision !== 0 ||
          change.batch.targets.some((t) => t.state !== "unsent") ||
          new Set(change.batch.targets.map((t) => t.operationId)).size !==
            change.batch.targets.length ||
          new Set(change.batch.targets.map((t) => t.identity)).size !== change.batch.targets.length
        )
          throw new Error("Rule batch already exists or selection changed");
        batch = change.batch;
      } else {
        if (!batch || batch.id !== change.id || batch.revision !== change.version)
          throw new Error("Rule batch changed. Reload the saved operation.");
        if (change.type === "close") {
          await unlink(path);
          return null;
        }
        const target = batch.targets.find((t) => t.operationId === change.operationId);
        if (!target || target.state !== (change.state === "sent" ? "unsent" : "sent"))
          throw new Error("Rule target state changed");
        target.state = change.state;
        batch.revision++;
      }
      await atomicWritePrivateTextFile(path, JSON.stringify(batch));
      return batch;
    });
  }
  return { readRuleBatch, changeRuleBatch };
}
