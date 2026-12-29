import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { VoiceError } from "./ports.js";

// 直接从上游获取固定版本。压缩包以及实际加载的 JS、WASM 和模型文件各自校验。
// https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models
// https://registry.npmjs.org/sherpa-onnx/2.0.4
const xasr = "sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05";
const runtime = {
  url: "https://registry.npmjs.org/sherpa-onnx/-/sherpa-onnx-2.0.4.tgz",
  size: 4707521,
  digest: "93ce683c7464732dc245a7a75574d4195da429b5229015364b91b34da8fcc879",
  folder: "package",
  files: {
    "sherpa-onnx-asr.js": "191ee3602b62191c8d19a9cfa66d5f3a10f454365fafada3b56ed728d70b1302",
    "sherpa-onnx-wasm-nodejs.js":
      "677afa67e4d3e7ef32bf11af62b62a73fd966b977bf0a25bf52106f87e1a1d3f",
    "sherpa-onnx-wasm-nodejs.wasm":
      "9c3a0caf3091c02b0027c5dfae4253bf9acecee3cd239008a46c0d6afe700b6a",
  },
};
const model = {
  url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${xasr}.tar.bz2`,
  size: 133895136,
  digest: "fa5f63d618e5a01526e275a358bb7772e403f84808a4769fba52cffd8160bf74",
  folder: xasr,
  files: {
    "decoder.onnx": "a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257",
    "encoder.int8.onnx": "908596dcc137a73b95be908ca55e88caa1b3dbbe8027c171615f4b0609c5eb1e",
    "joiner.int8.onnx": "aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3",
    "tokens.txt": "b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c",
  },
};

const assets = { ...runtime.files, ...model.files };

export async function fileStamp(directory: string) {
  const result = await Promise.all(
    Object.keys(assets).map(async (file) => {
      const s = await lstat(join(directory, file), { bigint: true });
      if (!s.isFile()) throw new VoiceError("backend_unavailable", true);
      return [s.ino, s.size, s.ctimeNs, s.mtimeNs].join(":");
    }),
  );
  return result.join("|");
}

export async function verifyAssets(directory: string, signal?: AbortSignal) {
  for (const [name, hash] of Object.entries(assets)) {
    signal?.throwIfAborted();
    const path = join(directory, name);
    if (!(await lstat(path)).isFile()) throw new VoiceError("backend_unavailable", true);
    const digest = createHash("sha256");
    for await (const bytes of createReadStream(path, { signal })) digest.update(bytes);
    if (digest.digest("hex") !== hash) throw new VoiceError("backend_unavailable", true);
  }
}

async function fetchArchive(
  source: typeof runtime | typeof model,
  directory: string,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  const url = new URL(source.url);
  let response = await fetch(url, { redirect: "manual", signal });
  if (response.status >= 300 && response.status < 400 && source === model) {
    await response.body?.cancel();
    const redirect = new URL(response.headers.get("location") ?? "", url);
    if (
      redirect.origin !== "https://release-assets.githubusercontent.com" ||
      redirect.username ||
      redirect.password
    )
      throw new VoiceError("network_error");
    response = await fetch(redirect, { redirect: "error", signal });
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new VoiceError("network_error");
  }
  const path = join(directory, "archive");
  const digest = createHash("sha256");
  const body = response.body;
  let bytes = 0;
  async function* chunks() {
    for await (const chunk of body) {
      bytes += chunk.byteLength;
      if (bytes > source.size) throw new VoiceError("backend_unavailable", true);
      digest.update(chunk);
      progress(bytes);
      yield chunk;
    }
  }
  await pipeline(chunks(), createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal });
  if (bytes !== source.size || digest.digest("hex") !== source.digest)
    throw new VoiceError("backend_unavailable", true);
}

async function downloadArchive(
  source: typeof runtime | typeof model,
  directory: string,
  cancel: AbortSignal,
  progress: (bytes: number) => void,
) {
  const stall = new AbortController();
  const timer = setTimeout(() => stall.abort(), 30000);
  try {
    const signal = AbortSignal.any([cancel, stall.signal, AbortSignal.timeout(15 * 60_000)]);
    await fetchArchive(source, directory, signal, (bytes) => {
      timer.refresh();
      progress(bytes);
    });
  } catch (error) {
    if (stall.signal.aborted) throw new VoiceError("timeout");
    throw error;
  } finally {
    clearTimeout(timer);
  }

  // 只解压已固定摘要的选定文件，不执行安装脚本，不处理归档内的任意路径。
  const tar =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "tar";
  const members = Object.keys(source.files).map((name) => source.folder + "/" + name);
  cancel.throwIfAborted();
  // 等待子进程 close 再移除暂存目录，避免 Windows 在取消时仍持有归档句柄。
  await new Promise<void>((resolve, reject) => {
    const child = spawn(tar, ["-xf", "archive", "--strip-components=1", ...members], {
      cwd: directory,
      stdio: "ignore",
      windowsHide: true,
      timeout: 240_000,
      signal: cancel,
    });
    let failed = false;
    child.on("error", () => {
      failed = true;
    });
    child.once("close", (code) => {
      if (code === 0 && !failed) resolve();
      else reject(new VoiceError("backend_unavailable"));
    });
  });
  await unlink(join(directory, "archive"));
}

export async function stageLocalAssets(
  directory: string,
  signal: AbortSignal,
  onPercent: (percent: number) => void,
) {
  const report = (bytes: number) =>
    onPercent(Math.floor((bytes * 95) / (runtime.size + model.size)));
  await downloadArchive(runtime, directory, signal, report);
  await downloadArchive(model, directory, signal, (bytes) => report(runtime.size + bytes));
  await verifyAssets(directory, signal);
  onPercent(98);
}
