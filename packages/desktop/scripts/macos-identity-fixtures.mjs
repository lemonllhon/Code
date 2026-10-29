import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export function makeLauncher({ cpu = 0x100000c, identifier = "Electron", adhoc = true } = {}) {
  const bytes = Buffer.alloc(768);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(cpu, 4);
  bytes.writeUInt32LE(3, 8);
  bytes.writeUInt32LE(2, 12);
  bytes.writeUInt32LE(3, 16);
  bytes.writeUInt32LE(192, 20);
  bytes.writeUInt32LE(0x19, 32);
  bytes.writeUInt32LE(152, 36);
  bytes.write("__TEXT", 40);
  bytes.writeBigUInt64LE(512n, 80);
  bytes.writeUInt32LE(1, 96);
  bytes.write("__text", 104);
  bytes.write("__TEXT", 120);
  bytes.writeBigUInt64LE(32n, 144);
  bytes.writeUInt32LE(256, 152);
  bytes.writeUInt32LE(0x1b, 184);
  bytes.writeUInt32LE(24, 188);
  Buffer.from("4c4c442b55553144a1cdd19486d5da3d", "hex").copy(bytes, 192);
  bytes.writeUInt32LE(0x1d, 208);
  bytes.writeUInt32LE(16, 212);
  bytes.writeUInt32LE(512, 216);
  const id = Buffer.from(`${identifier}\0`);
  const cdSize = 88 + id.length;
  bytes.writeUInt32LE(20 + cdSize, 220);
  bytes.fill(0x61, 256, 288);
  bytes.writeUInt32BE(0xfade0cc0, 512);
  bytes.writeUInt32BE(20 + cdSize, 516);
  bytes.writeUInt32BE(1, 520);
  bytes.writeUInt32BE(0, 524);
  bytes.writeUInt32BE(20, 528);
  bytes.writeUInt32BE(0xfade0c02, 532);
  bytes.writeUInt32BE(cdSize, 536);
  bytes.writeUInt32BE(0x20400, 540);
  bytes.writeUInt32BE(adhoc ? 2 : 0, 544);
  bytes.writeUInt32BE(88, 552);
  id.copy(bytes, 620);
  return bytes;
}

export function makeUniversal(slices, { wide = false, littleEndian = false } = {}) {
  const bytes = Buffer.alloc(128 + slices.length * 1024);
  const write32 = (value, offset) =>
    littleEndian ? bytes.writeUInt32LE(value, offset) : bytes.writeUInt32BE(value, offset);
  const write64 = (value, offset) =>
    littleEndian ? bytes.writeBigUInt64LE(value, offset) : bytes.writeBigUInt64BE(value, offset);
  write32(wide ? 0xcafebabf : 0xcafebabe, 0);
  write32(slices.length, 4);
  slices.forEach((slice, i) => {
    const entry = 8 + i * (wide ? 32 : 20);
    write32(slice.readUInt32LE(4), entry);
    write32(slice.readUInt32LE(8), entry + 4);
    if (wide) {
      write64(BigInt(128 + i * 1024), entry + 8);
      write64(BigInt(slice.length), entry + 16);
    } else {
      write32(128 + i * 1024, entry + 8);
      write32(slice.length, entry + 12);
    }
    slice.copy(bytes, 128 + i * 1024);
  });
  return bytes;
}

export function fixtureLauncherBundles(appPath, identity) {
  return [
    { appPath, id: identity.appId, executable: identity.productName },
    ...["", " (Plugin)", " (GPU)", " (Renderer)"].map((suffix) => ({
      appPath: join(
        appPath,
        "Contents",
        "Frameworks",
        `${identity.productName} Helper${suffix}.app`,
      ),
      id: `${identity.appId}.helper${suffix ? `.${suffix.slice(2, -1)}` : ""}`,
      executable: `${identity.productName} Helper${suffix}`,
    })),
  ];
}

export async function writeLauncherApp(appPath, identity, { signed = false } = {}) {
  const metadata = new Map();
  for (const bundle of fixtureLauncherBundles(appPath, identity)) {
    const executablePath = join(bundle.appPath, "Contents", "MacOS", bundle.executable);
    await mkdir(dirname(executablePath), { recursive: true });
    await writeFile(executablePath, makeLauncher({ identifier: signed ? bundle.id : "Electron" }));
    const plist = {
      CFBundleIdentifier: bundle.id,
      CFBundleExecutable: bundle.executable,
      CFBundleName: bundle.executable,
    };
    const path = join(bundle.appPath, "Contents", "Info.plist");
    metadata.set(path, plist);
    await writeFile(path, JSON.stringify(plist));
  }
  return {
    metadata,
    run: async (command, args) => {
      if (command.endsWith("plutil")) return { stdout: JSON.stringify(metadata.get(args.at(-1))) };
      if (command.endsWith("codesign")) return { stdout: "" };
      throw new Error(`Unexpected fixture command: ${command}`);
    },
  };
}
