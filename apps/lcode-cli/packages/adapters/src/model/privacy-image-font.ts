export interface PixelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RgbaBitmap {
  width: number;
  height: number;
  data: Uint8Array | Buffer;
}

// 5x7 等宽点阵字形（高 5 位从左到右对应 5 列像素），零外部字体依赖，清晰区分 0/O、1/I/L、5/S、6/8/B。
const GLYPHS_5X7: Readonly<Record<string, readonly number[]>> = {
  " ": [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  "-": [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  _: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  "{": [0x06, 0x08, 0x08, 0x10, 0x08, 0x08, 0x06],
  "}": [0x0c, 0x02, 0x02, 0x01, 0x02, 0x02, 0x0c],
  "0": [0x0e, 0x13, 0x15, 0x19, 0x11, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  "3": [0x0e, 0x11, 0x01, 0x06, 0x01, 0x11, 0x0e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
};

const GLYPH_W = 5;
const GLYPH_H = 7;
const GLYPH_ADVANCE = 6;

export function measureBitmapLabel(labelLength: number, scale: number): { w: number; h: number } {
  if (labelLength <= 0 || scale <= 0) return { w: 0, h: 0 };
  return { w: (labelLength * GLYPH_ADVANCE - 1) * scale, h: GLYPH_H * scale };
}

export function chooseBitmapScale(
  boxWidth: number,
  boxHeight: number,
  labelLength: number,
): number {
  if (labelLength <= 0 || boxWidth <= 0 || boxHeight <= 0) return 0;
  const maxByHeight = Math.floor((boxHeight * 0.88) / GLYPH_H);
  const maxByWidth = Math.floor((boxWidth * 0.94) / (labelLength * GLYPH_ADVANCE - 1));
  const scale = Math.min(maxByHeight, maxByWidth);
  return scale >= 1 ? scale : 0;
}

/** 在不遮挡左右相邻词的前提下适度扩宽黑框，使 18 字符短令牌能以清晰字号绘入。 */
export function widenBoxForLabel(
  rect: PixelRect,
  sourceTextHeight: number,
  labelLength: number,
  lo: number,
  hi: number,
): PixelRect {
  const boxHeight = rect.y1 - rect.y0;
  const targetScale = Math.max(1, Math.min(Math.floor((boxHeight * 0.88) / GLYPH_H), Math.floor((sourceTextHeight * 0.85) / GLYPH_H)));
  if (targetScale < 1 || targetScale * GLYPH_H > boxHeight * 0.92) return rect;
  const neededWidth = Math.ceil((measureBitmapLabel(labelLength, targetScale).w) / 0.92);
  const currentWidth = rect.x1 - rect.x0;
  if (currentWidth >= neededWidth) return rect;
  const extra = neededWidth - currentWidth;
  const growRight = Math.min(extra, Math.max(0, hi - rect.x1));
  const nextX1 = rect.x1 + growRight;
  const growLeft = Math.min(extra - growRight, Math.max(0, rect.x0 - lo));
  const nextX0 = rect.x0 - growLeft;
  return { x0: nextX0, y0: rect.y0, x1: nextX1, y1: rect.y1 };
}

export function fillBitmapRect(
  bitmap: RgbaBitmap,
  rect: PixelRect,
  r: number,
  g: number,
  b: number,
  a = 255,
): void {
  const x0 = Math.max(0, Math.floor(rect.x0));
  const y0 = Math.max(0, Math.floor(rect.y0));
  const x1 = Math.min(bitmap.width, Math.ceil(rect.x1));
  const y1 = Math.min(bitmap.height, Math.ceil(rect.y1));
  if (x1 <= x0 || y1 <= y0) return;
  const { width, data } = bitmap;
  for (let y = y0; y < y1; y++) {
    let idx = (y * width + x0) * 4;
    for (let x = x0; x < x1; x++) {
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
      idx += 4;
    }
  }
}

export function paintRedactionBlackBox(bitmap: RgbaBitmap, rect: PixelRect): void {
  fillBitmapRect(bitmap, rect, 0x11, 0x11, 0x11, 0xff);
}

/** 在纯黑涂黑框内居中绘制高对比纯白等宽短令牌（不满足最小清晰像素时留纯黑）。 */
export function drawRedactionLabel(bitmap: RgbaBitmap, rect: PixelRect, label: string): boolean {
  const text = label.toUpperCase();
  const boxW = Math.floor(rect.x1) - Math.floor(rect.x0);
  const boxH = Math.floor(rect.y1) - Math.floor(rect.y0);
  const scale = chooseBitmapScale(boxW, boxH, text.length);
  if (scale < 1) return false;
  const measured = measureBitmapLabel(text.length, scale);
  const startX = Math.floor(rect.x0) + Math.floor((boxW - measured.w) / 2);
  const startY = Math.floor(rect.y0) + Math.floor((boxH - measured.h) / 2);
  for (let ci = 0; ci < text.length; ci++) {
    const glyph = GLYPHS_5X7[text[ci]!] ?? GLYPHS_5X7[" "]!;
    const gx = startX + ci * GLYPH_ADVANCE * scale;
    for (let row = 0; row < GLYPH_H; row++) {
      const bits = glyph[row]!;
      for (let col = 0; col < GLYPH_W; col++) {
        if ((bits & (1 << (GLYPH_W - 1 - col))) !== 0) {
          fillBitmapRect(
            bitmap,
            {
              x0: gx + col * scale,
              y0: startY + row * scale,
              x1: gx + (col + 1) * scale,
              y1: startY + (row + 1) * scale,
            },
            0xff,
            0xff,
            0xff,
            0xff,
          );
        }
      }
    }
  }
  return true;
}
