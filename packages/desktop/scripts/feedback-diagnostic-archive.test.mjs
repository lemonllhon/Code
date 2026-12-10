import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { promisify } from "node:util";
import test from "node:test";
import yauzl from "yauzl";
import { ZipFile } from "yazl";
import { createFeedbackDiagnosticArchive } from "../../services/src/domains/desktop-integration/feedback/feedbackLogArchive.ts";

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "feedback-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "logs");
  await mkdir(directory);
  await writeFile(join(directory, "a.log"), "ok\nAuthorization: Bearer test-only\n");
  await writeFile(join(directory, "b.log"), Buffer.from("\ufeffsecond\n", "utf16le"));
  await writeFile(join(directory, "c.log"), Buffer.from([0, 1]));
  return { sources: [{ directory, archivePrefix: "logs" }], outputRootDir: join(root, "out") };
}

async function unzipText(path) {
  const zip = await promisify(yauzl.open)(path, { lazyEntries: true });
  const result = new Map();
  try {
    await new Promise((resolve, reject) => {
      zip.once("error", reject);
      zip.once("end", resolve);
      zip.on("entry", (entry) => {
        promisify(zip.openReadStream.bind(zip))(entry)
          .then(text)
          .then((body) => {
            result.set(entry.fileName, body);
            zip.readEntry();
          }, reject);
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
  return result;
}

test("diagnostic ZIP consumes each redacted log before queuing the next", async (t) => {
  const options = await setup(t);
  await writeFile(join(options.sources[0].directory, "d.log"), "bounded input\n".repeat(18_000));
  const buffers = t.mock.method(ZipFile.prototype, "addBuffer");
  const addReadStream = ZipFile.prototype.addReadStreamLazy;
  const streamed = [];
  let previous;
  let maxChunk = 0;
  t.mock.method(ZipFile.prototype, "addReadStreamLazy", function (name, provide) {
    if (previous) assert.ok(previous.readableEnded, "previous input should be empty");
    streamed.push(name);
    return addReadStream.call(this, name, (accept) =>
      provide((error, input) => {
        previous = input;
        input.on("data", (chunk) => {
          maxChunk = Math.max(chunk.length, maxChunk);
        });
        accept(error, input);
      }),
    );
  });
  const archive = await createFeedbackDiagnosticArchive(options);
  const files = await unzipText(archive.path);
  assert.deepEqual([...files.keys()], ["logs/a.log", "logs/b.log", "logs/d.log", "about.txt"]);
  assert.match(files.get("logs/a.log"), /ok/);
  assert.doesNotMatch(files.get("logs/a.log"), /test-only/);
  assert.equal(files.get("logs/b.log"), "second\n");
  assert.equal(files.get("logs/d.log"), "bounded input\n".repeat(18_000));
  assert.match(files.get("about.txt"), /includedLogFiles: 3/);
  assert.match(files.get("about.txt"), /"unsupported-text":1/);
  assert.ok(buffers.mock.calls.every((call) => call.arguments[1] === "about.txt"));
  assert.deepEqual(streamed, ["logs/a.log", "logs/b.log", "logs/d.log"]);
  assert.ok(maxChunk <= 64 * 1024);
});

test("ZIP output failure interrupts input backpressure and removes the partial file", async (t) => {
  const options = await setup(t);
  await writeFile(join(options.sources[0].directory, "a.log"), "bounded input\n".repeat(18_000));
  const addReadStream = ZipFile.prototype.addReadStreamLazy;
  const failure = new Error("fixture-output-failed");
  t.mock.method(ZipFile.prototype, "addReadStreamLazy", function (...args) {
    addReadStream.apply(this, args);
    queueMicrotask(() => this.outputStream.destroy(failure));
  });
  await assert.rejects(createFeedbackDiagnosticArchive(options), failure);
  assert.deepEqual(await readdir(options.outputRootDir), []);
});

test("a ZIP entry rejection after an accepted file removes the partial archive", async (t) => {
  const options = await setup(t);
  options.sources.push({ ...options.sources[0], archivePrefix: "../invalid" });
  await assert.rejects(createFeedbackDiagnosticArchive(options), /relative path/);
  assert.deepEqual(await readdir(options.outputRootDir), []);
});
