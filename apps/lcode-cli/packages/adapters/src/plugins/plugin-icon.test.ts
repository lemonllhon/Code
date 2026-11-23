import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PLUGIN_ICON_MAX_BYTES } from "@lcode/shared";
import { readPluginIconFile, readPluginPackageIcon } from "./plugin-icon.js";

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>';
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKZ0AAAAASUVORK5CYII=";
const svgUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
const pngUrl = `data:image/png;base64,${png}`;

test("图标读取支持包根目录、显式素材路径与安全回退", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-plugin-icon-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, "package");
  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(join(root, "assets", "custom.svg"), svg);
  await writeFile(join(root, "icon.png"), Buffer.from(png, "base64"));
  assert.equal(await readPluginPackageIcon(root, "assets/icon.svg"), undefined);
  assert.equal(await readPluginPackageIcon(root, "assets/custom.svg"), svgUrl);
  assert.equal(await readPluginPackageIcon(root, "assets\\custom.svg"), svgUrl);
  assert.equal(await readPluginPackageIcon(root), pngUrl);
  await writeFile(join(root, "icon.svg"), svg);
  assert.equal(await readPluginPackageIcon(root), svgUrl);

  await writeFile(join(directory, "other.svg"), svg);
  await symlink(directory, join(root, "outside"), "junction");
  await writeFile(join(root, "disguised.svg"), "<html></html>");
  await writeFile(join(root, "oversized.svg"), svg.padEnd(PLUGIN_ICON_MAX_BYTES + 1));
  for (const rejectedPath of [
    "../other.svg",
    "outside/other.svg",
    join(directory, "other.svg"),
    "icon.png:other.svg",
    "https://example.invalid/icon.svg",
    svgUrl,
    "disguised.svg",
    "oversized.svg",
  ]) {
    assert.equal(await readPluginIconFile(root, rejectedPath), undefined, rejectedPath);
  }
});
