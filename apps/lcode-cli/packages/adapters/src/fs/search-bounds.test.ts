import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { createNodeFileSystemAdapter } from "./index.js";
import { executeRipgrepWorker } from "./ripgrep-worker-runtime.js";
import {
  runBundledRipgrep,
  setRipgrepTimeoutMsForTests,
  setRipgrepWorkerFactoryForTests,
} from "./ripgrep-worker.js";
import {
  SEARCH_MAX_CANDIDATES,
  SEARCH_MAX_FILE_BYTES,
  SEARCH_MAX_CONCURRENT,
} from "./search-bounds.js";

class ControlledWorker extends EventEmitter {
  terminations = 0;
  async terminate() {
    this.terminations++;
    return 0;
  }
}

test("invalid Worker payload, exit and errors fail only their search and release capacity", async (t) => {
  for (const value of [
    null,
    { type: "result", result: {} },
    { type: "progress", stdout: {} },
    { type: "result", result: { code: 0, stdout: "", stderr: "", incompleteReason: "unknown" } },
  ]) {
    const worker = new ControlledWorker();
    const restore = setRipgrepWorkerFactoryForTests(() => {
      queueMicrotask(() => worker.emit("message", value));
      return worker;
    });
    try {
      await assert.rejects(
        runBundledRipgrep([], { ".": process.cwd() }),
        /Isolated ripgrep failed/,
      );
    } finally {
      restore();
    }
    assert.equal(worker.terminations, 1);
  }
  for (const event of ["exit", "error"]) {
    const worker = new ControlledWorker();
    const restore = setRipgrepWorkerFactoryForTests(() => {
      queueMicrotask(() => worker.emit(event, event === "exit" ? 1 : new Error("fixture failure")));
      return worker;
    });
    try {
      await assert.rejects(
        runBundledRipgrep([], { ".": process.cwd() }),
        /Isolated ripgrep failed/,
      );
    } finally {
      restore();
    }
    assert.equal(worker.terminations, 1);
  }
  await t.test(
    "capacity waits locally; cancellation waits for termination before reuse",
    async (t) => {
      const workers: ControlledWorker[] = [];
      t.after(
        setRipgrepWorkerFactoryForTests(() => {
          const worker = new ControlledWorker();
          workers.push(worker);
          return worker;
        }),
      );
      const controller = new AbortController();
      const first = runBundledRipgrep([], { ".": process.cwd() }, { signal: controller.signal });
      const cancelled = assert.rejects(first, { name: "AbortError" });
      const others = Array.from({ length: SEARCH_MAX_CONCURRENT - 1 }, () =>
        runBundledRipgrep([], { ".": process.cwd() }),
      );
      // 预算探测包含异步 IO；须等待两个执行单元真的创建，再验证取消与名额重用。
      while (workers.length < SEARCH_MAX_CONCURRENT)
        await new Promise<void>((done) => setImmediate(done));
      const third = runBundledRipgrep([], { ".": process.cwd() });
      await new Promise<void>((done) => setImmediate(done));
      assert.equal(workers.length, SEARCH_MAX_CONCURRENT);
      controller.abort();
      await cancelled;
      while (workers.length < SEARCH_MAX_CONCURRENT + 1)
        await new Promise<void>((done) => setImmediate(done));
      for (const worker of workers.slice(1))
        worker.emit("message", { type: "result", result: { code: 0, stdout: "", stderr: "" } });
      await Promise.all([...others, third]);
      assert.ok(workers.every((worker) => worker.terminations === 1));
    },
  );
});

test("deadline keeps complete progress without conflating it with user cancellation", async (t) => {
  const worker = new ControlledWorker();
  t.after(setRipgrepTimeoutMsForTests(10));
  t.after(
    setRipgrepWorkerFactoryForTests(() => {
      queueMicrotask(() =>
        worker.emit("message", { type: "progress", stdout: Buffer.from("./source.ts:1\npartial") }),
      );
      return worker;
    }),
  );
  const result = await runBundledRipgrep([], { ".": process.cwd() });
  assert.equal(result.incompleteReason, "timeout");
  assert.equal(result.stdout, "./source.ts:1\n");
  assert.equal(worker.terminations, 1);
});

