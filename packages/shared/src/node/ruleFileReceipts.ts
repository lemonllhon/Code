import { createHash } from "node:crypto";
import { readFile, stat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { atomicWritePrivateTextFile } from "./privateFilePersistence.js";
import type {
  InstructionFile,
  InstructionFileSave,
} from "../domains/extensions/instructionFileContract.js";
const receiptSchema = z.strictObject({
  id: z.uuid(),
  signature: z.string(),
  before: z.string().nullable(),
  after: z.string(),
  state: z.enum(["prepared", "saved", "undone"]),
});
export type FileReceipt = z.infer<typeof receiptSchema>;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
export async function fileReceiptStore(library: string, path: string) {
  const parent = await realpath(dirname(path));
  const identity = await stat(parent, { bigint: true });
  const name = hash(
    JSON.stringify([
      parent,
      path,
      String(identity.dev),
      String(identity.ino),
      String(identity.birthtimeNs),
    ]),
  );
  const recordPath = join(dirname(library), "rule-file-receipts", `${name}.json`);
  const operationPath = (id: string) => join(dirname(recordPath), name, id + ".json");
  async function read(id?: string): Promise<FileReceipt | undefined> {
    try {
      return receiptSchema.parse(
        JSON.parse(await readFile(id ? operationPath(z.uuid().parse(id)) : recordPath, "utf8")),
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  async function write(receipt: FileReceipt) {
    // 子操作索引保留回执状态；历史前像只需留在最新的可撤销操作中。
    await atomicWritePrivateTextFile(
      operationPath(receipt.id),
      JSON.stringify({ ...receipt, before: null }),
    );
    await atomicWritePrivateTextFile(recordPath, JSON.stringify(receipt));
  }
  return {
    targetId: name,
    read,
    write,
    prepare(input: InstructionFileSave, current: InstructionFile): FileReceipt {
      return {
        id: input.operationId!,
        signature: hash(
          JSON.stringify([input.expectedPath, input.expectedRevision, input.content]),
        ),
        before: current.revision === null ? null : current.content,
        after: hash(input.content),
        state: "prepared",
      };
    },
  };
}
