import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeLoggerFactory } from "./index.js";

test("CLI first write removes previous days and rollover preserves order and today's existing content", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-cli-daily-log-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 9, 29, 23, 59).getTime() });
  await writeFile(join(directory, "lcode-2026-10-28.jsonl"), "yesterday");
  await writeFile(join(directory, "lcode-2026-10-29.jsonl"), "existing\n");
  const factory = createNodeLoggerFactory({ logDir: directory });
  const logger = factory.createLogger("fixture");
  logger.info("first");
  logger.child({ module: "child" }).warn("second");
  await factory.flush();
  assert.deepEqual(await readdir(directory), ["lcode-2026-10-29.jsonl"]);
  assert.match(
    await readFile(join(directory, "lcode-2026-10-29.jsonl"), "utf8"),
    /^existing\n.*first.*\n.*second.*\n$/,
  );
  t.mock.timers.setTime(new Date(2026, 9, 30).getTime());
  logger.info("new day");
  await factory.flush();
  assert.deepEqual(await readdir(directory), ["lcode-2026-10-30.jsonl"]);
  assert.equal(
    JSON.parse(await readFile(join(directory, "lcode-2026-10-30.jsonl"), "utf8")).message,
    "new day",
  );
});
