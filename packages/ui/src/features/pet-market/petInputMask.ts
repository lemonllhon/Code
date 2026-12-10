import type { DesktopPetInputRegions } from "@lcode/shared";
type Rect = DesktopPetInputRegions["regions"][number];

function rectangles(mask: Uint8Array, columns: number, rows: number): Rect[] {
  const result: Rect[] = [];
  let previous = new Map<string, Rect>();
  for (let y = 0; y < rows; y++) {
    const current = new Map<string, Rect>();
    for (let x = 0; x < columns; ) {
      if (!mask[y * columns + x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < columns && mask[y * columns + x]) x++;
      const key = `${start}:${x}`;
      const existing = previous.get(key);
      if (existing) {
        existing.height += 1 / rows;
        current.set(key, existing);
      } else {
        const rect = {
          x: start / columns,
          y: y / rows,
          width: (x - start) / columns,
          height: 1 / rows,
        };
        result.push(rect);
        current.set(key, rect);
      }
    }
    previous = current;
  }
  return result;
}

/** 只解码素材时计算一次动作帧 alpha 并集；网格边缘保守扩一格，避免裁掉细线。 */
export function createPetAlphaRegions(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  rowCount: number,
  actionRows: readonly number[],
): Rect[] {
  const columns = 32,
    rows = 36;
  const mask = new Uint8Array(columns * rows);
  const cellWidth = width / 8,
    cellHeight = height / rowCount;
  for (const row of actionRows) {
    for (let y = 0; y < cellHeight; y++)
      for (let x = 0; x < width; x++) {
        if (!pixels[((row * cellHeight + y) * width + x) * 4 + 3]) continue;
        const mx = Math.min(columns - 1, Math.floor(((x % cellWidth) / cellWidth) * columns));
        const my = Math.min(rows - 1, Math.floor((y / cellHeight) * rows));
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            if (mx + dx >= 0 && mx + dx < columns && my + dy >= 0 && my + dy < rows)
              mask[(my + dy) * columns + mx + dx] = 1;
          }
      }
  }
  const result = rectangles(mask, columns, rows);
  if (result.length <= 255) return result;
  // 极端碎片素材只降低命中精度，不扩大到整个原生窗口或超出 IPC 上限。
  const coarse = new Uint8Array((columns * rows) / 4);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++)
      if (mask[y * columns + x]) coarse[(Math.floor(y / 2) * columns) / 2 + Math.floor(x / 2)] = 1;
  return rectangles(coarse, columns / 2, rows / 2);
}
