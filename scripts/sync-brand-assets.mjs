// 从同一份狐狸 SVG 导出品牌图标，避免启动壳、安装包与官网继续显示旧徽标。
import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const desktopRequire = createRequire(resolve(root, "packages/desktop/package.json"));
const { Icns, IcnsImage } = desktopRequire("@fiahfy/icns");
const svg = await readFile(resolve(root, "packages/ui/src/shared/assets/app-logo.svg"));
const sizes = [16, 24, 32, 48, 64, 128, 180, 256, 512, 1024];
const pngs = new Map(
  await Promise.all(
    sizes.map(async (size) => [
      size,
      await sharp(svg, { density: 300 }).resize(size, size).png().toBuffer(),
    ]),
  ),
);

function ico(sizes) {
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, index) => {
    const entry = 6 + index * 16;
    const png = pngs.get(size);
    header[entry] = size === 256 ? 0 : size;
    header[entry + 1] = header[entry];
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...sizes.map((size) => pngs.get(size))]);
}

const desktopIco = ico([16, 24, 32, 48, 64, 128, 256]);
const favicon = ico([16, 32, 48]);
const icns = new Icns();
for (const { osType, size, format } of Icns.supportedIconTypes) {
  if (format === "PNG") icns.append(IcnsImage.fromPNG(pngs.get(size), osType));
}
async function save(path, data) {
  const target = resolve(root, path);
  await mkdir(dirname(target), { recursive: true });
  // 原子替换，避免 Windows 图像预览持有读句柄时截断既有图标。
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, data, { flag: "wx" });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

for (const size of sizes.filter((size) => size !== 180)) {
  await save(`packages/desktop/build/icons/${size}x${size}.png`, pngs.get(size));
  await save(`public/logo/icons/${size}x${size}.png`, pngs.get(size));
}
for (const name of ["icon", "icon_installer"]) {
  await save(`packages/desktop/build/${name}.png`, pngs.get(512));
  await save(`packages/desktop/build/${name}.ico`, desktopIco);
  await save(`packages/desktop/build/${name}.icns`, icns.data);
}
await save("packages/desktop/build/icon_windows.png", pngs.get(1024));
await save("public/icon_512@2x.png", pngs.get(1024));
await save("public/logo/icons/icon.ico", desktopIco);
await save("public/logo/icons/icon.icns", icns.data);
await save("public/logo/logo.svg", svg);
await save("packages/web/public/favicon.ico", favicon);
await save("packages/web/public/favicon.svg", svg);
await save("packages/web/public/apple-touch-icon.png", pngs.get(180));

// 这些文档在 React 接管前显示，关于窗口的 CSP 只允许 data: 图片。
// 明确匹配数量，源结构变化时失败，防止误改其他业务图片或静默漏更新。
for (const [file, expected] of [
  ["packages/web/index.html", 2],
  ["packages/desktop/src/renderer/index.html", 1],
  ["packages/desktop/src/main/aboutWindow.ts", 1],
]) {
  const path = resolve(root, file);
  const before = await readFile(path, "utf8");
  const images = [...before.matchAll(/data:image\/png;base64,[A-Za-z0-9+/=]+/g)];
  if (images.length !== expected) throw new Error(`品牌内嵌图片数量变化：${file}`);
  const after = before.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, (data) => {
    const old = Buffer.from(data.slice("data:image/png;base64,".length), "base64");
    const size = old.readUInt32BE(16) <= 48 ? 32 : 256;
    return `data:image/png;base64,${pngs.get(size).toString("base64")}`;
  });
  await save(path, after);
}

const workers = new Set([
  resolve(root, "cfworker-remote"),
  ...process.argv.slice(2).map((p) => resolve(p)),
]);
for (const worker of workers) {
  const manifest = JSON.parse(await readFile(resolve(worker, "package.json"), "utf8"));
  if (manifest.name !== "cfworker-remote") throw new Error(`不是 cfworker-remote：${worker}`);
  await save(resolve(worker, "site/assets/logo.svg"), svg);
  await save(resolve(worker, "site/assets/logo-v2.svg"), svg);
  await save(resolve(worker, "site/assets/logo.png"), pngs.get(1024));
  await save(resolve(worker, "site/assets/logo-v2.png"), pngs.get(1024));
  await save(resolve(worker, "site/assets/apple-touch-icon.png"), pngs.get(180));
  await save(resolve(worker, "site/assets/apple-touch-icon-v2.png"), pngs.get(180));
  await save(resolve(worker, "site/assets/favicon-v2.ico"), favicon);
}
console.info(`[brand] 已导出狐狸图标，官网源码同步至 ${workers.size} 个 Worker checkout。`);
