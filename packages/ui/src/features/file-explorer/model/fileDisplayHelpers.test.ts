import assert from "node:assert/strict";
import { access, readdir } from "node:fs/promises";
import test from "node:test";
import { resolveIconName } from "./fileDisplayHelpers.js";

test("file type aliases resolve to shipped Desktop and Web SVGs", async () => {
  const expected = {
    "diagram.mmd": "mermaid",
    "data.db": "database",
    "notes.text": "document",
    "file.source": "document",
    ".bash_history": "console",
    ".bashrc": "console",
    ".profile": "console",
    ".zshrc": "console",
    ".lcodeignore": "document",
    ".clean_shutdown": "document",
    "file.unknown-extension": "document",
    "file.": "document",
    README: "readme",
    "View.TSX": "react_ts",
    "file.ts": "typescript",
    "file.swift": "swift",
    "file.vue": "vue",
    "file.scss": "sass",
    "file.zip": "zip",
    "file.svg": "svg",
    "file.ps1": "powershell",
    "file.cs": "csharp",
    "file.ini": "settings",
    constructor: "document",
    "file.constructor": "document",
    "file.__proto__": "document",
  };
  for (const [name, icon] of Object.entries(expected)) {
    assert.equal(resolveIconName(name), icon, name);
    await Promise.all(
      ["desktop/src/renderer/public", "web/public"].map((root) =>
        access(new URL(`../../../../../${root}/material-icons/${icon}.svg`, import.meta.url)),
      ),
    );
  }
});

test("SVG-like extensions always resolve to a real asset in both platforms", async () => {
  const roots = ["desktop/src/renderer/public", "web/public"];
  const assets = await Promise.all(
    roots.map((root) =>
      readdir(new URL(`../../../../../${root}/material-icons/`, import.meta.url)),
    ),
  );
  const web = new Set(assets[1]);
  for (const asset of assets[0]!.filter((name) => name.endsWith(".svg"))) {
    const icon = `${resolveIconName(`file.${asset.slice(0, -4)}`)}.svg`;
    assert.ok(assets[0]!.includes(icon) && web.has(icon), `${asset} resolved to missing ${icon}`);
  }
});
