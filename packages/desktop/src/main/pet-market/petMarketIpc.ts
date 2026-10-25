import { BrowserWindow, ipcMain, nativeImage, WebContentsView } from "electron";
import { PlatformChannels, petImageRequestSchema, petLibraryCommandSchema } from "@lcode/shared";
import { createCodexPetsCatalog } from "./codexPetsCatalog.js";
import { createPetLibrary } from "./petLibrary.js";
import { createCodexPetImport } from "./codexPetImport.js";
import { homedir } from "node:os";
import { join } from "node:path";

let decodeQueue: Promise<unknown> = Promise.resolve();
let pendingDecodes = 0;
let decoder: WebContentsView | undefined;
let decoderReady: Promise<void> | undefined;
function decodeWebp(buffer: Buffer): Promise<{ width: number; height: number }> {
  pendingDecodes++;
  const result = decodeQueue
    .then(async () => {
      if (!decoder) {
        decoder = new WebContentsView({
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            preload: "",
            backgroundThrottling: false,
          },
        });
        decoder.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        decoder.webContents.on("will-navigate", (event) => event.preventDefault());
        decoderReady = decoder.webContents.loadURL("about:blank");
      }
      await decoderReady;
      const data = buffer.toString("base64");
      // 隐藏的零尺寸视图中，Image.decode() 可在图片 complete 后仍不返回，堵住整个串行队列。
      // Blob 位图解码不依赖 DOM 可见帧；只消费已校验的字节，读取尺寸后立即释放位图。
      return decoder.webContents.executeJavaScript(
        `(async()=>{const bytes=Uint8Array.from(atob(${JSON.stringify(data)}),c=>c.charCodeAt(0));const bitmap=await createImageBitmap(new Blob([bytes],{type:"image/webp"}));try{return {width:bitmap.width,height:bitmap.height};}finally{bitmap.close();}})()`,
      );
    })
    .finally(() => {
      pendingDecodes--;
      if (pendingDecodes === 0) {
        decoder?.webContents.close({ waitForBeforeUnload: false });
        decoder = undefined;
        decoderReady = undefined;
      }
    });
  decodeQueue = result.catch(() => {});
  return result;
}

export async function decodePetImage(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes);
  let width = 0,
    height = 0;
  if (buffer.toString("ascii", 12, 16) === "IHDR" && buffer.length >= 24) {
    width = buffer.readUInt32BE(16);
    height = buffer.readUInt32BE(20);
  } else if (
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    for (let offset = 12; offset + 8 <= buffer.length; ) {
      const kind = buffer.toString("ascii", offset, offset + 4);
      const size = buffer.readUInt32LE(offset + 4);
      const data = offset + 8;
      if (data + size > buffer.length) throw Error("Invalid pet image chunk");
      if (kind === "VP8X" && size >= 10) {
        width = buffer.readUIntLE(data + 4, 3) + 1;
        height = buffer.readUIntLE(data + 7, 3) + 1;
        break;
      }
      if (kind === "VP8 " && size >= 10) {
        width = buffer.readUInt16LE(data + 6) & 0x3fff;
        height = buffer.readUInt16LE(data + 8) & 0x3fff;
        break;
      }
      if (kind === "VP8L" && size >= 5) {
        const bits = buffer.readUInt32LE(data + 1);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
        break;
      }
      offset = data + size + (size % 2);
    }
  }
  // 先核对编码头的像素界限再调用原生解码，避免小体积压缩图片先分配超大位图。
  if (!width || !height || width > 4096 || height > 4096)
    throw Error("Unsupported pet image dimensions");
  // nativeImage 不支持 WebP；必须走 Chromium 完整解码，不能因 PNG 夹具通过就接受未经校验的 WebP。
  const webp = buffer.toString("ascii", 0, 4) === "RIFF";
  const image = webp ? undefined : nativeImage.createFromBuffer(buffer);
  if (!webp && image?.isEmpty()) throw Error("Invalid pet image");
  const actual = webp ? await decodeWebp(buffer) : image!.getSize();
  if (actual.width !== width || actual.height !== height)
    throw Error("Pet image dimensions mismatch");
  return actual;
}
export function registerPetMarketIpc(options: {
  root: () => string;
  codexRoot?: () => string;
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
  logger?: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
}) {
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const codex = createCodexPetImport(
    options.codexRoot ??
      (() => join(process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"), "pets")),
    decodePetImage,
  );
  const catalog = createCodexPetsCatalog(
    // Node fetch 保留手动重定向响应，逐跳核验市场同源地址。
    options.fetcher ?? ((url, init) => fetch(url, init)),
    decodePetImage,
  );
  let current: { root: string; library: ReturnType<typeof createPetLibrary> } | undefined;
  const library = () => {
    const root = options.root();
    if (current?.root !== root)
      current = {
        root,
        library: createPetLibrary(
          root,
          (id) => (id.startsWith("codex:") ? codex.asset(id) : catalog.asset(id)),
          () => {
            for (const win of BrowserWindow.getAllWindows())
              if (!win.isDestroyed()) win.webContents.send(PlatformChannels.PetLibraryChanged);
          },
          (error) =>
            options.logger?.warn("[pet-market] asset cleanup failed", { error: reason(error) }),
        ),
      };
    return current.library;
  };
  ipcMain.handle(PlatformChannels.SearchPetMarket, async (_event, request: unknown) => {
    try {
      return await catalog.search(request);
    } catch (error) {
      options.logger?.warn("[pet-market] catalog failed", { error: reason(error) });
      throw error;
    }
  });
  ipcMain.handle(PlatformChannels.ListCodexPets, () => codex.list());
  ipcMain.handle(PlatformChannels.PetLibraryCommand, async (_event, request: unknown) => {
    const input = petLibraryCommandSchema.parse(request);
    const started = Date.now();
    if (input.action === "install")
      options.logger?.info("[pet-market] install started", { id: input.id });
    try {
      const result = await library().command(input);
      if (input.action === "install")
        options.logger?.info("[pet-market] install complete", {
          id: input.id,
          elapsedMs: Date.now() - started,
        });
      return result;
    } catch (error) {
      options.logger?.warn("[pet-market] command failed", {
        action: input.action,
        id: "id" in input ? input.id : undefined,
        elapsedMs: Date.now() - started,
        error: reason(error),
      });
      throw error;
    }
  });
  ipcMain.handle(PlatformChannels.LoadPetImage, async (_event, request: unknown) => {
    const input = petImageRequestSchema.parse(request);
    try {
      return input.installed
        ? await library().image(input.id)
        : input.id.startsWith("codex:")
          ? (await codex.asset(input.id)).image
          : await catalog.preview(input.id);
    } catch (error) {
      options.logger?.warn("[pet-market] image failed", {
        id: input.id,
        installed: input.installed,
        error: reason(error),
      });
      throw error;
    }
  });
}
