import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  isSameDocumentUri,
  normalizeDocumentUriKey,
  settleOwnerSafely,
} from "./connection-status.js";
import { DocumentAnalysis } from "./diagnostics.js";
import { LocationResults } from "./documents.js";
import { normalizeWorkspaceEditChanges } from "./edit-preview-patch.js";
import { parseDarwinVmStatAvailableBytes, parseLinuxMemAvailableBytes } from "./host-memory.js";
import { childEnvironment } from "./server.js";
import { relativeWithinWatchRoot } from "./workspace-watch-paths.js";

test("host-memory parses Linux MemAvailable and macOS vm_stat reclaimable pages accurately", () => {
  const meminfo = [
    "MemTotal:       32768000 kB",
    "MemFree:          120000 kB",
    "MemAvailable:   18432000 kB",
  ].join("\n");
  assert.equal(parseLinuxMemAvailableBytes(meminfo), 18432000 * 1024);

  const vmStat = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                               10000.",
    "Pages active:                            200000.",
    "Pages inactive:                           90000.",
    "Pages speculative:                         5000.",
    "Pages purgeable:                          15000.",
  ].join("\n");
  assert.equal(parseDarwinVmStatAvailableBytes(vmStat), (10000 + 90000 + 5000 + 15000) * 16384);
});

test("settleOwnerSafely swallows BusyBox/timeout settle failures so teardown never skips SIGKILL or cleanup", async () => {
  await assert.doesNotReject(() =>
    settleOwnerSafely({
      attach() {},
      async settle() {
        throw new Error("BusyBox ps unsupported flag -eo");
      },
    }),
  );
});

test("normalizeWorkspaceEditChanges & isSameDocumentUri match vscode-uri percent-encoded POSIX/macOS paths", () => {
  const root = join(tmpdir(), "lcode-uri-enc");
  const filePath = join(root, "app", "(dashboard)", "@scope", "+page.ts");
  const anchor = pathToFileURL(filePath).href;
  const vscodeEncoded = anchor
    .replace("(dashboard)", "%28dashboard%29")
    .replace("@scope", "%40scope")
    .replace("+page.ts", "%2Bpage.ts");
  assert.notEqual(anchor, vscodeEncoded);
  assert.equal(isSameDocumentUri(vscodeEncoded, anchor, true), true);

  const changes = normalizeWorkspaceEditChanges(
    {
      documentChanges: [
        {
          textDocument: { uri: vscodeEncoded, version: 3 },
          edits: [
            {
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
              newText: "x",
            },
          ],
        },
      ],
    },
    anchor,
    3,
  );
  assert.equal(changes.size, 1);
  assert.ok(changes.has(anchor));

  // 大小写敏感卷保持严格区分，大小写不敏感 APFS/NTFS 折叠一致
  const upperUri = pathToFileURL(join(root, "Base.ts")).href;
  const lowerUri = pathToFileURL(join(root, "base.ts")).href;
  assert.equal(isSameDocumentUri(upperUri, lowerUri, true), false);
  assert.equal(isSameDocumentUri(upperUri, lowerUri, false), true);
  assert.notEqual(normalizeDocumentUriKey(upperUri, true), normalizeDocumentUriKey(lowerUri, true));
  assert.equal(normalizeDocumentUriKey(upperUri, false), normalizeDocumentUriKey(lowerUri, false));

  // Audit-6.6.32 #05：非 macOS 平台上 NFC 与 NFD 文件名代表不同文件，绝不得误合并或串收诊断。
  if (process.platform !== "darwin") {
    const nfcUri = pathToFileURL(join(root, "caf\u00e9.ts")).href;
    const nfdUri = pathToFileURL(join(root, "cafe\u0301.ts")).href;
    assert.equal(isSameDocumentUri(nfcUri, nfdUri), false);
    assert.notEqual(normalizeDocumentUriKey(nfcUri), normalizeDocumentUriKey(nfdUri));
    const analysis = new DocumentAnalysis(nfcUri, 1);
    analysis.publish({ uri: nfdUri, version: 1, diagnostics: [{ message: "wrong file" }] });
    assert.equal(analysis.hasReport, false);
    analysis.publish({ uri: nfcUri, version: 1, diagnostics: [] });
    assert.equal(analysis.hasReport, true);
  }
});

test("relativeWithinWatchRoot honors explicit case-sensitivity for macOS APFS vs Linux", () => {
  const root = join(tmpdir(), "MyProject");
  const upperTarget = join(tmpdir(), "MyProject", "src", "App.ts");
  const lowerTarget = join(tmpdir(), "myproject", "src", "app.ts");
  assert.equal(relativeWithinWatchRoot(root, upperTarget, true), join("src", "App.ts"));
  assert.equal(relativeWithinWatchRoot(root, lowerTarget, true), undefined);
  assert.equal(relativeWithinWatchRoot(root, lowerTarget, false), join("src", "app.ts"));
});

test("LocationResults.finish sorts locations by locale-independent UTF-16 code units", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-loc-sort-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const names = ["z.ts", "Z.ts", "a.ts", "\u00e4.ts"];
  for (const name of names) await writeFile(join(root, name), "export const x = 1;\n");

  const results = new LocationResults(root, new AbortController().signal);
  await results.navigation(
    names.map((name) => ({
      uri: pathToFileURL(join(root, name)).href,
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    })),
    true,
  );
  const finished = results.finish("findReferences");
  const expected = names.filter((n) => finished.locations?.some((l) => l.file_path === n)).sort();
  assert.deepEqual(
    finished.locations?.map((l) => l.file_path),
    expected,
  );
});

test("childEnvironment forwards POSIX/macOS toolchain env vars while preserving offline flags", () => {
  const prev = {
    VIRTUAL_ENV: process.env.VIRTUAL_ENV,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    PUB_CACHE: process.env.PUB_CACHE,
    SDKROOT: process.env.SDKROOT,
  };
  try {
    process.env.VIRTUAL_ENV = "/opt/venv";
    process.env.XDG_CONFIG_HOME = "/home/user/.config";
    process.env.PUB_CACHE = "/home/user/.pub-cache";
    process.env.SDKROOT = "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk";
    const env = childEnvironment({
      id: "basedpyright",
      command: process.execPath,
      args: [],
      extensions: { ".py": "python" },
    });
    assert.equal(env.VIRTUAL_ENV, "/opt/venv");
    assert.equal(env.XDG_CONFIG_HOME, "/home/user/.config");
    assert.equal(env.PUB_CACHE, "/home/user/.pub-cache");
    assert.equal(env.SDKROOT, "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk");
    assert.equal(env.GOPROXY, "off");
    assert.equal(env.CARGO_NET_OFFLINE, "true");
  } finally {
    for (const [key, val] of Object.entries(prev)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
});
