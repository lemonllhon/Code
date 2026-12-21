import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// 仅用于离线语言服务测试的平面临时工程，执行实际预览生成的统一差异块。
export async function applyPreviewPatch(root: string, patchText: string): Promise<void> {
  const lines = patchText.split("\n");
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx++]!;
    if (!line.startsWith("*** Update File: ")) continue;
    const relPath = line.slice("*** Update File: ".length).trim();
    assert.ok(
      ["app.ts", "model.ts", "main.py", "billing.py", "model.py", "app.py"].includes(relPath),
    );
    const target = join(root, relPath);
    const original = await readFile(target, "utf8");
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    const trailingNl = original.endsWith("\n");
    const fileLines = original.replaceAll("\r\n", "\n").split("\n");
    if (trailingNl) fileLines.pop();
    while (idx < lines.length && !lines[idx]!.startsWith("*** ")) {
      if (!lines[idx]!.startsWith("@@")) {
        idx++;
        continue;
      }
      idx++;
      const oldBlock: string[] = [];
      const newBlock: string[] = [];
      while (
        idx < lines.length &&
        !lines[idx]!.startsWith("@@") &&
        !lines[idx]!.startsWith("*** ")
      ) {
        const row = lines[idx++]!;
        if (row.startsWith(" ")) {
          oldBlock.push(row.slice(1));
          newBlock.push(row.slice(1));
        } else if (row.startsWith("-")) oldBlock.push(row.slice(1));
        else if (row.startsWith("+")) newBlock.push(row.slice(1));
      }
      const pos = fileLines.findIndex(
        (_, start) =>
          start + oldBlock.length <= fileLines.length &&
          oldBlock.every((text, offset) => fileLines[start + offset] === text),
      );
      assert.ok(pos >= 0, `hunk mismatch in ${relPath}: ${JSON.stringify(oldBlock)}`);
      fileLines.splice(pos, oldBlock.length, ...newBlock);
    }
    await writeFile(target, fileLines.join(eol) + (trailingNl ? eol : ""));
  }
}
