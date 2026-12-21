import assert from "node:assert/strict";
import { link, mkdtemp, mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { promisify } from "node:util";
import test from "node:test";
import yauzl from "yauzl";
import { ZipFile } from "yazl";
import { createFeedbackDiagnosticArchive } from "../../services/src/domains/desktop-integration/feedback/feedbackLogArchive.ts";
import { redactFeedbackText } from "../../shared/src/domains/ui-platform/feedbackPrivacy.ts";
import { hostFeedbackLogArchiveResultMessageSchema } from "../../shared/src/protocol/ipc/validation.ts";
import { buildTaskFeedbackDescription } from "../../ui/src/features/feedback/model/taskFeedbackDraft.ts";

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

test("oversized logs retain the latest complete records with redaction and exact counts", async (t) => {
  const options = await setup(t);
  const dir = options.sources[0].directory;
  const header = "[2026-12-21 12:12:12.000] [warn] ";
  await writeFile(
    join(dir, "a.log"),
    "敏".repeat(3_000_000) +
      "\nremaining-private-text\n-----END PRIVATE KEY-----\n" +
      header +
      '{"event":"ready","workspaceKey":"remote:ssh:192.0.2.1:22:sample:/srv/example"}\n',
  );
  await writeFile(join(dir, "b.log"), "");
  await writeFile(
    join(dir, "d.jsonl"),
    "x".repeat(8 * 1024 * 1024) +
      "\n" +
      JSON.stringify({
        timestamp: "2026-12-21",
        event: "turn.failed",
        input: "omit-this",
        traceId: "fixture",
      }) +
      "\n" +
      '{"payload":"incomplete',
  );
  const archive = await createFeedbackDiagnosticArchive(options);
  const logs = await unzipText(archive.path);
  assert.equal(archive.includedLogFiles, 2);
  assert.equal(archive.truncatedLogFiles, 2);
  assert.match(logs.get("about.txt"), /truncatedLogFiles: 2/);
  assert.match(logs.get("logs/a.log"), /ready/);
  assert.match(logs.get("logs/d.jsonl"), /turn.failed/);
  assert.doesNotMatch(
    [...logs.values()].join(""),
    /敏|remaining-private-text|PRIVATE KEY|192\.0\.2|sample|omit-this|incomplete/,
  );
});

test("truncated diagnostic records preserve whole long fields and scrub each batch", async (t) => {
  const options = await setup(t);
  const header = "[2026-12-21 00:00:00.000] [info] ";
  const line = (event) =>
    header + JSON.stringify({ event, input: "sensitive".repeat(9000) }) + "\n";
  const log = "\n" + line("oldest") + line("middle") + line("recent");
  const path = join(options.sources[0].directory, "a.log");
  const maxTotalBytes = Buffer.byteLength(log);
  await writeFile(path, "omitted" + log);
  const archive = await createFeedbackDiagnosticArchive({ ...options, maxTotalBytes });
  const saved = (await unzipText(archive.path)).get("logs/a.log");
  assert.equal(archive.truncatedLogFiles, 1);
  assert.doesNotMatch(saved, /sensitive/);
  assert.deepEqual(
    saved
      .trim()
      .split("\n")
      .map((entry) => JSON.parse(entry.slice(header.length)).event),
    ["oldest", "middle", "recent"],
  );
  const multi =
    "\n" +
    header +
    "-----BEGIN PRIVATE KEY-----\n" +
    header +
    "sensitive".repeat(9000) +
    "\n" +
    header +
    "-----END PRIVATE KEY-----\n" +
    header +
    "recent\n";
  await writeFile(path, "omitted" + multi);
  const second = await createFeedbackDiagnosticArchive({
    ...options,
    maxTotalBytes: Buffer.byteLength(multi),
  });
  const scrubbed = (await unzipText(second.path)).get("logs/a.log");
  assert.doesNotMatch(scrubbed, /sensitive|PRIVATE KEY/);
  assert.match(scrubbed, /recent/);
});

test("feedback retains recent records when redaction expands the input", async (t) => {
  const options = await setup(t);
  const header = "[2026-12-21 00:00:00.000] [info] ";
  const line = header + '{"input":"a"}\n';
  const log = line.repeat(3) + header + "recent\n";
  const maxTotalBytes = Buffer.byteLength(log);
  await writeFile(join(options.sources[0].directory, "a.log"), log);
  const archive = await createFeedbackDiagnosticArchive({ ...options, maxTotalBytes });
  const logs = await unzipText(archive.path);
  assert.equal(archive.truncatedLogFiles, 1);
  const saved = logs.get("logs/a.log");
  assert.ok(saved.startsWith(header));
  assert.match(saved, /recent/);
  assert.doesNotMatch(saved, /"a"/);
  assert.ok(Buffer.byteLength(saved) <= maxTotalBytes);
});

test("feedback budget does not admit stale files, hardlinks or unframed fragments", async (t) => {
  const options = await setup(t);
  const dir = options.sources[0].directory;
  await utimes(join(dir, "a.log"), 1, 1);
  await link(join(dir, "b.log"), join(dir, "alias.log"));
  await writeFile(join(dir, "d.log"), "sensitive-part\n".repeat(100));
  const archive = await createFeedbackDiagnosticArchive({ ...options, maxTotalBytes: 128 });
  assert.equal(archive.includedLogFiles, 0);
  const logs = await unzipText(archive.path);
  assert.deepEqual([...logs.keys()], ["about.txt"]);
  assert.match(logs.get("about.txt"), /no-complete-record/);
});

test("archive result IPC keeps valid counts and accepts legacy responses", () => {
  const old = {
    type: "feedback-log-archive-result",
    ok: true,
    requestId: "test",
    size: 17,
    path: "fixture",
  };
  assert.deepEqual(hostFeedbackLogArchiveResultMessageSchema.parse(old), old);
  const current = { ...old, includedLogFiles: 3, truncatedLogFiles: 1 };
  assert.deepEqual(hostFeedbackLogArchiveResultMessageSchema.parse(current), current);
  assert.equal(
    hostFeedbackLogArchiveResultMessageSchema.safeParse({ ...current, includedLogFiles: -1 })
      .success,
    false,
  );
});

test("public feedback and private logs omit workspace paths and remote identity", () => {
  const description = buildTaskFeedbackDescription({
    taskTitle: "fixture",
    taskId: "task-reference",
    workspacePath: "/custom-root/sensitive-project",
    taskLogPath: "D:\\workspace\\sensitive-project\\sub dir\\trace.log",
    taskSessionPath: "\\\\host\\share\\sensitive-project",
    formatMessage: (id, values) => [id, ...Object.values(values ?? {})].join(" "),
  });
  assert.doesNotMatch(description, /sensitive-project|custom-root|workspace\\|sub dir|host\\/);
  assert.match(description, /task-reference/);
  for (const diagnostic of [false, true]) {
    const line = redactFeedbackText(
      "error D:\\my project\\confidential.txt\nremote:ssh:192.0.2.1:22:sample:/data/secret dir\ntraceId=fixture src/index.ts",
      { diagnostic },
    );
    assert.doesNotMatch(line, /my project|confidential|192\.0\.2|sample|secret dir/);
    assert.match(line, /traceId=fixture src\/index.ts/);
    const structured = redactFeedbackText(
      JSON.stringify({
        workspacePath: "/custom-root/sensitive-project",
        traceId: "fixture",
        workspaceIdentity: "remote:ssh:192.0.2.1:22:sample:/data/secret dir",
      }),
      { diagnostic },
    );
    assert.doesNotMatch(structured, /custom-root|192\.0\.2|secret dir/);
    assert.equal(JSON.parse(structured).traceId, "fixture");
  }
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
