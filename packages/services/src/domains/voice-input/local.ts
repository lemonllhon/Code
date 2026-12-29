import { lstat, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { withFileLock } from "@lcode/shared/node";
import type { VoiceLocalModelEntry } from "./contract.js";
import { VoiceError, type LocalModels } from "./ports.js";
import { fileStamp, stageLocalAssets, verifyAssets } from "./localAssets.js";
import { createWorkerPool } from "./localWorker.js";
import { createProbeAudio, matchesProbe } from "./sample.js";

const MODEL = {
  id: "x-asr-480ms-punct-int8",
  name: "X-ASR 480ms-punct-int8",
  engine: "sherpa-onnx",
  languages: "zh-CN / en",
  revision: "480ms-punct-int8",
  compressedSizeMb: 134,
  estimatedDiskMb: 320,
  noteKey: "voiceInput.models.xAsrNote",
};

async function present(directory: string) {
  try {
    const stat = await lstat(directory);
    if (!stat.isDirectory()) throw new VoiceError("backend_unavailable", true);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

async function trial(directory: string, signal: AbortSignal) {
  const workers = createWorkerPool();
  try {
    const recognizer = await workers.open(directory, {
      signal,
      onFailure: () => {},
      onInterim: () => {},
    });
    await recognizer.push(createProbeAudio());
    if (!matchesProbe(await recognizer.finish())) throw new VoiceError("backend_unavailable", true);
  } finally {
    await workers.dispose();
  }
}

export function createLocalModels(root: string, notify: () => void): LocalModels {
  // 用户提供的 ID 仅做白名单匹配，路径始终由固定清单产生。
  const base = join(root, MODEL.id);
  const installed = join(base, MODEL.revision);
  const pool = createWorkerPool();
  let disposed = false;
  let verified: string | undefined;
  let transfer:
    | { controller: AbortController; promise: Promise<void>; progress: number }
    | undefined;
  function check(id: string) {
    if (disposed || id !== MODEL.id) throw new VoiceError("backend_unavailable", true);
  }
  async function status(): Promise<VoiceLocalModelEntry["status"]> {
    try {
      if (!(await present(installed))) return "notDownloaded";
      const stamp = await fileStamp(installed);
      if (stamp !== verified) {
        await verifyAssets(installed);
        verified = stamp;
      }
      return "downloaded";
    } catch {
      verified = undefined;
      return "corrupted";
    }
  }
  async function install(signal: AbortSignal) {
    signal.throwIfAborted();
    if ((await status()) === "downloaded") return;
    const stage = await mkdtemp(join(base, ".stage-"));
    const previous = join(base, ".previous-" + randomUUID());
    try {
      await stageLocalAssets(stage, signal, (percent) => {
        if (transfer?.controller.signal === signal && transfer.progress !== percent) {
          transfer.progress = percent;
          notify();
        }
      });
      await trial(stage, signal);
      signal.throwIfAborted();
      const backup = await present(installed);
      if (backup) await rename(installed, previous);
      try {
        signal.throwIfAborted();
        await rename(stage, installed);
      } catch (error) {
        if (backup) await rename(previous, installed);
        throw error;
      }
      verified = undefined;
      if (backup) await rm(previous, { recursive: true, force: true });
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  return {
    async list() {
      if (transfer) return [{ ...MODEL, status: "downloading", progress: transfer.progress }];
      const current = await status();
      return [{ ...MODEL, status: current, progress: current === "downloaded" ? 100 : 0 }];
    },
    async download(id) {
      check(id);
      // 取消后旧任务仍在清理临时目录，重试不能复用已取消的 Promise。
      // 通过版本锁等待清理完成，并按 controller 区分两次下载的进度和结束通知。
      if (transfer && !transfer.controller.signal.aborted) return transfer.promise;
      const controller = new AbortController();
      // 版本锁只串行化该资源的写操作。快照、取消和现有识别会话不等待下载。
      const promise = withFileLock(installed, () => install(controller.signal))
        .catch((error) => {
          if (controller.signal.aborted) throw new VoiceError("aborted");
          if (error instanceof VoiceError) throw error;
          throw new VoiceError("backend_unavailable");
        })
        .finally(() => {
          if (transfer?.controller !== controller) return;
          transfer = undefined;
          if (!disposed) notify();
        });
      transfer = { controller, promise, progress: 0 };
      notify();
      return promise;
    },
    cancel(id) {
      check(id);
      transfer?.controller.abort();
    },
    async remove(id) {
      check(id);
      transfer?.controller.abort();
      await withFileLock(installed, async () => {
        await pool.dispose();
        verified = undefined;
        await rm(installed, { recursive: true, force: true });
      });
      notify();
    },
    async open(id, options) {
      check(id);
      if ((await status()) !== "downloaded") throw new VoiceError("backend_unavailable", true);
      check(id);
      return pool.open(installed, options);
    },
    dispose() {
      disposed = true;
      transfer?.controller.abort();
      void pool.dispose();
    },
  };
}
