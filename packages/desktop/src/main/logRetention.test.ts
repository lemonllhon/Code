import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cleanupDesktopDiagnostics } from "./logRetention.js";

test("desktop cleans only old diagnostic files, including its macOS reports and helper exit logs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-desktop-retention-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const appConfigDir = join(root, "profile");
  const homeDir = join(root, "home");
  const reportDir = join(homeDir, "Library", "Logs", "DiagnosticReports");
  const now = new Date(2026, 9, 30, 12);
  const old = new Date(2026, 9, 29, 23);
  const files = [
    [join(appConfigDir, "logs", "2026-10-29.log"), true],
    [join(appConfigDir, "crash", "archive", "old.dmp"), true],
    [join(appConfigDir, "crash", "archive", "old.dmp.json"), true],
    [join(appConfigDir, "crash", "live", "completed", "old.dmp"), false],
    [join(appConfigDir, "dev", "stdio-traffic", "old.jsonl"), true],
    [join(appConfigDir, "dev", "lcode-stdio-tap.json"), false],
    [join(appConfigDir, "perf", "old.cpuprofile"), true],
    [join(homeDir, ".lcode", "cli", "rollout", "model-io-old.jsonl"), true],
    [join(homeDir, ".lcode", "computer-use", "run", "helper.exit.log"), true],
    [join(homeDir, ".lcode", "computer-use", "run", ".tokens"), false],
    [join(reportDir, "LCode-2026-10-29-123456.ips"), true],
    [join(reportDir, "Retired", "LCode Helper (Renderer)-2026-10-29-123456.ips"), true],
    [join(reportDir, "LCode Preview Helper (GPU)-2026-10-29-123456.crash"), true],
    [join(reportDir, "LCodeOther-2026-10-29-123456.ips"), false],
    [join(reportDir, "Electron-2026-10-29-123456.ips"), false],
    [join(reportDir, "node-2026-10-29-123456.ips"), false],
  ] as const;
  for (const [file] of files) {
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, "fixture");
    await utimes(file, old, old);
  }
  const today = join(reportDir, "LCode-2026-10-30-123456.ips");
  await writeFile(today, "today");
  await utimes(today, now, now);
  const result = await cleanupDesktopDiagnostics({
    appConfigDir,
    homeDir,
    now,
    platform: "darwin",
  });
  assert.deepEqual(result.failedFiles, []);
  for (const [file, deleted] of files) {
    if (deleted) await assert.rejects(access(file), { code: "ENOENT" });
    else await access(file);
  }
  assert.equal(await readFile(today, "utf8"), "today");
});

test("Windows and Linux do not inspect macOS diagnostic reports", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-non-mac-retention-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "Library", "Logs", "DiagnosticReports");
  await mkdir(directory, { recursive: true });
  const file = join(directory, "LCode-2026-10-29-123456.ips");
  await writeFile(file, "keep");
  for (const platform of ["win32", "linux"] as const) {
    await cleanupDesktopDiagnostics({
      appConfigDir: join(root, "profile"),
      homeDir: root,
      now: new Date(2026, 9, 30),
      platform,
    });
    await access(file);
  }
});
