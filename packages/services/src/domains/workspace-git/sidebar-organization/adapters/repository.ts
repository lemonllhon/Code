import { readFile } from "node:fs/promises";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";
import { z } from "zod";
import {
  emptySidebarOrganization,
  sidebarOrganizationSchema,
  type SidebarOrganization,
  type SidebarOrganizationReceipt,
  type SidebarOrganizationRequest,
} from "@lcode/shared";
import {
  assertUniquePlacements,
  applySidebarMutations,
  SidebarSectionLimitError,
} from "../domain/transition.js";

const fileSchema = z.strictObject({
  snapshot: sidebarOrganizationSchema,
  operations: z.record(
    z.string(),
    z.strictObject({ fingerprint: z.string(), revision: z.number().int() }),
  ),
});
function findReceipt(
  file: z.infer<typeof fileSchema>,
  request: SidebarOrganizationRequest,
  fingerprint = JSON.stringify(request),
): SidebarOrganizationReceipt | null {
  if (!Object.hasOwn(file.operations, request.operationId)) return null;
  const previous = file.operations[request.operationId]!;
  if (previous.fingerprint !== fingerprint)
    throw new Error("Sidebar operationId reused with different input");
  return { appliedRevision: previous.revision, snapshot: file.snapshot };
}
export function createOrganizationRepository(path: string) {
  async function read() {
    try {
      const result = fileSchema.parse(JSON.parse(await readFile(path, "utf8")));
      assertUniquePlacements(result.snapshot);
      return result;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return {
          snapshot: emptySidebarOrganization(),
          operations: {} as Record<string, { fingerprint: string; revision: number }>,
        };
      throw error;
    }
  }
  return {
    async getSnapshot(): Promise<SidebarOrganization> {
      return (await read()).snapshot;
    },
    async getOperationReceipt(request: SidebarOrganizationRequest) {
      return findReceipt(await read(), request);
    },
    async apply(request: SidebarOrganizationRequest) {
      return withFileLock(`${path}.lock`, async () => {
        const file = await read();
        const fingerprint = JSON.stringify(request);
        // 重放读取的是当前快照，撤销仍须使用该操作真正提交时的版本。
        const previous = findReceipt(file, request, fingerprint);
        if (previous) return { status: "applied" as const, ...previous };
        if (file.snapshot.revision !== request.expectedRevision)
          return { status: "conflict" as const, snapshot: file.snapshot };
        let snapshot: SidebarOrganization;
        try {
          snapshot = applySidebarMutations(file.snapshot, request.mutations);
        } catch (error) {
          if (!(error instanceof SidebarSectionLimitError)) throw error;
          return {
            status: "rejected" as const,
            reason: "section-limit" as const,
            snapshot: file.snapshot,
          };
        }
        const operations = {
          ...file.operations,
          [request.operationId]: { fingerprint, revision: snapshot.revision },
        };
        await atomicWritePrivateTextFile(path, JSON.stringify({ snapshot, operations }));
        return { status: "applied" as const, appliedRevision: snapshot.revision, snapshot };
      });
    },
  };
}
