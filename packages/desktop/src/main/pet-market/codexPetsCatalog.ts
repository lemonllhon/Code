import { z } from "zod";
import {
  petIdSchema,
  petItemSchema,
  petPageSchema,
  petSearchSchema,
  petImageSchema,
  type PetImage,
  type PetMarketItem,
} from "@lcode/shared";
import { codexPetUrl, createPetMarketReader } from "./petMarketHttp.js";
import { readPetPackage } from "./petPackage.js";

const slug = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/);
const upstream = z.object({
  id: slug,
  displayName: z.string().min(1).max(160),
  description: z.string().max(4000).nullish(),
  ownerName: z.string().max(160).nullish(),
  ownerHandle: z.string().max(160).nullish(),
  kind: z.string().max(80).nullish(),
  tags: z.array(z.string().max(80)).max(30).optional(),
  spriteVersionNumber: z.union([z.literal(1), z.literal(2)]).optional(),
  spritesheetUrl: z.string().max(2048),
  downloadUrl: z.string().max(2048).optional(),
});
const manifest = z.object({
  id: slug,
  displayName: z.string().min(1).max(160),
  spritesheetPath: z.literal("spritesheet.webp"),
  description: z.string().max(4000).optional(),
  license: z.string().max(500).optional(),
  spriteVersionNumber: z.union([z.literal(1), z.literal(2)]).optional(),
});
type Entry = { item: PetMarketItem; sprite: string; download: string; slug: string };

export function createCodexPetsCatalog(
  fetcher: (url: string, options: RequestInit) => Promise<Response>,
  decode: (
    bytes: Uint8Array,
  ) => { width: number; height: number } | Promise<{ width: number; height: number }>,
) {
  const read = createPetMarketReader(fetcher);
  const entries = new Map<string, Entry>();
  const pages = new Map<string, { at: number; page: ReturnType<typeof petPageSchema.parse> }>();
  const flights = new Map<string, Promise<ReturnType<typeof petPageSchema.parse>>>();
  const previews = new Map<string, Promise<PetImage>>();
  const details = new Map<string, Promise<Entry>>();
  function project(raw: unknown): Entry {
    const row = upstream.parse(raw);
    return {
      slug: row.id,
      item: petItemSchema.parse({
        id: `codex-pets:${row.id}`,
        name: row.displayName,
        author: row.ownerName ?? row.ownerHandle ?? "",
        description: row.description ?? undefined,
        kind: row.kind ?? "",
        tags: row.tags,
        version: row.spriteVersionNumber ?? 1,
        sourceUrl: "https://codex-pets.net/",
      }),
      sprite: codexPetUrl(row.spritesheetUrl),
      download: codexPetUrl(row.downloadUrl ?? `/api/pets/${row.id}/download`),
    };
  }
  function remember(entry: Entry) {
    entries.delete(entry.item.id);
    entries.set(entry.item.id, entry);
    if (entries.size > 256) entries.delete(entries.keys().next().value!);
    return entry;
  }
  async function get(rawId: unknown) {
    const id = petIdSchema.parse(rawId);
    if (!id.startsWith("codex-pets:")) throw Error("Pet source id is not in Codex Pets");
    const cached = entries.get(id);
    if (cached) return cached;
    let flight = details.get(id);
    if (!flight) {
      flight = (async () => {
        const payload = z
          .object({ pet: z.unknown() })
          .parse(
            JSON.parse(
              (
                await read(`/api/pets/${encodeURIComponent(id.slice(11))}`, 64 * 1024, [
                  "application/json",
                ])
              ).bytes.toString("utf8"),
            ),
          );
        const entry = project(payload.pet);
        if (entry.item.id !== id) throw Error("Pet detail identity mismatch");
        return remember(entry);
      })().finally(() => details.delete(id));
      details.set(id, flight);
    }
    return flight;
  }
  async function image(bytes: Buffer, item: PetMarketItem, mime: string) {
    const png = mime === "image/png" && bytes.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71]));
    const webp =
      mime === "image/webp" &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP";
    if (!png && !webp) throw Error("Invalid pet image signature");
    const size = await decode(bytes);
    if (size.width !== 1536 || size.height !== (item.version === 2 ? 2288 : 1872))
      throw Error("Unsupported Codex Pets image grid");
    return petImageSchema.parse({
      bytes: new Uint8Array(bytes),
      mime,
      ...size,
      version: item.version,
      item,
    });
  }
  return {
    async search(request: unknown) {
      const input = petSearchSchema.parse(request),
        key = JSON.stringify([input.query, input.page]);
      const pending = flights.get(key);
      if (pending) return pending;
      const cached = pages.get(key);
      if (!input.refresh && cached && Date.now() - cached.at < 600_000) return cached.page;
      const flight = (async () => {
        const params = new URLSearchParams({
          page: String(input.page),
          pageSize: "12",
        });
        // 实际市场拒绝 sort=latest；codeg 的“最新”也省略排序参数，使用服务端默认值。
        if (input.query) params.set("q", input.query);
        const payload = z
          .object({
            pets: z.array(z.unknown()).max(100),
            page: z.number().int().positive(),
            total: z.number().int().nonnegative(),
          })
          .parse(
            JSON.parse(
              (
                await read(`/api/pets?${params}`, 4 * 1024 * 1024, ["application/json"])
              ).bytes.toString("utf8"),
            ),
          );
        const items: PetMarketItem[] = [];
        for (const raw of payload.pets) {
          try {
            items.push(remember(project(raw)).item);
          } catch {
            /* 无效远端条目不进入可下载目录。 */
          }
        }
        const page = petPageSchema.parse({ items, page: payload.page, total: payload.total });
        pages.set(key, { at: Date.now(), page });
        if (pages.size > 16) pages.delete(pages.keys().next().value!);
        return page;
      })().finally(() => flights.delete(key));
      flights.set(key, flight);
      return flight;
    },
    async preview(id: string) {
      let flight = previews.get(id);
      if (!flight) {
        flight = (async () => {
          const entry = await get(id);
          const payload = await read(entry.sprite, 16 * 1024 * 1024, ["image/png", "image/webp"]);
          return image(payload.bytes, entry.item, payload.mime);
        })().finally(() => previews.delete(id));
        previews.set(id, flight);
      }
      return flight;
    },
    async asset(id: string) {
      const entry = await get(id);
      const zip = await read(entry.download, 32 * 1024 * 1024, [
        "application/zip",
        "application/octet-stream",
        "application/x-zip-compressed",
      ]);
      const payload = await readPetPackage(zip.bytes),
        meta = manifest.parse(JSON.parse(payload.manifest.toString("utf8")));
      if (meta.id !== entry.slug) throw Error("Pet package identity mismatch");
      const item = petItemSchema.parse({
        ...entry.item,
        name: meta.displayName,
        description: meta.description ?? entry.item.description,
        license: meta.license,
        version: meta.spriteVersionNumber ?? entry.item.version,
      });
      return { item, image: await image(payload.sprite, item, "image/webp") };
    },
  };
}
