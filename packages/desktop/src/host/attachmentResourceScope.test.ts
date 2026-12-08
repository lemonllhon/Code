import assert from "node:assert/strict";
import test from "node:test";
import { Emitter } from "@lcode/rpc";
import type { IFileWatcherService, ITerminalService } from "@lcode/services";
import type { FileWatchEvent } from "@lcode/shared";
import { createAttachmentResourceScope } from "./attachmentResourceScope.js";

test("disposing a port attachment reclaims only its own active PTYs and file watchers", async () => {
  const activeTerminals = new Set<string>();
  const exitEmitters = new Map<string, Emitter<number>>();
  const activeWatchers = new Set<string>();
  let seq = 0;

  const baseTerminal: ITerminalService = {
    async create() {
      const id = `pty-${++seq}`;
      activeTerminals.add(id);
      exitEmitters.set(id, new Emitter<number>());
      return {
        id,
        shell: "powershell.exe",
        fontFamily: "monospace",
        fontFamilySource: "fallback",
      };
    },
    async write() {},
    async resize() {},
    async dispose({ id }) {
      activeTerminals.delete(id);
    },
    onDynamicData: () => new Emitter<string>().event,
    onDynamicExit: (id) => (exitEmitters.get(id) ?? new Emitter<number>()).event,
  };

  const baseWatcher: IFileWatcherService = {
    async watch() {
      const id = `watch-${++seq}`;
      activeWatchers.add(id);
      return { id };
    },
    async unwatch({ id }) {
      activeWatchers.delete(id);
    },
    disposeAll() {
      activeWatchers.clear();
    },
    onDynamicChange: () => new Emitter<FileWatchEvent>().event,
  };

  const port1 = createAttachmentResourceScope({
    terminalService: baseTerminal,
    fileWatcherService: baseWatcher,
  });
  const port2 = createAttachmentResourceScope({
    terminalService: baseTerminal,
    fileWatcherService: baseWatcher,
  });

  const p1TermLive = await port1.terminalService!.create({ cols: 80, rows: 24 });
  const p1TermExited = await port1.terminalService!.create({ cols: 80, rows: 24 });
  const p1WatchLive = await port1.fileWatcherService!.watch({ path: "/repo-a", recursive: true });
  const p1WatchClosed = await port1.fileWatcherService!.watch({ path: "/repo-a/.git" });

  const p2TermLive = await port2.terminalService!.create({ cols: 80, rows: 24 });
  const p2WatchLive = await port2.fileWatcherService!.watch({ path: "/repo-b", recursive: true });

  // Natural exit and explicit unwatch on port1 before reload.
  activeTerminals.delete(p1TermExited.id);
  exitEmitters.get(p1TermExited.id)!.fire(0);
  await port1.fileWatcherService!.unwatch({ id: p1WatchClosed.id });

  assert.deepEqual([...activeTerminals], [p1TermLive.id, p2TermLive.id]);
  assert.deepEqual([...activeWatchers], [p1WatchLive.id, p2WatchLive.id]);

  // Simulate Ctrl+R reload closing port1 while port2 remains attached.
  await port1.dispose();

  assert.deepEqual([...activeTerminals], [p2TermLive.id]);
  assert.deepEqual([...activeWatchers], [p2WatchLive.id]);

  await port2.dispose();
  assert.equal(activeTerminals.size, 0);
  assert.equal(activeWatchers.size, 0);
});
