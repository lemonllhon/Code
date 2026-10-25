import { lstat, readdir } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { petIdSchema, petItemSchema, petImageSchema } from "@lcode/shared";

const manifest = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/),
  displayName: z.string().min(1).max(160),
  description: z.string().max(4000).optional(),
  spritesheetPath: z.enum(["spritesheet.webp", "spritesheet.png"]).default("spritesheet.webp"),
  spriteVersionNumber: z.union([z.literal(1), z.literal(2)]).optional(),
  license: z.string().max(500).optional(),
});
async function directory(path: string) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Invalid Codex pet directory");
}
async function file(path: string, cap: number) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > cap)
    throw Error("Invalid Codex pet file or size limit");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    if (size > cap) throw Error("Codex pet file size limit");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size);
}
export function createCodexPetImport(
  root: () => string,
  decode: (
    bytes: Uint8Array,
  ) => { width: number; height: number } | Promise<{ width: number; height: number }>,
) {
  async function metadata(rawId: string) {
    const id = petIdSchema.parse(rawId);
    if (!id.startsWith("codex:")) throw Error("Invalid Codex pet source id");
    const slug = id.slice(6),
      base = root();
    await directory(base);
    const path = join(base, slug);
    await directory(path);
    const meta = manifest.parse(
      JSON.parse((await file(join(path, "pet.json"), 64 * 1024)).toString("utf8")),
    );
    if (meta.id !== slug) throw Error("Codex pet identity mismatch");
    const sprite = join(path, meta.spritesheetPath);
    const stat = await lstat(sprite);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024)
      throw Error("Invalid Codex sprite");
    return {
      meta,
      sprite,
      item: petItemSchema.parse({
        id,
        name: meta.displayName,
        description: meta.description,
        author: "",
        kind: "",
        version: meta.spriteVersionNumber ?? 1,
        license: meta.license,
      }),
    };
  }
  return {
    async list() {
      try {
        await directory(root());
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
      const names = await readdir(root(), { withFileTypes: true });
      const items = [];
      for (const entry of names.slice(0, 512)) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        try {
          items.push((await metadata(`codex:${entry.name}`)).item);
        } catch {
          /* 非素材目录或非法清单不进入候选列表。 */
        }
        if (items.length === 100) break;
      }
      return items;
    },
    async asset(id: string) {
      const entry = await metadata(id),
        bytes = await file(entry.sprite, 16 * 1024 * 1024);
      const mime = bytes.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71]))
        ? "image/png"
        : "image/webp";
      if (
        mime === "image/webp" &&
        (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP")
      )
        throw Error("Invalid Codex pet image signature");
      const size = await decode(bytes),
        version = entry.meta.spriteVersionNumber ?? (size.height === 2288 ? 2 : 1);
      if (size.width !== 1536 || size.height !== (version === 2 ? 2288 : 1872))
        throw Error("Unsupported Codex pet grid");
      const item = petItemSchema.parse({ ...entry.item, version });
      return {
        item,
        image: petImageSchema.parse({ bytes: new Uint8Array(bytes), mime, ...size, version, item }),
      };
    },
  };
}
