import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PrivacyOcrModelFileSpec } from "@lcode/shared";
import { PrivacyOcrModelManager } from "./privacyOcrModelManager.js";

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function makeTestFiles(): {
  specs: PrivacyOcrModelFileSpec[];
  payloads: Record<string, Buffer>;
} {
  const det = Buffer.from("fixture-ppocr-det-onnx-binary-payload-0123456789");
  const rec = Buffer.from("fixture-ppocr-rec-onnx-binary-payload-abcdefghij");
  const dict = Buffer.from("Character:\n  character_dict:\n    - a\n    - b\n");
  const specs: PrivacyOcrModelFileSpec[] = [
    {
      id: "det",
      repo: "fixture/det",
      revision: "1".repeat(40),
      remotePath: "inference.onnx",
      fileName: "det.onnx",
      size: det.byteLength,
      sha256: sha256(det),
    },
    {
      id: "rec",
      repo: "fixture/rec",
      revision: "2".repeat(40),
      remotePath: "inference.onnx",
      fileName: "rec.onnx",
      size: rec.byteLength,
      sha256: sha256(rec),
    },
    {
      id: "dict",
      repo: "fixture/rec",
      revision: "2".repeat(40),
      remotePath: "inference.yml",
      fileName: "rec.yml",
      size: dict.byteLength,
      sha256: sha256(dict),
    },
  ];
  const payloads: Record<string, Buffer> = {
    [`/fixture/det/resolve/${"1".repeat(40)}/inference.onnx`]: det,
    [`/fixture/rec/resolve/${"2".repeat(40)}/inference.onnx`]: rec,
    [`/fixture/rec/resolve/${"2".repeat(40)}/inference.yml`]: dict,
  };
  return { specs, payloads };
}

async function startFixtureServer(
  t: test.TestContext,
  handler: (url: string) => { status: number; body: Buffer },
): Promise<string> {
  const server = createServer((req, res) => {
    const out = handler(req.url ?? "/");
    res.writeHead(out.status, { "Content-Type": "application/octet-stream" });
    res.end(out.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

test("PrivacyOcrModelManager falls back from failing primary to mirror, verifies sha256, and removes cleanly", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-ppocr-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { specs, payloads } = makeTestFiles();

  let primaryHits = 0;
  let mirrorHits = 0;
  const primaryUrl = await startFixtureServer(t, () => {
    primaryHits++;
    return { status: 503, body: Buffer.from("upstream unavailable") };
  });
  const mirrorUrl = await startFixtureServer(t, (url) => {
    mirrorHits++;
    const body = payloads[url];
    return body ? { status: 200, body } : { status: 404, body: Buffer.from("missing") };
  });

  const manager = new PrivacyOcrModelManager({
    dataBaseDir: dir,
    files: specs,
    pinDirName: "pin-test-v6",
    defaultBaseUrls: [primaryUrl, mirrorUrl],
    systemEngineName: "Windows OCR",
  });

  const initial = await manager.getStatus();
  assert.equal(initial.installed, false);
  assert.equal(initial.downloadedBytes, 0);
  assert.equal(initial.systemEngineName, "Windows OCR");

  const progressEvents: number[] = [];
  const after = await manager.download({
    onProgress: (p) => progressEvents.push(p.downloadedBytes),
  });
  assert.equal(after.installed, true);
  assert.equal(after.downloadedBytes, after.totalBytes);
  assert.equal(await manager.verifyInstalled(), true);
  assert.equal(primaryHits, 3, "each file attempts primary first");
  assert.equal(mirrorHits, 3, "each file falls back to mirror");
  assert.ok(progressEvents.length >= 3);

  const removed = await manager.remove();
  assert.equal(removed.installed, false);
  assert.equal(await manager.verifyInstalled(), false);
});

test("PrivacyOcrModelManager rejects tampered sha256 with zero .tmp residue and supports verified offline import", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-ppocr-tamper-"));
  const offlineDir = await mkdtemp(join(tmpdir(), "lcode-ppocr-offline-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(offlineDir, { recursive: true, force: true });
  });
  const { specs, payloads } = makeTestFiles();

  const tamperedUrl = await startFixtureServer(t, (url) => {
    const body = payloads[url];
    if (!body) return { status: 404, body: Buffer.from("not found") };
    const corrupted = Buffer.from(body);
    corrupted[0] = corrupted[0]! ^ 0xff;
    return { status: 200, body: corrupted };
  });

  const manager = new PrivacyOcrModelManager({
    dataBaseDir: dir,
    files: specs,
    pinDirName: "pin-tamper-v6",
    defaultBaseUrls: [tamperedUrl],
  });

  await assert.rejects(() => manager.download(), /Integrity mismatch/u);
  assert.equal(await manager.verifyInstalled(), false);
  const leftover = await readdir(manager.getInstallDir()).catch(() => []);
  assert.deepEqual(
    leftover.filter((name) => name.endsWith(".tmp")),
    [],
    "no .tmp residue after integrity failure",
  );

  // Offline directory import: bad file rejected first, then valid files succeed
  await writeFile(join(offlineDir, "det.onnx"), Buffer.from("wrong-content"));
  await assert.rejects(
    () => manager.importOffline(offlineDir),
    /Offline file verification failed/u,
  );

  for (const spec of specs) {
    const urlPath = `/${spec.repo}/resolve/${spec.revision}/${spec.remotePath}`;
    await writeFile(join(offlineDir, spec.fileName), payloads[urlPath]!);
  }
  const imported = await manager.importOffline(offlineDir);
  assert.equal(imported.installed, true);
  assert.equal(await manager.verifyInstalled(), true);
});
