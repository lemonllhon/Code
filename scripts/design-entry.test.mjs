import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
const entryUrl = new URL("../DESIGN.md", import.meta.url);
const guideUrl = new URL("../docs/design/reference.md", import.meta.url);
const section = (text, heading) => {
  const start = text.indexOf(`${heading}\n`);
  assert.ok(start >= 0, heading);
  const match = /\n#{1,2} /g;
  match.lastIndex = start + heading.length;
  const next = match.exec(text);
  return text.slice(start, next?.index ?? text.length).trim();
};
test("design entry retains complete common constraints and routes component details without losing original rules", async () => {
  const [entry, guide] = await Promise.all(
    [entryUrl, guideUrl].map(async (url) => (await readFile(url, "utf8")).replaceAll("\r\n", "\n")),
  );
  for (const heading of [
    "## Highest-priority UI constraint",
    "## Product Character",
    "## Theme Modes",
    "## Color Usage Rules",
    "## Spacing",
    "## Elevation and Depth",
    "## Motion",
    "## Workspace layout",
    "## Responsive Behavior",
    "## Accessibility and Internationalization",
    "## Implementation Guidance",
    "## Do",
    "## Don't",
  ])
    assert.ok(entry.includes(section(guide, heading)), heading);
  for (const heading of [
    "## Color Palette",
    "## Typography",
    "## Radius",
    "## Sizing",
    "## Components",
  ])
    assert.ok(guide.includes(heading), heading);
  assert.match(entry, /reference\.md#components/);
  assert.match(entry, /must read/i);
  assert.ok(entry.length < guide.length * 0.7, "entry must materially reduce initial context");
});