test("Worker sink bounds stdout/stderr even when an engine catches the write exception", async () => {
  for (const catches of [true, false]) {
    const messages: unknown[] = [];
    const engine = (async (
      _args: unknown,
      options: {
        stdout: { write(bytes: Uint8Array): void };
        stderr: { write(bytes: Uint8Array): void };
      },
    ) => {
      options.stderr.write(Buffer.from("error".repeat(100)));
      try {
        options.stdout.write(Buffer.from("完整\npartial".repeat(10)));
      } catch (error) {
        if (!catches) throw error;
      }
      return { code: 0 };
    }) as unknown as Parameters<typeof executeRipgrepWorker>[0];
    await executeRipgrepWorker(
      engine,
      { args: [], preopens: {}, maxOutputBytes: 9, maxStderrBytes: 4 },
      { postMessage: (message) => messages.push(message) },
    );
    const terminal = messages.at(-1) as {
      result: { stdout: string; stderr: string; incompleteReason: string };
    };
    assert.equal(terminal.result.stdout, "完整\n");
    assert.equal(terminal.result.stderr, "erro");
    assert.equal(terminal.result.incompleteReason, "output_limit");
  }
});

test("progress messages clone only their increment rather than the cumulative backing buffer", async () => {
  const messages: Array<{ type?: string; stdout?: Uint8Array }> = [];
  const engine = (async (
    _args: unknown,
    options: { stdout: { write(bytes: Uint8Array): void } },
  ) => {
    for (let index = 0; index < 4; index++) options.stdout.write(Buffer.alloc(64 * 1024, 97));
    return { code: 0 };
  }) as unknown as Parameters<typeof executeRipgrepWorker>[0];
  await executeRipgrepWorker(
    engine,
    { args: [], preopens: {}, maxOutputBytes: 512 * 1024, maxStderrBytes: 1024 },
    { postMessage: (value) => messages.push(value as (typeof messages)[number]) },
  );
  const progress = messages.filter((message) => message.type === "progress");
  assert.equal(progress.length, 4);
  assert.ok(
    progress.every((message) => message.stdout!.buffer.byteLength === message.stdout!.byteLength),
  );
});

test("large explicit files reject with bounded Read guidance; candidate pages never pretend to be complete", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "lcode-search-bounds-"));
  t.after(async () => {
    assert.ok(relative(tmpdir(), path).startsWith("lcode-search-bounds-"));
    await rm(path, { recursive: true, force: true });
  });
  const file = join(path, "large.txt");
  await writeFile(file, Buffer.alloc(SEARCH_MAX_FILE_BYTES + 1, 97));
  const adapter = createNodeFileSystemAdapter();
  await assert.rejects(adapter.searchText({ path: file, pattern: "a" }), /bounded Read ranges/);
  const scoped = await adapter.searchText({ path, pattern: "a" });
  assert.deepEqual(scoped.files, []);
  assert.equal(scoped.maxFileSizeBytes, SEARCH_MAX_FILE_BYTES);
  t.after(
    setRipgrepWorkerFactoryForTests(() => {
      const worker = new ControlledWorker();
      queueMicrotask(() =>
        worker.emit("message", {
          type: "result",
          result: {
            code: 0,
            stderr: "",
            stdout:
              Array.from({ length: SEARCH_MAX_CANDIDATES + 1 }, (_, index) => `./${index}.ts`).join(
                "\n",
              ) + "\n",
          },
        }),
      );
      return worker;
    }),
  );
  const result = await adapter.searchFiles({ path, pattern: "*.ts", maxResults: 1 });
  assert.equal(result.files.length, 1);
  assert.equal(result.incompleteReason, "candidate_limit");
  assert.equal(result.truncated, true);
});

test("rg partial I/O retains matches before pagination", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "lcode-partial-search-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  await writeFile(join(path, "found.txt"), "needle");
  let stdout = "";
  t.after(
    setRipgrepWorkerFactoryForTests(() => {
      const worker = new ControlledWorker();
      queueMicrotask(() =>
        worker.emit("message", { type: "result", result: { code: 2, stderr: "", stdout } }),
      );
      return worker;
    }),
  );
  const adapter = createNodeFileSystemAdapter();
  for (const outputMode of ["count", "files_with_matches", "content"] as const) {
    stdout =
      outputMode === "content"
        ? JSON.stringify({
            type: "match",
            data: { path: { text: "./found.txt" }, lines: { text: "needle" }, line_number: 1 },
          }) + "\n"
        : "./found.txt:1\n";
    for (const offset of [0, 1]) {
      const result = await adapter.searchText({ path, pattern: "needle", outputMode, offset });
      assert.equal(result.incompleteReason, "partial_io");
      const page = outputMode === "files_with_matches" ? result.files : result.entries;
      assert.equal(page.length, offset === 0 ? 1 : 0);
    }
  }
  for (const invalidOutput of ["", "invalid count record"]) {
    stdout = invalidOutput;
    await assert.rejects(adapter.searchText({ path, pattern: "needle", outputMode: "count" }), {
      code: "io_error",
    });
  }
});
