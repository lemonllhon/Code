import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, unlink, lstat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  petItemSchema,
  petInstalledSchema,
  petLibrarySchema,
  petLibraryCommandSchema,
  petIdSchema,
  petImageSchema,
  type PetImage,
  type PetMarketItem,
  type PetLibrary,
} from "@lcode/shared";

const entrySchema = petInstalledSchema.extend({
  assetFile: z.string().regex(/^[a-f0-9]{64}-[a-f0-9]{64}\.(png|webp)$/),
});
const indexSchema = z
  .object({
    v: z.literal(1),
    items: z.array(entrySchema).max(100),
    activeId: petIdSchema.nullable(),
  })
  .strict();
type Index = z.infer<typeof indexSchema>;
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
export function createPetLibrary(
  root: string,
  download: (id: string) => Promise<{ item: PetMarketItem; image: PetImage }>,
  changed: () => void = () => {},
  warn: (error: unknown) => void = () => {},
) {
  let queue: Promise<unknown> = Promise.resolve();
  const indexPath = join(root, "library.json");
  const assets = join(root, "assets");
  async function regular(path: string) {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) throw Error("Invalid pet asset file");
  }
  async function ownedDirectory(path: string) {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error("Invalid pet library directory");
  }
  async function index(): Promise<Index> {
    try {
      await ownedDirectory(root);
      await regular(indexPath);
      const stat = await lstat(indexPath);
      if (stat.size > 1024 * 1024) throw Error("Pet library index size limit");
      const value = indexSchema.parse(JSON.parse(await readFile(indexPath, "utf8")));
      petLibrarySchema.parse(value);
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { v: 1, items: [], activeId: null };
      throw error;
    }
  }
  async function directory(path: string) {
    await mkdir(path, { recursive: true });
    await ownedDirectory(path);
  }
  async function commit(value: Index) {
    indexSchema.parse(value);
    petLibrarySchema.parse(value);
    await directory(root);
    const temporary = join(root, `.library-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(value), { flag: "wx" });
      await rename(temporary, indexPath);
    } finally {
      await unlink(temporary).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  }
  const view = (value: Index): PetLibrary => petLibrarySchema.parse(value);
  return {
    command(raw: unknown): Promise<PetLibrary> {
      const command = petLibraryCommandSchema.parse(raw);
      const operation = queue.then(async () => {
        const value = await index();
        if (command.action === "list") return view(value);
        if (command.action === "install") {
          if (value.items.some((pet) => pet.id === command.id)) return view(value);
          if (value.items.length >= 100) throw Error("Pet library limit");
          const result = await download(command.id);
          const image = petImageSchema.parse(result.image);
          if (result.item.id !== command.id) throw Error("Pet identity mismatch");
          const assetFile = `${hash(command.id)}-${hash(image.bytes)}.${image.mime === "image/png" ? "png" : "webp"}`;
          await directory(root);
          await directory(assets);
          const temporary = join(assets, `.download-${randomUUID()}.tmp`);
          const destination = join(assets, assetFile);
          try {
            await writeFile(temporary, image.bytes, { flag: "wx" });
            await rename(temporary, destination);
            value.items.push(
              entrySchema.parse({
                ...result.item,
                width: image.width,
                height: image.height,
                installedAt: new Date().toISOString(),
                assetFile,
              }),
            );
            await commit(value);
          } catch (error) {
            await unlink(destination).catch(() => {});
            throw error;
          } finally {
            await unlink(temporary).catch((error) => {
              if (error.code !== "ENOENT") throw error;
            });
          }
        } else if (command.action === "select") {
          const pet = value.items.find((pet) => pet.id === command.id);
          if (command.id !== null && !pet) throw Error("Pet is not installed");
          if (pet) {
            await ownedDirectory(assets);
            await regular(join(assets, pet.assetFile));
          }
          value.activeId = command.id;
          await commit(value);
        } else {
          const pet = value.items.find((pet) => pet.id === command.id);
          value.items = value.items.filter((pet) => pet.id !== command.id);
          if (value.activeId === command.id) value.activeId = null;
          await commit(value);
          // 索引已提交后，旧图片清理失败不能倒退为“删除失败”并把 Renderer 留在旧活动项。
          if (pet)
            await unlink(join(assets, pet.assetFile)).catch((error) => {
              if (error.code !== "ENOENT") warn(error);
            });
        }
        changed();
        return view(value);
      });
      queue = operation.catch(() => {});
      return operation;
    },
    async image(rawId: unknown): Promise<PetImage> {
      const id = petIdSchema.parse(rawId);
      await queue;
      const pet = (await index()).items.find((item) => item.id === id);
      if (!pet) throw Error("Pet is not installed");
      const path = join(assets, pet.assetFile);
      await ownedDirectory(assets);
      await regular(path);
      if ((await lstat(path)).size > 16 * 1024 * 1024) throw Error("Pet asset size limit");
      return petImageSchema.parse({
        bytes: new Uint8Array(await readFile(path)),
        mime: pet.assetFile.endsWith(".png") ? "image/png" : "image/webp",
        width: pet.width,
        height: pet.height,
        version: pet.version,
        item: petItemSchema.parse(pet),
      });
    },
  };
}
